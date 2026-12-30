import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';

function verify(path, data, expected) {
  assert.equal(createHash('sha256').update(data).digest('hex'), expected,
    'Verify the upstream artifact and rebuild ' + path + ' before updating its checksum.');
}

for(const [name, files] of Object.entries({
  'opus-dred': ['opus.wasm', 'opus.nosimd.wasm', 'weights.bin'],
  rnnoise: ['rnnoise.wasm', 'rnnoise.nosimd.wasm', 'weights.bin'],
  tlottie: ['tlottie.wasm', 'tlottie.nosimd.wasm']
})) {
  test('vendored ' + name + ' matches documented checksums', () => {
    const root = 'src/vendor/' + name + '/';
    const lines = readFileSync(root + 'README.md', 'utf8').split(/\r?\n/);
    for(const file of files) {
      const row = lines.find((line) => line.startsWith('| `' + file + '` |'));
      const expected = row?.match(/[0-9a-f]{64}/g)?.at(-1);
      assert.ok(expected, 'Restore the checksum row for ' + file);
      const bytes = readFileSync(root + file);
      verify(root + file, bytes, expected);
      bytes[0] ^= 1;
      assert.throws(() => verify(root + file, bytes, expected), /upstream artifact/);
    }
  });
}
