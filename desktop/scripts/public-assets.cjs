const {copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync} = require('node:fs');
const path = require('node:path');

// These are loaded by URL, outside Vite's module graph. In particular public/
// also contains an old website build, so never merge its top-level bundles.
const runtimeFiles = new Set([
  'embed.html', 'version',
  'decoderWorker.min.js', 'decoderWorker.min.wasm', 'waveWorker.min.js',
  'encoderWorker.min.js', 'encoderWorker.min.wasm'
]);

// Names assembled at runtime by payment, the media session, gifts and reactions.
const dynamicAssets = new Set([
  ...['amex', 'card', 'diners', 'discover', 'jcb', 'mastercard', 'visa', 'unionpay', 'mir', 'logo']
  .map((name) => 'assets/img/' + name + '.svg'),
  ...[72, 96, 144, 192, 256, 384, 512].map((size) => 'assets/img/android-chrome-' + size + 'x' + size + '.png'),
  ...['stars_pay', 'stars_pay@2x', 'premium-star', 'premium-star@2x'].map((name) => 'assets/img/' + name + '.png'),
  ...[1, 2, 3].map((n) => 'assets/tgs/StarReactionEffect' + n + '.json')
]);

function includeAsset(file, version, bundle) {
  if(runtimeFiles.has(file) || dynamicAssets.has(file)) return true;
  if(/^assets\/img\/emoji\/[a-f0-9]+(?:-[a-f0-9]+)*\.png$/.test(file)) return true;
  if(file === 'changelogs/en_' + version + '.md' || file === 'changelogs/ru_' + version + '.md') return true;
  if(/^assets\/(?:fonts|img|img\/qr)\/[\w@.-]+\.(?:woff2?|ttf|svg|ico|jpg|png|webp|glsl)$/.test(file)) {
    return bundle.includes(file);
  }
  const audio = /^assets\/audio\/([\w-]+\.mp3)$/.exec(file);
  if(audio) return bundle.includes(audio[1]);
  const animation = /^assets\/tgs\/([\w-]+)\.json$/.exec(file);
  return !!animation && ['"', '\'', '\x60'].some((quote) => bundle.includes(quote + animation[1] + quote));
}

function copyDesktopAssets(source, output, version) {
  if(!version || !existsSync(path.join(output, 'index.html'))) throw new Error('Incomplete desktop build');
  const bundle = readdirSync(output).filter((name) => /\.(?:m?js|css|html)$/.test(name))
  .map((name) => readFileSync(path.join(output, name), 'utf8')).join('\n');
  let copied = 0;
  for(const relative of readdirSync(source, {recursive: true})) {
    const file = relative.split(path.sep).join('/');
    if(!includeAsset(file, version, bundle)) continue;
    const destination = path.join(output, relative);
    if(existsSync(destination)) continue;
    mkdirSync(path.dirname(destination), {recursive: true});
    copyFileSync(path.join(source, relative), destination);
    ++copied;
  }
  // Fail the build if a new literal reference needs a type or location we don't yet ship.
  const references = bundle.match(/assets\/(?:img|fonts|audio|tgs)\/[\w@./-]+\.\w{2,5}\b/g) || [];
  for(const file of new Set([...runtimeFiles, ...dynamicAssets, ...references])) {
    if(!existsSync(path.join(output, file))) throw new Error('Missing desktop asset: ' + file);
  }
  console.log('Copied %d runtime assets from public/ for Web K %s', copied, version);
}

module.exports = {copyDesktopAssets, includeAsset};
