import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {cancelYtDlpTask, startYtDlpTransfers} from '@lib/tools/ytdlpTransfer';
import {type YtDlpDownloadRequest, type YtDlpDestination} from '@lib/tools/ytdlp';
import {defaults as preferences, uploadSettings} from '@lib/files/downloadPreferences';
import rootScope from '@lib/rootScope';

const mocks = vi.hoisted(() => ({
  configureUploads: vi.fn(), feedDriveUpload: vi.fn(), cancelDriveUpload: vi.fn(async() => {}),
  canSendToPeer: vi.fn(async() => true), sendDriveVideo: vi.fn(), getStarsAmount: vi.fn(async() => 0),
  probe: vi.fn(async() => new Blob(['cover'])), call: vi.fn(), history: vi.fn()
}));
vi.mock('@lib/files/telegramExportRunner', () => ({probeUploadVideo: mocks.probe}));
vi.mock('@lib/files/guangya', () => ({driveClient: () => ({
  call: mocks.call, loadSettings: () => ({maxUploadTasks: 2}), saveUploadHistory: mocks.history
})}));
vi.mock('@lib/rootScope', () => ({default: {
  myId: 100, managers: {apiFileManager: {...mocks, driveUploadLimit: async() => 100000000}, appMessagesManager: mocks, appPeersManager: mocks}
}}));
vi.mock('@lib/files/downloadPreferences', async importOriginal => {
  const real = await importOriginal<typeof import('@lib/files/downloadPreferences')>();
  return {...real, readPreferences: async() => ({...real.defaults, uploadCaption: true, uploadOrder: 'ascending'})};
});

const tg: YtDlpDestination = {kind: 'telegram', title: 'Topic', peerId: 2, threadId: 44};
const drive: YtDlpDestination = {kind: 'drive', title: 'Folder', parentId: 'dir', owner: 'owner'};
const video: YtDlpDownloadRequest = {url: 'https://example.test/movie', mode: 'video', title: 'video'};
const download = vi.fn(async(request: YtDlpDownloadRequest) => ({id: request.title, request}));
const transfer = vi.fn();
const block = 524288;
beforeEach(() => {
  vi.stubGlobal('desktopYtDlp', {transfer, download, cancel: async() => ({ok: true})});
  mocks.feedDriveUpload.mockImplementation(async() => ({_: 'inputFile'}));
  mocks.call.mockImplementation(async args => args.id ? {done: true} : {owner: 'owner'});
  transfer.mockImplementation(async(id, {action}) => {
    if(action === 'read') return {ready: true, size: 1, name: id + '.mp4', bytes: new Uint8Array([7])};
    if(action === 'media') return {url: 'local-video'};
    return {};
  });
});
afterEach(() => {
  rootScope.myId = 100;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('uses the Telegram upload settings, cover, caption, order, and selected topic', async() => {
  await startYtDlpTransfers([{...video, title: '10'}, {...video, title: '2'}], tg, false);
  await vi.waitFor(() => expect(mocks.sendDriveVideo).toHaveBeenCalledTimes(2));
  expect(mocks.configureUploads).toHaveBeenCalledWith(uploadSettings(preferences));
  expect(mocks.sendDriveVideo.mock.calls.map(([args]) => args.caption)).toEqual(['2.mp4', '10.mp4']);
  expect(mocks.sendDriveVideo.mock.calls[0][0]).toMatchObject({peerId: 2, threadId: 44, video: {size: 1}, thumb: expect.any(Blob)});
  expect(mocks.probe).toHaveBeenCalledWith('local-video', expect.anything(), true);
  expect(mocks.call).not.toHaveBeenCalled();
});

it('aborts the provisional upload if finalization rewrites the prefix, then sends only the verified file', async() => {
  let first = true;
  transfer.mockImplementation(async(_id, {action, offset}) => {
    if(action !== 'read') return {};
    const ready = !first;
    first = false;
    return {ready, size: block + 1, name: 'a.mp4', bytes: new Uint8Array(offset ? 1 : block).fill(ready ? 2 : 1)};
  });
  await startYtDlpTransfers([video], tg, true);
  await vi.waitFor(() => expect(mocks.sendDriveVideo).toHaveBeenCalledTimes(1));
  expect(mocks.cancelDriveUpload).toHaveBeenCalledTimes(1);
  expect(mocks.feedDriveUpload.mock.calls.map(args => [args[3], args[4][0]])).toEqual([[0, 1], [0, 2], [block, 2]]);
});

it('waits for a complete drive part, then commits to the chosen folder only after download', async() => {
  const length = 5 * 1024 * 1024;
  const bytes = new Uint8Array(length);
  let ready = false;
  mocks.call.mockImplementation(async args => {
    if(!args.id) return {owner: 'owner'};
    ready = true;
    return {done: !!args.offset};
  });
  transfer.mockImplementation(async(_id, {action, offset}) => action === 'read' ? {
    ready, size: length + 1, name: 'a.mp4', bytes: offset ? new Uint8Array([1]) : bytes
  } : {});
  await startYtDlpTransfers([video], drive, true);
  await vi.waitFor(() => expect(mocks.history).toHaveBeenCalledTimes(1));
  expect(mocks.call.mock.calls.slice(1).map(([args]) => [args.parentId, args.offset])).toEqual([['dir', 0], ['dir', length]]);
  expect(mocks.sendDriveVideo).not.toHaveBeenCalled();
  expect(transfer.mock.calls.map(([, cmd]) => cmd.action)).toEqual(['read', 'read', 'read', 'commit', 'complete']);
});

it('never submits a transfer for a replaced drive account or a paid chat', async() => {
  await expect(startYtDlpTransfers([video], {...drive, owner: 'other'}, true)).rejects.toThrow('AccountChanged');
  mocks.getStarsAmount.mockResolvedValueOnce(10);
  await expect(startYtDlpTransfers([video], tg, false)).rejects.toThrow('Paid');
  expect(download).not.toHaveBeenCalled();
});

it('does not send a message when cancelled after uploading bytes', async() => {
  mocks.feedDriveUpload.mockImplementationOnce(async() => {
    await cancelYtDlpTask(video.title);
    return {_: 'inputFile'};
  });
  await startYtDlpTransfers([video], tg, true);
  await vi.waitFor(() => expect(mocks.cancelDriveUpload).toHaveBeenCalled());
  expect(mocks.sendDriveVideo).not.toHaveBeenCalled();
});
