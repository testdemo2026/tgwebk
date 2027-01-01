// @vitest-environment node
const invoke = vi.fn(async() => ({bytes: new Uint8Array(32)}));
const save = vi.fn();
vi.mock('@lib/serviceWorker/index.service', () => ({
  serviceMessagePort: {invoke},
  getMtprotoMessagePort: (): undefined => undefined
}));
vi.mock('@lib/serviceWorker/clientAccounts', () => ({default: async() => 2}));
vi.mock('@lib/files/cacheStorage', () => ({
  default: class {
    getFile = () => Promise.reject({type: 'NO_ENTRY_FOUND'});
    save = save;
  }
}));

beforeEach(() => {
  vi.stubGlobal('self', Object.assign(globalThis, {clients: {get: async() => ({type: 'window'})}}));
  invoke.mockClear();
  save.mockClear();
});

async function request(id: string, headers: Record<string, string>, signal?: AbortSignal) {
  const {default: fetchStream} = await import('@lib/serviceWorker/stream');
  const params = encodeURIComponent(JSON.stringify({
    location: {id}, dcId: 2, accountNumber: 1, size: 50 * 1024 * 1024, mimeType: 'video/mp4'
  }));
  let response: Promise<Response>;
  fetchStream({
    request: {mode: 'same-origin', headers: new Headers(headers), signal},
    clientId: '1',
    respondWith: (value: Promise<Response>) => response = value
  } as any, params, '');
  return response;
}

const preload = {'X-Tweb-Preload': 'start', Range: 'bytes=0-'};
const inspect = {...preload, 'X-Tweb-Index': 'mp4'};

test('feed preload warms one stream block under the requesting account without starting read-ahead', async() => {
  expect((await request('101', preload)).status).toBe(204);
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke.mock.calls[0]).toContainEqual(expect.objectContaining({docId: '101', offset: 0, accountNumber: 2}));
  expect(save).toHaveBeenCalledOnce();
});

test('MP4 warming stops at a leading index and otherwise only reads the aligned tail', async() => {
  const bytes = new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112, 0, 0, 0, 8, 109, 111, 111, 118]);
  invoke.mockResolvedValueOnce({bytes});
  expect((await request('102', inspect)).status).toBe(204);
  expect(invoke).toHaveBeenCalledOnce();
  expect((await request('103', inspect)).status).toBe(204);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke.mock.calls[2]).toContainEqual(expect.objectContaining({
    docId: '103', offset: 50 * 1024 * 1024 - 524288, limit: 524288, accountNumber: 2
  }));
});

test('a cancelled MP4 preload does not schedule its second block', async() => {
  const controller = new AbortController();
  invoke.mockImplementationOnce(async() => {
    controller.abort();
    return {bytes: new Uint8Array(16)};
  });
  await request('104', inspect, controller.signal);
  expect(invoke).toHaveBeenCalledOnce();
});

test('playback slices a primed block during a pending cache write instead of downloading twice', async() => {
  let commit: () => void;
  save.mockImplementationOnce(() => new Promise<void>((resolve) => commit = resolve));
  const bytes = Uint8Array.from({length: 32}, (_, i) => i);
  invoke.mockResolvedValueOnce({bytes});
  await request('105', preload);
  const result = await request('105', {Range: 'bytes=6-13'});
  expect(result.status).toBe(206);
  expect(result.headers.get('Content-Range')).toBe('bytes 6-13/52428800');
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes.slice(6, 14));
  expect(invoke).toHaveBeenCalledOnce();
  commit();
  await request('105', preload);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test('a real range joins the in-flight warmup and a failed warmup does not poison a retry', async() => {
  let deliver: (result: {bytes: Uint8Array<ArrayBuffer>}) => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => deliver = resolve));
  const warming = request('106', preload);
  await vi.waitFor(() => expect(deliver).toBeDefined());
  const playing = request('106', {Range: 'bytes=0-7'});
  await new Promise((resolve) => setTimeout(resolve, 0));
  deliver({bytes: new Uint8Array(32).fill(9)});
  expect((await warming).status).toBe(204);
  expect(new Uint8Array(await (await playing).arrayBuffer())).toEqual(new Uint8Array(8).fill(9));
  expect(invoke).toHaveBeenCalledOnce();

  invoke.mockRejectedValueOnce(new Error('offline'));
  await expect(request('107', preload)).rejects.toThrow('offline');
  expect((await request('107', preload)).status).toBe(204);
  expect(invoke).toHaveBeenCalledTimes(3);
});
