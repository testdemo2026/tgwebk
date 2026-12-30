const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {spawnSync} = require('node:child_process');

const packageNotices = require('../../scripts/package-notices.cjs');

test('bundles the original project and component licenses without local paths', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tgwebk-notices-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  packageNotices(dir);
  const notices = readFileSync(join(dir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  for(const file of ['LICENSE', 'desktop/drive/LICENSE', 'src/vendor/solid/LICENSE']) {
    assert.ok(notices.includes(readFileSync(resolve(__dirname, '../..', file), 'utf8')));
  }
  assert.ok(!notices.includes(resolve(__dirname, '../..')));
  assert.doesNotMatch(notices, /telegram-3d-star|GPL-2\.0-only/);
});

test('verifies the archived ASAR and the outer portable ZIP', {skip: process.platform !== 'win32'}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-zip-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const tool = resolve(__dirname, '../scripts/verify-package.ps1');
  for(const [i, [extra, expected]] of [
    ['', null],
    ['tgwebk-1-Portable/Login/test.txt', /Unsafe or duplicate ZIP/],
    ['app/Cache/debug.txt', /Remove private/],
    ['app/web/.env.local', /Remove private/],
    ['app/web/test.js.map', /Remove private/],
    ['app/web/__desktop_regression__/index.html', /Remove private/],
    ['app/package.json', /strictly equal/],
    ['tgwebk-1-Portable/Logs/test.log', /Unsafe or duplicate ZIP/]
  ].entries()) {
    const cwd = join(dir, String(i));
    const file = (name, data = 'sample') => {
      mkdirSync(join(cwd, name, '..'), {recursive: true});
      writeFileSync(join(cwd, name), data);
    };
    for(const name of ['web/index.html', 'drive/LICENSE', 'main.cjs']) file('app/' + name);
    file('app/package.json', '{"version":"1"}');
    for(const name of ['tgwebk.exe', 'resources/LICENSE.electron', 'resources/LICENSES.chromium.html', 'resources/LICENSE.tweb']) {
      file('tgwebk-1-Portable/' + name);
    }
    packageNotices(join(cwd, 'tgwebk-1-Portable/resources'));
    if(extra) file(extra, '{"version":"2"}');
    const packed = spawnSync(process.execPath, ['-e', 'require(\'@electron/asar\').createPackage(...process.argv.slice(1))',
      join(cwd, 'app'), join(cwd, 'tgwebk-1-Portable/resources/app.asar')], {cwd: __dirname, encoding: 'utf8'});
    assert.equal(packed.status, 0, packed.stderr);
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      'Compress-Archive tgwebk-1-Portable test.zip; & $env:VERIFY_SCRIPT -Archive (Resolve-Path test.zip) -Version 1'
    ], {cwd, env: {...process.env, VERIFY_SCRIPT: tool}, encoding: 'utf8', windowsHide: true});
    assert.equal(result.status, expected ? 1 : 0, extra + result.stderr);
    if(expected) assert.match(result.stderr, expected);
  }
});
