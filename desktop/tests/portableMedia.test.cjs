const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {createMedia} = require('../portable/media.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'tweb-files-'));
  const dir = join(root, 'Cache/Telegram');
  fs.mkdirSync(dir, {recursive: true});
  let media = createMedia(root);
  t.after(async() => {
    await media.close();
    fs.rmSync(root, {recursive: true, force: true});
  });
  const call = args => media.call(args);
  const keys = (offset, limit, owner = 15, total = 12, hls = false) => ({
    name: hls ? 'cachedHlsStreamChunks' : 'cachedStreamChunks',
    url: 'https://tweb-cache.invalid/1-45?offset=' + offset + '&limit=' + limit + '&owner=' + owner + '&total=' + total
  });
  return {
    call, keys, dir,
    restart: async() => { await media.close(); media = createMedia(root); },
    files: () => fs.readdirSync(dir, {recursive: true}).filter(p => fs.statSync(join(dir, p)).isFile()),
    put: (key, data, headers) => call({op: 'put', ...key, bytes: Uint8Array.from(Buffer.from(data)).buffer, headers}),
    get: async key => {
      const row = await call({op: 'match', ...key});
      return row && Buffer.from(row.body).toString();
    }
  };
}

test('out of order ranges survive restart, conflict, expiry and tampering', async t => {
  const {call, keys, dir, restart, files, put, get} = fixture(t);
  await put(keys(8, 8), 'ijkl');
  await put(keys(0, 5), 'abcde');
  await put(keys(0, 5, 15, 12, true), 'abcde');
  assert.equal(files().length, 2);
  await assert.rejects(put(keys(4, 4), 'Xfgh'), /Different content/);
  await restart();
  assert.equal(await get(keys(0, 12)), null);
  await put(keys(4, 4, 16), 'efgh');
  assert.ok(files().every(p => p.endsWith('.part')));
  await put(keys(4, 4, 15, 12, true), 'efgh');
  assert.equal(await get(keys(1, 10)), 'bcdefghijk');
  await restart();
  assert.equal(await get(keys(0, 12)), 'abcdefghijkl');
  await call({op: 'clear', name: 'cachedHlsStreamChunks'});
  assert.equal(await get(keys(0, 12)), null);
  assert.equal(await get(keys(8, 8)), 'ijkl');
  await put(keys(5, 3), 'fgh');
  const path = join(dir, files().find(p => p.endsWith('.bin')));
  fs.writeFileSync(path, 'abcdefghijkl'.toUpperCase());
  assert.equal(await get(keys(0, 5)), null);
  assert.equal(await get(keys(4, 4, 16)), 'efgh');
});

test('encrypted payloads stay internal and never merge with public chunks', async t => {
  const {keys, files, put, get, restart} = fixture(t);
  const headers = {'x-tweb-encrypted': '1'};
  await put(keys(0, 12), 'encrypted longer payload', headers);
  await restart();
  assert.equal(await get(keys(0, 12)), 'encrypted longer payload');
  assert.equal(await get(keys(0, 5)), null);
  assert.ok(files().every(p => p.includes('Encrypted')));
});

test('identical wallpapers survive independent store eviction', async t => {
  const {put, get, call, files} = fixture(t);
  const plain = {name: 'cachedFiles', url: 'https://tweb-cache.invalid/document_701?owner=8', hint: 'Wallpapers'};
  const chat = {name: 'cachedChatBackgrounds', url: 'https://tweb-cache.invalid/backgrounds/a?owner=8'};
  await put(plain, 'wallpaper');
  await put(chat, 'wallpaper');
  assert.equal(files().length, 1);
  await call({op: 'clear', name: 'cachedFiles'});
  assert.equal(await get(chat), 'wallpaper');
  await call({op: 'clear', name: 'cachedChatBackgrounds'});
  assert.equal(files().length, 0);
});
