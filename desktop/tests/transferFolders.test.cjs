const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createTransfers} = require('../drive/transfers.cjs');

test('organizes on demand, deduplicates under a live root and allows re-saving after deletion', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tgwebk-folders-'));
  const db = createTransfers(directory, {
    encryptStringAsync: async text => Buffer.from(text),
    decryptStringAsync: async bytes => ({result: bytes.toString()})
  });
  t.after(() => {
    db.close();
    rmSync(directory, {recursive: true, force: true, maxRetries: 3});
  });
  const files = new Map();
  let id = 0;
  function create(parentId, fileName, resType = 2) {
    const fileId = String(++id);
    files.set(fileId, {fileId, fileName, parentId, resType});
    return fileId;
  }
  for(let i = 0; i < 50; i++) create('', String(i));
  const archive = create('', '其他目录');
  const other = [{id: archive, name: '其他目录'}];
  const inspected = [];
  const api = async(path, params) => {
    const {parentId, page, dirName, fileId, taskId} = params;
    if(path.endsWith('/get_file_list')) {
      const children = Array.from(files.values()).filter(f => f.parentId === parentId && !f.deleted);
      return {list: children.slice(page * 50, (page + 1) * 50), total: children.length};
    }
    if(path === 'file/create_dir') return {fileId: create(parentId, dirName)};
    if(path === 'get_res_center_token') return {taskId: create(parentId, params.name, 1)};
    if(path === 'file/get_info_by_task_id') return {fileId: taskId};
    if(path === 'file/get_file_detail') {
      inspected.push(fileId);
      const parents = [];
      for(let p = files.get(fileId).parentId; p; p = files.get(p).parentId) parents.unshift(p);
      return {fileInfo: {fullParentIds: parents.join('/')}};
    }
    throw Error(path);
  };
  const fail = reason => {throw Object.assign(Error(reason), {reason});};
  const call = (action, args, bytes) => db.run('account', 'owner', {action, ...args}, bytes, api, null, fail);
  const video = {peerId: -1, mid: 10, source: 'document:10', name: 'video.mp4', size: 3, folders: ['频道', '视频']};
  const add = (file = video, path) => call('add', {organize: true, path, files: [file]});
  const finish = async id => {
    await call('step', {id, offset: 0}, Buffer.from('abc'));
    const check = await call('step', {id});
    if(check.duplicate) return check;
    return call('step', {id});
  };
  await add();
  assert.deepEqual((await add()).reasons, ['queued']);
  assert.equal((await add(video, other)).skipped, 0);
  const [first, second] = (await call('list')).jobs;
  assert.equal(first.destination, '我的云盘 / Telegram / 频道 / 视频');
  assert.equal(second.destination, '我的云盘 / 其他目录 / 频道 / 视频');
  assert.equal((await finish(first.id)).completed, video.name);
  assert.equal((await finish(second.id)).completed, video.name);
  assert.deepEqual((await call('list')).jobs, []);
  const previous = Array.from(files.values()).find(f => f.parentId === first.parentId && f.fileName === video.name);
  inspected.length = 0;
  assert.deepEqual((await add({...video, folders: ['另一频道', '视频']})).reasons, ['saved']);
  assert.deepEqual(inspected, [previous.fileId]);
  assert.equal(Array.from(files.values()).some(row => row.fileName === '另一频道'), false);
  await add({...video, source: 'document:11', name: 'copy.mp4'});
  assert.equal((await finish((await call('list')).jobs[0].id)).duplicate, true);
  files.get(previous.fileId).deleted = true;
  assert.equal((await add()).skipped, 0);
  assert.equal((await add(video, other)).skipped, 1);
  assert.equal((await call('list')).jobs[0].parentId, first.parentId);
  assert.equal(Array.from(files.values()).filter(row => row.fileName === 'Telegram').length, 1);
  files.get(archive).deleted = true;
  await assert.rejects(add(video, other), /Directory/);
});

test('upgrades legacy deduplication keys without retaining history or losing paused jobs', t => {
  const {DatabaseSync} = require('node:sqlite');
  const directory = mkdtempSync(join(tmpdir(), 'tgwebk-migration-'));
  t.after(() => rmSync(directory, {recursive: true, force: true, maxRetries: 3}));
  const path = join(directory, 'transfers.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE records (id TEXT PRIMARY KEY, scope TEXT, file TEXT, hash TEXT, data TEXT);
    CREATE TABLE recent (scope TEXT, data TEXT);
    CREATE TABLE jobs (id TEXT PRIMARY KEY, scope TEXT, file TEXT, data TEXT, status TEXT, checkpoint BLOB, UNIQUE(scope, file));
    INSERT INTO jobs VALUES('paused', 'scope', 'file', '{}', 'paused', X'07');
    INSERT INTO records VALUES('id','scope','file','hash','{"parentId":"dir","fileId":"saved","name":"old.zip"}');
    INSERT INTO recent VALUES('scope','{"name":"old.zip"}');
  `);
  db.close();
  createTransfers(directory, {}).close();
  createTransfers(directory, {}).close();
  const next = new DatabaseSync(path);
  try {
    assert.equal(next.prepare('SELECT count(*) n FROM sqlite_master WHERE name IN (\'recent\',\'records\')').get().n, 0);
    assert.deepEqual({...next.prepare('SELECT * FROM saved_files').get()}, {
      scope: 'scope', root: 'dir', file: 'file', hash: 'hash', fileId: 'saved', parents: '["dir"]'
    });
    assert.equal(next.prepare('SELECT hex(checkpoint) value FROM jobs WHERE status=\'paused\'').get().value, '07');
  } finally {
    next.close();
  }
});
