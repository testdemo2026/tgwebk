const {test} = require('node:test');
const assert = require('node:assert/strict');
const {includeAsset} = require('../scripts/public-assets.cjs');

test('desktop public files do not reintroduce website builds, historical notes or diagnostics', () => {
  for(const file of [
    '.env.local', 'index.html', 'snapshot.html', 'site.webmanifest', 'browserconfig.xml',
    'index-12345678.js', 'weights-12345678.bin', 'module-12345678.wasm', 'old.css',
    'changelogs/en_2.2.md', 'assets/img/screenshot.jpg', 'assets/img/emoji/debug.png',
    'assets/tgs/Idle.json', 'assets/audio/unused.mp3', 'assets/fonts/unused.woff2',
    'assets/img/private.log', 'assets/img/qr/sample.map', 'assets/debug/trace.log'
  ]) {
    assert.equal(includeAsset(file, '2.3', '"TwoFactorSetupMonkeyIdle"'), false, file);
  }
});

test('URL-only workers, version notes and dynamically named media survive desktop packaging', () => {
  for(const file of [
    'embed.html', 'version', 'encoderWorker.min.wasm', 'decoderWorker.min.js', 'waveWorker.min.js',
    'changelogs/ru_2.3.md', 'changelogs/en_2.3.md', 'assets/img/emoji/1f600.png',
    'assets/img/emoji/1f1e8-1f1f3.png', 'assets/img/visa.svg', 'assets/img/android-chrome-384x384.png',
    'assets/img/premium-star@2x.png', 'assets/img/stars_pay.png', 'assets/tgs/StarReactionEffect2.json'
  ]) {
    assert.equal(includeAsset(file, '2.3', ''), true, file);
  }
});

test('desktop loads images, fonts, sounds and animations referenced by the current bundle', () => {
  const bundle = 'url(/assets/img/qr/input_smile.webp) url(assets/fonts/tgico.ttf?v=1) "call_end.mp3" "UtyanLinks"';
  for(const file of ['assets/img/qr/input_smile.webp', 'assets/fonts/tgico.ttf', 'assets/audio/call_end.mp3', 'assets/tgs/UtyanLinks.json']) {
    assert.equal(includeAsset(file, '2.3', bundle), true, file);
  }
});
