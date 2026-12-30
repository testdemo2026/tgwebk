import {ApiManager} from '@appManagers/apiManager';
import MTPNetworker, {type MTMessage} from '@lib/mtproto/networker';
import type {InvokeApiOptions} from '@types';

describe('high-speed transfer connections', () => {
  it.each(['upload', 'download'] as const)('keeps %s parts moving while another socket connects', async(direction) => {
    const manager = new ApiManager();
    const busy = {isOnline: true, activeRequests: 2};
    const opening = {isOnline: false, activeRequests: 0};
    const pool = [busy];
    const key = '2-websocket-' + direction;
    const connecting = Promise.resolve(opening);
    Object.assign(manager, {
      getTransportType: () => 'websocket',
      cachedNetworkers: {websocket: {[direction]: {2: pool}}},
      gettingNetworkers: {[key]: connecting}
    });
    const options: InvokeApiOptions = direction === 'upload' ?
      {fileUpload: true, uploadPool: 8} : {fileDownload: true, downloadPool: 8};
    expect(await manager.getNetworker(2, options)).toBe(busy);
    pool.unshift(opening);
    expect(await manager.getNetworker(2, options)).toBe(busy);
    opening.isOnline = true;
    expect(await manager.getNetworker(2, options)).toBe(opening);
  });
});

describe('high-speed file RPC deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function socket() {
    let seq = 0;
    const reconnect = vi.fn();
    const sent: Record<string, MTMessage> = {};
    const pending: Record<string, number> = {};
    const networker: MTPNetworker = Object.assign(Object.create(MTPNetworker.prototype), {
      log: {bindPrefix: () => vi.fn(), warn: vi.fn()},
      connectionInited: true,
      lastFileActivity: 0,
      timeManager: {generateId: () => String(++seq)},
      generateSeqNo: () => seq,
      transport: {connected: true, forceReconnect: reconnect},
      sentMessages: sent,
      pendingMessages: pending,
      scheduleRequest: vi.fn()
    });
    const send = (options: InvokeApiOptions = {fileUpload: true, uploadPool: 8}) =>
      networker.wrapApiCall('upload.saveBigFilePart', {file_id: '45', file_part: 2, file_total_parts: 3, bytes: Uint8Array.of(9)}, options);
    return {networker, reconnect, sent, pending, send};
  }

  it('reconnects once per quiet socket and retires only missing replies, even after a change of id', async() => {
    const {networker, reconnect, sent, pending, send} = socket();
    const first = send();
    const second = send();
    Object.assign(networker, {lastResponseTime: Date.now() + 29999});
    await vi.advanceTimersByTimeAsync(30000);
    expect(reconnect).toHaveBeenCalledTimes(1);
    sent[1].deferred.resolve();
    await first;
    const stale = sent[2].deferred;
    sent[3] = sent[2];
    Object.assign(sent[3], {msg_id: '3'});
    pending[3] = 0;
    delete pending[2];
    delete sent[2];
    const failure = expect(second).rejects.toMatchObject({type: 'TIMEOUT'});
    await vi.advanceTimersByTimeAsync(30000);
    await failure;
    expect(sent[3]).toBeUndefined();
    expect(pending[3]).toBeUndefined();
    stale.resolve();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('leaves a socket with other recent file responses alone', async() => {
    const {sent, send, reconnect} = socket();
    const first = send();
    const second = send();
    await vi.advanceTimersByTimeAsync(25000);
    sent[2].deferred.resolve();
    await second;
    await vi.advanceTimersByTimeAsync(6000);
    expect(reconnect).not.toHaveBeenCalled();
    sent[1].deferred.resolve();
    await first;
    await vi.advanceTimersByTimeAsync(60000);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('expires a download on an offline transport without interrupting its own reconnect', async() => {
    const {networker, sent, pending, reconnect} = socket();
    networker.transport.connected = false;
    const get = networker.wrapApiCall('upload.getFile', {
      location: {_: 'inputDocumentFileLocation', id: '22', access_hash: '1', file_reference: new Uint8Array(), thumb_size: ''},
      offset: 0, limit: 1048576
    }, {fileDownload: true, downloadPool: 8});
    const failure = expect(get).rejects.toMatchObject({type: 'TIMEOUT'});
    await vi.advanceTimersByTimeAsync(59999);
    expect(sent[1]).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    expect(reconnect).not.toHaveBeenCalled();
    expect(pending).toEqual({});
    expect(sent).toEqual({});
  });

  it('stops at a server-directed wait and leaves ordinary calls alone', async() => {
    const {sent, send, reconnect} = socket();
    const fast = send();
    const ordinary = send({fileUpload: true});
    sent[1].deferred.reject({code: 420, type: 'FLOOD_WAIT_120'});
    await expect(fast).rejects.toMatchObject({code: 420});
    await vi.advanceTimersByTimeAsync(125000);
    expect(reconnect).not.toHaveBeenCalled();
    sent[2].deferred.resolve();
    await ordinary;
  });
});
