const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} = require('node:fs');
const {cp} = require('node:fs/promises');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {prepareLogin} = require('../login.cjs');

function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'tgwebk-portable-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  return name => {
    const root = path.join(base, name);
    const sessionData = path.join(root, 'Data');
    mkdirSync(sessionData, {recursive: true});
    return {root, login: path.join(root, 'Login'), paths: {sessionData}};
  };
}

test('copying only Login to an empty profile carries both services without the browser cache', async t => {
  const make = fixture(t);
  const first = make('first');
  const save = prepareLogin(first);
  writeFileSync(path.join(first.paths.sessionData, 'Local Storage', 'fixture'), 'account');
  writeFileSync(path.join(first.paths.sessionData, 'Local State'), 'state');
  writeFileSync(path.join(first.paths.sessionData, 'cache'), 'skip');
  writeFileSync(path.join(first.login, 'Guangya', 'fixture.bin'), 'drive');
  save();
  const second = make('第二个 版本');
  await cp(first.login, second.login, {recursive: true});
  prepareLogin(second);
  assert.equal(readFileSync(path.join(second.paths.sessionData, 'Local Storage', 'fixture'), 'utf8'), 'account');
  assert.equal(readFileSync(path.join(second.paths.sessionData, 'Local State'), 'utf8'), 'state');
  assert.equal(readFileSync(path.join(second.login, 'Guangya', 'fixture.bin'), 'utf8'), 'drive');
  assert.equal(existsSync(path.join(second.paths.sessionData, 'cache')), false);
  writeFileSync(path.join(second.paths.sessionData, 'Local State'), 'new');
  prepareLogin(second);
  assert.equal(readFileSync(path.join(second.paths.sessionData, 'Local State'), 'utf8'), 'new');
});

test('moving the folder rebinds the local junction and keeps existing data', t => {
  const make = fixture(t);
  const before = make('before');
  prepareLogin(before);
  writeFileSync(path.join(before.paths.sessionData, 'Local Storage', 'fixture'), 'original');
  renameSync(before.root, path.join(path.dirname(before.root), 'after'));
  const after = make('after');
  prepareLogin(after);
  assert.equal(readFileSync(path.join(after.paths.sessionData, 'Local Storage', 'fixture'), 'utf8'), 'original');
  assert.equal(existsSync(before.root), false);
});

test('existing real storage is never removed to create a junction', t => {
  const state = fixture(t)('existing');
  const folder = path.join(state.paths.sessionData, 'Local Storage');
  mkdirSync(folder);
  assert.throws(() => prepareLogin(state), /Existing browser storage/);
  assert.ok(existsSync(folder));
});

test('redirects an existing media cache and follows the portable folder when moved', t => {
  const {connectMediaCache} = require('../storage.cjs');
  const make = fixture(t);
  const before = make('before');
  const original = path.join(before.paths.sessionData, 'Service Worker', 'CacheStorage');
  mkdirSync(original, {recursive: true});
  writeFileSync(path.join(original, 'example'), 'contents');
  const destination = root => path.join(root, 'Cache', 'Telegram', 'Media');
  mkdirSync(path.dirname(destination(before.root)), {recursive: true});
  connectMediaCache(before.paths.sessionData, destination(before.root));
  assert.equal(readFileSync(path.join(destination(before.root), 'example'), 'utf8'), 'contents');
  renameSync(before.root, path.join(path.dirname(before.root), 'after'));
  const after = make('after');
  connectMediaCache(after.paths.sessionData, destination(after.root));
  assert.equal(readFileSync(path.join(after.paths.sessionData, 'Service Worker', 'CacheStorage', 'example'), 'utf8'), 'contents');
  assert.equal(existsSync(before.root), false);
});
