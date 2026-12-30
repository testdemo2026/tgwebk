// CacheStorage accepts only HTTP(S) request keys, even on a privileged custom scheme.
// This is a key namespace only: it is never fetched or used as the page's origin.
export function cacheKey(input: string | Request, base = globalThis.location?.href): string | Request {
  const url = new URL(typeof(input) === 'string' ? input : input.url, base);
  if(url.protocol !== 'tweb:' || url.host !== 'app') return input;
  const key = 'https://tweb-cache.invalid' + url.pathname + url.search;
  return typeof(input) === 'string' ? key : new Request(key, {method: input.method, headers: input.headers});
}
