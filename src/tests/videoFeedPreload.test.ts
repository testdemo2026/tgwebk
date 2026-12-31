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

test('feed preload warms one stream block under the requesting account without starting read-ahead', async() => {
  vi.stubGlobal('self', Object.assign(globalThis, {clients: {get: async() => ({type: 'window'})}}));
  const {default: fetchStream} = await import('@lib/serviceWorker/stream');
  const params = encodeURIComponent(JSON.stringify({
    location: {id: '101'}, dcId: 2, accountNumber: 1, size: 50 * 1024 * 1024, mimeType: 'video/mp4'
  }));
  let response: Promise<Response>;
  fetchStream({
    request: {mode: 'same-origin', headers: new Headers({'X-Tweb-Preload': 'start', Range: 'bytes=0-'})},
    clientId: '1',
    respondWith: (value: Promise<Response>) => response = value
  } as any, params, '');
  expect((await response).status).toBe(204);
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke.mock.calls[0]).toContainEqual(expect.objectContaining({docId: '101', offset: 0, accountNumber: 2}));
  expect(save).toHaveBeenCalledOnce();
});
