// Shared by the page, MTProto workers and service worker. The protocol handler
// belongs to this Electron session and does not depend on an open window.
const endpoint = 'tweb://app/__media_cache';
type Row = [string, Record<string, string>, string];
type Key = Request | string;

async function request(name: string, op: string, key?: Key, response?: Response) {
  const url = typeof key === 'string' ? key : key?.url;
  const headers = response && Object.fromEntries(response.headers);
  const hint = headers?.['x-media-category'];
  const result = await fetch(endpoint, {
    method: 'POST',
    headers: {'X-Tweb-Cache': encodeURIComponent(JSON.stringify({op, name, url, headers, hint}))},
    body: response ? await response.arrayBuffer() : undefined
  });
  if(!result.ok && !(op === 'match' && result.status === 404)) throw Error('Desktop cache ' + op + ' failed: ' + result.status);
  return result;
}

export async function openMedia(name: string) {
  if(location.protocol !== 'tweb:' || name.startsWith('cachedAssets')) return caches.open(name);
  const entries = async(): Promise<Row[]> => (await request(name, 'list')).json();
  const cache = {
    async resumeKeys(): Promise<string[]> {
      return (await request(name, 'resumeKeys')).json();
    },
    async metadata() {
      return (await entries()).map(([url, headers, category]) => {
        const response = new Response(null, {headers});
        response.headers.set('X-Media-Category', category);
        return {request: new Request(url), response};
      });
    },
    async keys() {
      return (await entries()).map(([url]) => new Request(url));
    },
    async match(key: Key) {
      const result = await request(name, 'match', key);
      if(result.status === 404) return;
      const headers = JSON.parse(decodeURIComponent(result.headers.get('X-Tweb-Meta')));
      return new Response(result.body, {headers});
    },
    async matchAll() {
      return Promise.all((await cache.keys()).map(key => cache.match(key)));
    },
    async put(key: Key, response: Response) {
      await request(name, 'put', key, response);
    },
    async delete(key: Key) {
      return !!(await (await request(name, 'delete', key)).json());
    }
  };
  return cache as unknown as Cache;
}

export async function clearMedia(name: string, wipe: boolean) {
  if(location.protocol !== 'tweb:' || name.startsWith('cachedAssets')) return caches.delete(name);
  await request(name, wipe ? 'wipe' : 'clear');
  return true;
}
