const {randomUUID} = require('node:crypto');

// Only URLs returned by the provider get a temporary same-origin handle.
// Never serve active content, forward cookies or expose signed CDN URLs.
const types = {
  image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mpeg',
  text: 'text/plain; charset=utf-8', pdf: 'application/pdf',
  hls: 'application/vnd.apple.mpegurl', segment: 'video/mp2t'
};
const path = '/_guangya/media/';

function isSafeHttps(url) {
  if(url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if(host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.invalid') || host === '0.0.0.0') return false;
  if(/^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  if(/^\[(::1|0:0:0:0:0:0:0:1|f[cd][\da-f]{2}:|fe80:)/i.test(host)) return false;
  return true;
}

function isSignedUrl(url) {
  for(const key of url.searchParams.keys()) {
    if(/^(signature|x-oss-signature|x-amz-signature|sign)$/i.test(key)) return true;
  }
  return false;
}

function createMedia(request) {
  const links = new Map();
  function register(owner, address, kind, resize = false) {
    if(!Object.hasOwn(types, kind) || !URL.canParse(address)) return;
    const url = new URL(address);
    if(!isSafeHttps(url)) return;
    if(resize && !isSignedUrl(url)) {
      const [w, h] = resize === 'preview' ? ['1280', '720'] : ['192', '192'];
      url.searchParams.set('w', w);
      url.searchParams.set('h', h);
    }
    const now = Date.now();
    for(const [existingKey, existing] of links) {
      if(existing.owner === owner && existing.kind === kind && existing.url.href === url.href && existing.until > now) {
        existing.until = now + 3600000;
        return existingKey;
      }
    }
    const key = path + randomUUID();
    if(links.size >= 4096) remove(links.keys().next().value);
    links.set(key, {owner, url, kind, controller: new AbortController(), until: now + 3600000});
    return key;
  }
  function remove(key) {
    links.get(key)?.controller.abort();
    links.delete(key);
  }
  function clear(owner) {
    for(const [key, link] of links) if(link.owner === owner) remove(key);
  }
  async function fetchUpstream(owner, target, range, signal, withReferer = true) {
    const send = request.forAccount ? request.forAccount(owner.key || owner).request : request;
    let current = target;
    for(let hop = 0; hop <= 5; ++hop) {
      const result = await send(current, {
        headers: {
          ...(withReferer && {origin: 'https://www.guangyapan.com', referer: 'https://www.guangyapan.com/'}),
          'accept-encoding': 'identity', ...(range && {range})
        },
        redirect: 'manual',
        signal
      });
      if([301, 302, 303, 307, 308].includes(result.status)) {
        const location = result.headers.get('location');
        await result.body?.cancel();
        if(!location || hop === 5) return {result: null, finalUrl: current};
        let next;
        try {
          next = new URL(location, current);
        } catch{
          return {result: null, finalUrl: current};
        }
        if(!isSafeHttps(next)) return {result: null, finalUrl: current};
        current = next;
        continue;
      }
      return {result, finalUrl: current};
    }
    return {result: null, finalUrl: current};
  }
  function rewriteHls(owner, text, baseUrl) {
    const childKind = (target) => /\.m3u8($|\?)/i.test(target.pathname) ? 'hls' : 'segment';
    const mapUri = (raw) => {
      try {
        const resolved = new URL(raw.trim(), baseUrl);
        return register(owner, resolved.href, childKind(resolved));
      } catch{
        return undefined;
      }
    };
    const lines = text.split(/\r?\n/);
    const out = [];
    for(const line of lines) {
      const trimmed = line.trim();
      if(!trimmed) {
        out.push(line);
        continue;
      }
      if(trimmed.startsWith('#')) {
        let valid = true;
        const replaced = line.replace(/URI="([^"]+)"/g, (_, uri) => {
          const handle = mapUri(uri);
          if(!handle) {
            valid = false;
            return '';
          }
          return 'URI="' + handle + '"';
        });
        if(!valid) return;
        out.push(replaced);
        continue;
      }
      const handle = mapUri(trimmed);
      if(!handle) return;
      out.push(handle);
    }
    return out.join('\n');
  }
  function responseHeaders(kind, mime, crossOrigin = false) {
    const csp = kind === 'pdf' ?
      'script-src \'none\'; base-uri \'none\'; frame-ancestors \'self\'' :
      'default-src \'none\'; base-uri \'none\'; frame-ancestors \'self\'';
    const contentType = mime && (
      (kind === 'image' && /^image\/(jpeg|png|gif|webp|avif|bmp|svg\+xml|x-icon)$/.test(mime)) ||
      ((kind === 'video' || kind === 'audio') && mime.startsWith(kind + '/') && /^(video|audio)\/[\w.+-]+$/.test(mime)) ||
      (kind === 'segment' && /^(video\/[\w.+-]+|audio\/[\w.+-]+|application\/octet-stream)$/.test(mime))
    ) ? mime : types[kind];
    const headers = new Headers({
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': crossOrigin ? 'cross-origin' : 'same-origin',
      'content-security-policy': csp,
      'content-type': contentType
    });
    if(crossOrigin) {
      headers.set('access-control-allow-origin', 'tweb://app');
      headers.set('access-control-expose-headers', 'accept-ranges, content-length, content-range, content-type');
    }
    return headers;
  }
  async function serve(key, range, signal, crossOrigin = false) {
    const link = links.get(key);
    if(!link || link.until <= Date.now()) {
      remove(key);
      return new Response(null, {status: 404});
    }
    if(range && !/^bytes=\d*-\d*$/.test(range)) return new Response(null, {status: 416});
    const {url, kind, owner} = link;
    const combined = signal ? AbortSignal.any([signal, link.controller.signal]) : link.controller.signal;
    const looksHls = kind === 'hls' || (kind === 'video' && /\.m3u8$/i.test(url.pathname));
    try {
      let {result, finalUrl} = await fetchUpstream(owner, url, looksHls ? undefined : range, combined);
      if(kind === 'image' && result && (result.status === 401 || result.status === 403) && links.has(key)) {
        await result.body?.cancel();
        ({result, finalUrl} = await fetchUpstream(owner, url, range, combined, false));
      }
      if(!result || ![200, 206].includes(result.status) || !links.has(key)) {
        await result?.body?.cancel();
        return new Response(null, {status: result?.status === 416 ? 416 : 502});
      }
      const mime = result.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if((looksHls || (kind === 'video' && /mpegurl|m3u/.test(mime || '')))) {
        if(result.status === 206) {
          await result.body?.cancel();
          ({result, finalUrl} = await fetchUpstream(owner, finalUrl, undefined, combined));
          if(!result || result.status !== 200 || !links.has(key)) {
            await result?.body?.cancel();
            return new Response(null, {status: 502});
          }
        }
        const text = await result.text();
        if(!links.has(key) || text.length > 2 * 1024 * 1024) return new Response(null, {status: 502});
        if(text.trimStart().startsWith('#EXTM3U')) {
          const rewritten = rewriteHls(owner, text, finalUrl);
          if(!rewritten) return new Response(null, {status: 502});
          const headers = responseHeaders('hls', undefined, crossOrigin);
          return new Response(rewritten, {status: 200, headers});
        }
        return new Response(text, {status: 200, headers: responseHeaders(kind, mime, crossOrigin)});
      }
      const headers = responseHeaders(kind, mime, crossOrigin);
      for(const name of ['content-length', 'content-range', 'accept-ranges']) {
        if(result.headers.has(name) && !result.headers.has('content-encoding')) headers.set(name, result.headers.get(name));
      }
      return new Response(result.body, {status: result.status, headers});
    } catch{
      return new Response(null, {status: 502});
    }
  }
  return {register, clear, serve};
}

function localVideo(file, size, range, signal) {
  const parts = range && /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = parts ? Number(parts[1]) : 0;
  const end = parts?.[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  if(start > end || range && !parts) return new Response(null, {status: 416});
  const stream = require('node:fs').createReadStream(file, {start, end, signal});
  return new Response(require('node:stream').Readable.toWeb(stream), {status: parts ? 206 : 200, headers: {
    'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store',
    'content-length': String(end - start + 1), 'access-control-allow-origin': 'tweb://app',
    ...(parts && {'content-range': 'bytes ' + start + '-' + end + '/' + size})
  }});
}

module.exports = {createMedia, path, isSafeHttps, localVideo};
