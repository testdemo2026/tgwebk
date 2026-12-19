const {test} = require('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {mkdtempSync, mkdirSync, rmSync} = require('node:fs');
const {downloadTargets} = require('../drive/downloadTargets.cjs');

function fixture(t) {
  const userData = mkdtempSync(join(tmpdir(), 'tgwebk-dirs-'));
  t.after(() => rmSync(userData, {recursive: true, force: true}));
  const downloads = join(userData, 'Downloads');
  const saved = join(userData, '收藏');
  const once = join(userData, '临时');
  for(const dir of [downloads, saved, once]) mkdirSync(dir);
  return {downloads, saved, once, open: pick => downloadTargets({userData, downloads}, pick)};
}

test('asks for every one-off download without replacing the selected default or sharing it across accounts', async t => {
  const {downloads, saved, once, open} = fixture(t);
  const answers = [saved, once, undefined];
  const calls = [];
  const targets = open(async dir => {
    calls.push(dir);
    return answers.shift();
  });
  assert.equal(await targets.folder('a', '', 'default'), downloads);
  assert.equal(await targets.folder('a', '', 'change'), saved);
  assert.equal(await targets.folder('a', saved, 'once'), once);
  assert.equal(await targets.folder('a', saved, 'once'), undefined);
  assert.equal(await targets.folder('a', saved, 'default'), saved);
  assert.deepEqual(calls, [downloads, saved, saved]);
  const restarted = open(async() => undefined);
  assert.equal(await restarted.folder('a', saved, 'default'), saved);
  assert.equal(await restarted.folder('b', saved, 'default'), undefined);
  assert.equal(restarted.allows(once), false);
});

test('routes simultaneous blob and service worker downloads by ID, never by last selected directory', async t => {
  const {once, saved, open} = fixture(t);
  const targets = open(async dir => dir);
  assert.throws(() => targets.target('123', once));
  await targets.folder('a', once, 'once');
  await targets.folder('a', saved, 'change');
  targets.target('123', once);
  targets.target('blob:tweb://app/uuid', saved);
  assert.equal(targets.take('blob:tweb://app/uuid'), saved);
  assert.equal(targets.take('123'), once);
  assert.equal(targets.take('123'), undefined);
});
