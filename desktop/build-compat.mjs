import MagicString from 'magic-string';

function transformWithMap(source, apply) {
  const s = new MagicString(source);
  apply(s);
  return {
    code: s.toString(),
    map: s.generateMap({hires: true})
  };
}

export function desktopCacheCompatibility() {
  return {
    name: 'desktop-cache-keys',
    enforce: 'pre',
    transformIndexHtml(html) {
      if(!html.includes('media-src \'self\'')) throw new Error('Upstream media CSP changed; review desktop compatibility');
      return html.replace('media-src \'self\'', 'media-src \'self\' https://tweb-media.invalid');
    },
    transform(source, id) {
      const file = id.replace(/\\/g, '/').split('?')[0];
      if(file.endsWith('/src/lib/files/cacheStorage.ts')) {
        const signature = 'function getEntryRequestPath(entryName: string)';
        if(!source.includes(signature) || !source.includes('caches.open(this.dbName)') || !source.includes('caches.delete(this.dbName)')) throw new Error('Upstream cache entry helper changed; review desktop compatibility');
        return transformWithMap(source, (s) => {
          s.prepend(
            'import {cacheKey} from \'@desktop/cacheKey\';\n' +
            'function getEntryRequestPath(entryName: string) { return cacheKey(getUnmappedEntryRequestPath(entryName)); }\n'
          );
          s.replace(signature, 'function getUnmappedEntryRequestPath(entryName: string)');
          s.prepend('import {openMedia, clearMedia} from \'@desktop/mediaCache\';\n');
          s.replace('caches.open(this.dbName)', 'openMedia(this.dbName)');
          s.replace('caches.delete(this.dbName)', 'clearMedia(this.dbName, wipe)');
        });
      }
      if(file.endsWith('/src/lib/serviceWorker/cache.ts')) {
        if(!source.includes('cache.match(event.request,') || !source.includes('cache.put(event.request,')) {
          throw new Error('Upstream service worker cache changed; review desktop compatibility');
        }
        return transformWithMap(source, (s) => {
          s.prepend('import {cacheKey} from \'@desktop/cacheKey\';\n');
          s.replaceAll('cache.match(event.request,', 'cache.match(cacheKey(event.request),');
          s.replaceAll('cache.put(event.request,', 'cache.put(cacheKey(event.request),');
        });
      }
      if(file.endsWith('/src/helpers/dom/createVideo.ts') || file.endsWith('/src/components/appMediaPlaybackController.ts')) {
        const before = file.endsWith('/createVideo.ts') ? 'video.setAttribute(\'src\', newValue);' : 'media.src = cacheContext.url;';
        const after = file.endsWith('/createVideo.ts') ? 'video.setAttribute(\'src\', mediaUrl(newValue));' : 'media.src = mediaUrl(cacheContext.url);';
        if(!source.includes(before)) throw new Error('Upstream media source changed; review desktop compatibility');
        return transformWithMap(source, (s) => {
          s.prepend('import {mediaUrl} from \'@desktop/mediaUrl\';\n');
          s.replace(before, after);
        });
      }
    }
  };
}
