// Chromium's media loader follows partial HTTP(S) responses, but not partial custom-
// scheme responses. The controlling ServiceWorker serves these URLs locally.
export function mediaUrl(input: string, base = globalThis.location?.href): string {
  if(!input || !base?.startsWith('tweb://app/')) return input;
  const url = new URL(input, base);
  if(url.protocol !== 'tweb:' || url.host !== 'app' || !/^\/(stream|rtmp)\//.test(url.pathname)) return input;
  return 'https://tweb-media.invalid' + url.pathname + url.search;
}
