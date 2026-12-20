import {defineConfig, loadConfigFromFile, mergeConfig} from 'vite';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {desktopCacheCompatibility} from './build-compat.mjs';

const checkout = fileURLToPath(new URL('../', import.meta.url));
export default defineConfig(async(env) => {
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ||= 'true';
  const loaded = await loadConfigFromFile(env, fileURLToPath(new URL('../vite.config.ts', import.meta.url)), checkout);
  if(!loaded) throw new Error('Upstream Vite configuration was not found');
  return mergeConfig(loaded.config, {
    define: {
      'import.meta.env.VITE_DESKTOP_VERSION': JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version)
    },
    resolve: {alias: {'@desktop': fileURLToPath(new URL('./', import.meta.url))}},
    plugins: [desktopCacheCompatibility(), {
      name: 'tgwebk-title',
      transformIndexHtml: {
        order: 'post',
        handler: (html) => html.replace(/<title>.*?<\/title>/, '<title>tgwebk</title>')
          // Windows desktop has its own launcher icon and cannot install the site as a PWA.
          .replace(/<link\s+rel="(?:manifest|apple-touch-icon)"[^>]*>/gi, '')
          .replace(/<meta\s+name="msapplication-[^"]+"[^>]*>/gi, '')
      }
    }],
    worker: {plugins: () => [desktopCacheCompatibility()]}
  });
});
