const {readFileSync, writeFileSync} = require('node:fs');
const path = require('node:path');

// Only include reviewed texts. The checkout also contains private runtime directories.
const texts = [
  'THIRD_PARTY_NOTICES.md',
  'LICENSE',
  'desktop/drive/LICENSE',
  'src/vendor/opus/COPYING',
  'src/vendor/opus-dred/LICENSE',
  'src/vendor/rnnoise/LICENSE',
  'src/vendor/solid/LICENSE',
  'src/vendor/telegram-3d-star/LICENSE',
  'src/vendor/tlottie/LICENSE',
  'src/vendor/widget-sandbox-quickjs/LICENSE.quickjs-emscripten',
  'src/vendor/widget-sandbox/THIRD_PARTY_NOTICES.md'
];

function packageNotices(directory) {
  const blocks = texts.map((file) => {
    const text = readFileSync(path.join(__dirname, '..', file), 'utf8');
    if(!text.trim()) throw new Error('Empty license file: ' + file);
    return '===== ' + file + ' =====\n\n' + text;
  });
  writeFileSync(path.join(directory, 'THIRD_PARTY_NOTICES.txt'), blocks.join('\n\n'));
}

if(require.main === module) packageNotices(process.argv[2]);
module.exports = packageNotices;
