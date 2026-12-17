const {app, safeStorage, BrowserWindow, ipcMain} = require('electron');
const {createBridge} = require('../drive/bridge.cjs');
const {createTransfers} = require('../drive/transfers.cjs');
const {partSize} = require('../drive/upload.cjs');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {readFileSync, existsSync} = require('node:fs');
const {createHash, randomUUID} = require('node:crypto');

const [directory, key, phase] = process.argv.slice(-3);
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.disableHardwareAcceleration();

async function check() {
  const win = new BrowserWindow({show: false, webPreferences: {preload: join(__dirname, '../downloads-preload.cjs')}});
  await win.loadURL('about:blank');
  const activity = require('../drive/background.cjs').attachTransferBackground(win);
  const db = createTransfers(directory, safeStorage, activity);
  const input = Buffer.alloc(partSize + 117);
  for(let i = 0; i < input.length; i++) input[i] = i % 251;
  const file = {source: 'document:123', name: 'movie.mp4', size: input.length, mid: 20, peerId: -42};
  const puts = [];
  const request = async(url, options) => {
    const path = new URL(url).pathname;
    if(path.endsWith('/user/me')) return Response.json({sub: 'drive-user'});
    if(path.endsWith('/get_res_center_token')) return Response.json({data: {
      taskId: 'job1', creds: {accessKeyID: 'fixture', secretAccessKey: 'private-test-secret', sessionToken: 'fixture'},
      fullEndPoint: 'https://test.invalid', objectPath: 'object', bucketName: 'test'
    }});
    if(path.endsWith('/check_can_flash_upload')) {
      const hash = createHash('sha1');
      for(let i = 0; i < input.length; i += 262144) {
        hash.update(createHash('sha1').update(input.subarray(i, i + 262144)).digest());
      }
      assert.equal(JSON.parse(options.body).gcid, hash.digest('hex').toUpperCase());
      return Response.json({data: {canFlashUpload: false}});
    }
    if(path.endsWith('/get_info_by_task_id')) return Response.json({data: {fileId: 'saved'}});
    if(path !== '/object') throw new Error('unexpected network');
    if(url.searchParams.has('uploads')) return new Response('<UploadId>saved-session</UploadId>');
    assert.equal(url.searchParams.get('uploadId'), 'saved-session');
    if(options.method === 'PUT') {
      const n = Number(url.searchParams.get('partNumber'));
      assert.ok(input.subarray((n - 1) * partSize, n * partSize).equals(options.body));
      puts.push(n);
      return new Response('', {headers: {etag: 'etag-' + n}});
    }
    assert.match(options.body.toString(), /etag-1.*etag-2/);
    return new Response('');
  };
  const bridge = createBridge(request, {load: async() => ({access_token: 'fixture'})}, db);
  ipcMain.handle('guangya', (_event, ...args) => bridge(...args));
  async function call(action, params = {}, bytes) {
    const value = await bridge(key, {op: 'telegramTransfer', action, ...params}, bytes);
    assert.equal(value.error, undefined);
    return value;
  }
  async function download(read) {
    while(read) {
      const {id, offset, limit} = read;
      read = (await call('step', {id, offset}, input.subarray(offset, offset + limit))).read;
    }
    await call('step');
  }
  if(phase === 'download') {
    assert.equal((await call('add', {files: [file, file]})).skipped, 1);
    const {read} = await call('step');
    await call('step', {id: read.id, offset: 0}, input.subarray(0, read.limit));
    assert.ok(readFileSync(join(directory, read.id + '.part')).equals(input.subarray(0, read.limit)));
    assert.equal((await call('pause', {ids: [read.id]})).active, false);
    assert.equal((await call('resume', {ids: [read.id]})).active, true);
  } else if(phase === 'upload') {
    const {read} = await call('step');
    assert.equal(read.offset, 524288);
    await download(read);
    await call('step');
    assert.deepEqual(puts, [1], JSON.stringify(await call('list')));
    // The same bytes under a different Telegram ID cannot overtake a multipart upload.
    await call('add', {files: [{...file, source: 'document:457'}]});
    const second = (await call('list')).jobs.find(job => job.id !== read.id);
    for(let offset = 0; offset < input.length; offset += second.part) {
      await call('step', {id: second.id, offset}, input.subarray(offset, offset + second.part));
    }
    await call('step', {id: second.id});
    await call('priority', {ids: [second.id]});
    assert.deepEqual((await call('plan')).jobs.map(job => job.id), [read.id]);
    await call('step', {id: read.id, failed: true});
    assert.deepEqual((await call('plan')).jobs, []);
    await call('resume', {ids: [read.id]});
    await call('cancel', {ids: [second.id]});
    assert.equal((await call('list')).jobs[0].uploaded, partSize);
  } else {
    await call('list');
    win.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(win.isDestroyed(), false);
    assert.equal(win.isVisible(), false);
    const value = await win.webContents.executeJavaScript('window.guangya(\'' + key + '\', {op:\'telegramTransfer\',action:\'step\'})');
    assert.equal(value.active, false);
    assert.deepEqual(puts, [2]);
    const {jobs, records} = await call('list');
    assert.equal(jobs.length, 0);
    assert.equal(records[0].fileId, 'saved');
    assert.ok(!existsSync(join(directory, records[0].id + '.part')));
    assert.equal((await call('add', {files: [file]})).skipped, 1);
    assert.equal((await call('check', {files: [file], force: true})).skipped, 0);
    assert.deepEqual((await call('check', {files: [{...file, source: 'document:457'}]})).reasons, ['saved']);
    await call('add', {files: [{...file, source: 'document:456'}]});
    await download((await call('step')).read);
    assert.equal((await call('list')).jobs.length, 0);
    assert.deepEqual(puts, [2]);
    await call('clear', {ids: [records[0].id]});
    assert.equal((await call('list')).records.length, 0);
    assert.equal((await call('add', {files: [file]})).skipped, 0);
    await download((await call('step')).read);
    await call('step');
    await call('step');
    assert.deepEqual(puts, [2, 1, 2]);
    assert.equal((await call('list')).records.length, 1);
    const other = await bridge(randomUUID(), {op: 'telegramTransfer', action: 'list'});
    assert.deepEqual(other.records, []);
    const mismatch = await bridge(key, {op: 'telegramTransfer', action: 'clear', owner: 'different', ids: [records[0].id]});
    assert.equal(mismatch.error, 'AccountChanged');
    const failed = {...file, source: 'document:789'};
    await call('add', {files: [failed]});
    const {read} = await call('step');
    for(let i = 0; i < 5; ++i) await call('step', {id: read.id, failed: true});
    assert.equal((await call('list')).jobs[0].status, 'failed');
    await call('cancel', {ids: [read.id]});
    assert.equal((await call('check', {files: [failed]})).skipped, 0);
    await call('add', {files: [failed, {...failed, source: 'document:999'}], part: 1048576});
    const [first, second] = (await call('plan')).jobs;
    assert.equal(first.part, 1048576);
    await call('priority', {ids: [second.id]});
    assert.equal((await call('plan')).jobs[0].id, second.id);
    await call('step', {id: second.id, failed: true});
    assert.deepEqual((await call('plan')).jobs.map(job => job.id), [first.id]);
    await call('step', {id: first.id, offset: 0}, input.subarray(0, first.part));
    assert.equal((await call('list')).jobs.find(job => job.id === first.id).offset, first.part);
    await call('cancel', {ids: [first.id, second.id]});
    const history = await call('list');
    assert.ok(history.recent.find(item => item.reason === 'content'));
    await call('clearRecent');
    assert.equal((await call('list')).recent.length, 0);
    assert.equal((await call('list')).records.length, 1);
  }
  db.close();
  win.destroy();
}

app.whenReady().then(check).then(() => app.exit(0)).catch(error => {
  console.error(error);
  app.exit(1);
});
