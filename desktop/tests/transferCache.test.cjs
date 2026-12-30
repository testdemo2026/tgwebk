const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {randomUUID} = require('node:crypto');
const {mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {transferCache} = require('../drive/transferCache.cjs');

test('recovers committed cache actions, migrates old parts and never replaces a kept file', t => {
  const old = mkdtempSync(join(tmpdir(), 'transfer-cache-'));
  const current = join(old, 'ToCloud');
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    db.close();
    rmSync(old, {recursive: true, force: true});
  });
  const cache = transferCache(db, current, old);
  const first = randomUUID(), second = randomUUID(), discard = randomUUID();
  writeFileSync(join(old, first + '.part'), 'first');
  assert.equal(readFileSync(cache.path(first), 'utf8'), 'first');
  assert.equal(existsSync(join(old, first + '.part')), false);
  writeFileSync(cache.path(second), 'second');
  writeFileSync(cache.path(discard), 'delete');
  cache.schedule(first, '../sample.mp4');
  cache.flush(first, '../sample.mp4');
  cache.schedule(second, 'sample.mp4');
  cache.schedule(discard);
  // A restart between the database commit and the rename must be idempotent.
  transferCache(db, current, old);
  transferCache(db, current, old);
  assert.equal(readFileSync(join(current, 'Kept', 'sample.mp4'), 'utf8'), 'first');
  assert.equal(readFileSync(join(current, 'Kept', 'sample (1).mp4'), 'utf8'), 'second');
  assert.equal(existsSync(cache.path(discard)), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_actions').get().n, 0);
});
