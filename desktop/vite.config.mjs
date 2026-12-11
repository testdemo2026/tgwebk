import {defineConfig, loadConfigFromFile, mergeConfig} from 'vite';
import {fileURLToPath} from 'node:url';
import {desktopCacheCompatibility} from './build-compat.mjs';

const checkout = fileURLToPath(new URL('../', import.meta.url));
export default defineConfig(async(env) => {
  const loaded = await loadConfigFromFile(env, fileURLToPath(new URL('../vite.config.ts', import.meta.url)), checkout);
  if(!loaded) throw new Error('Upstream Vite configuration was not found');
  return mergeConfig(loaded.config, {
    resolve: {alias: {'@desktop': fileURLToPath(new URL('./', import.meta.url))}},
    plugins: [desktopCacheCompatibility()],
    worker: {plugins: () => [desktopCacheCompatibility()]}
  });
});
