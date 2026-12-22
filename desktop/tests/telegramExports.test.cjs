const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, createHash} = require('node:crypto');
const {mkdtempSync, rmSync, readFileSync, readdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createExports} = require('../drive/telegramExports.cjs');
const {block} = require('../drive/exportDownload.cjs');

function setup(t, data, request, hash = true) {
  const dir = mkdtempSync(join(tmpdir(), 'exports-'));
  const key = randomUUID();
  const target = {peerId: 22, threadId: 10};
  const options = {stream: true};
  const file = {id: '123', name: 'movie.mp4', size: data.length,
    md5: hash ? createHash('md5').update(data).digest('hex') : '', gcid: ''};
  const api = async path => path.includes('detail') ? {...file, fileSize: data.length} : {url: 'https://cdn.example/movie'};
  let db = createExports(dir);
  t.after(async() => {
    await db.suspend(key);
    db.close();
    rmSync(dir, {recursive: true, force: true, maxRetries: 3});
  });
  const call = (action, args = {}) => db.run(key, 'owner', {action, target, options, files: [file], ...args}, null, api, request);
  const add = async() => {
    await call('add');
    const {id} = (await call('list')).jobs.at(-1);
    await call('start', {id});
    return id;
  };
  return {dir, call, add, target, file, key, restart: () => {
    db.close();
    db = createExports(dir);
  }, media: (...args) => db.media(...args)};
}

test('writes only verified ranges, resumes at the saved boundary, and reconciles interrupted sends', async t => {
  const bytes = Buffer.alloc(block + 63, 11);
  bytes.fill(43, block);
  let reached;
  const gate = new Promise(resolve => { reached = resolve; });
  const ranges = [];
  const {add, dir, call, restart} = setup(t, bytes, async(_, {headers, signal}) => {
    const range = headers.range.slice(6);
    ranges.push(range);
    if(ranges.length === 2) {
      reached();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }
    const [from, to] = range.split('-').map(Number);
    return new Response(bytes.subarray(from, to + 1), {status: 206, headers: {'content-range': 'bytes ' + range + '/' + bytes.length}});
  });
  const id = await add();
  await gate;
  let first;
  for(let n = 0; n < 100 && !first; n++) {
    first = (await call('read', {id, offset: 0})).bytes;
    if(!first) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(first, new Uint8Array(bytes.subarray(0, block)));
  await call('pause', {id});
  assert.equal((await call('list')).jobs[0].state, 'paused');
  restart();
  await call('resume', {id});
  await call('start', {id});
  await call('media', {id});
  assert.equal(ranges[1], ranges[2]);
  assert.equal(ranges.length, 3);
  assert.deepEqual(readFileSync(join(dir, id + '.part')), bytes);
  await call('prepare', {id});
  restart();
  assert.equal((await call('list')).jobs[0].state, 'uncertain');
  assert.deepEqual((await call('check')).reasons, ['queued']);
  await call('complete', {id, mid: 88, doc: '90'});
  await call('clear', {id});
  assert.deepEqual((await call('check')).candidates.map(row => ({...row})), [{mid: 88, doc: '90'}]);
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.part')), []);
  console.log('ranges', ranges, 'resumed bytes', bytes.length);
});

test('clearing verified download history keeps the upload readable and the receipt independent', async t => {
  const bytes = Buffer.alloc(64, 17);
  const {call, add, restart} = setup(t, bytes, async() => new Response(bytes));
  const id = await add();
  await call('media', {id});
  await call('clearDownload', {id});
  const part = await call('read', {id, offset: 0});
  assert.deepEqual(Buffer.from(part.bytes), bytes);
  await call('prepare', {id});
  await call('complete', {id, mid: 88, doc: '90'});
  restart();
  const [row] = (await call('list')).jobs;
  assert.equal(row.downloadCleared, true);
  assert.equal(row.state, 'done');
  await call('clearUpload', {id});
  assert.deepEqual((await call('list')).jobs, []);
  assert.equal((await call('check')).candidates[0].mid, 88);
});

test('200 response, missing provider hashes, late content matches and an isolated temporary video URL', async t => {
  const bytes = readFileSync(join(__dirname, 'fixtures/stream.mp4'));
  const {call, add, media} = setup(t, bytes, async() => new Response(bytes), false);
  const id = await add();
  const {url} = await call('media', {id});
  const response = media(url, 'bytes=123-999', new AbortController().signal);
  assert.equal(response.status, 206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(123, 1000));
  await call('prepare', {id});
  await call('complete', {id, mid: 12, doc: '55'});
  assert.equal(media(url).status, 404);
  const second = await add();
  await call('media', {id: second});
  assert.equal((await call('prepare', {id: second})).candidates[0].mid, 12);
  await call('duplicate', {id: second});
  assert.equal((await call('list')).jobs[1].state, 'duplicate');
});

test('rejects damaged data, releases cancelled jobs and refuses another owner', async t => {
  const {call, add, dir} = setup(t, Buffer.alloc(21), async() => new Response(Buffer.alloc(21, 8)));
  const id = await add();
  await assert.rejects(call('media', {id}), {reason: 'Checksum'});
  await assert.rejects(call('list', {owner: 'switched'}), {reason: 'AccountChanged'});
  await call('failed', {id, error: 'Checksum'});
  assert.deepEqual((await call('check')).reasons, ['']);
  await call('resume', {id});
  assert.deepEqual((await call('check')).reasons, ['queued']);
  await call('cancel', {id});
  assert.deepEqual((await call('check')).reasons, ['']);
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.part')), []);
});

test('shows sub-block network progress without exposing incomplete data to the uploader', async t => {
  const bytes = Buffer.alloc(4096, 7);
  let writer;
  const {call, add} = setup(t, bytes, async() => new Response(new ReadableStream({
    start(controller) {
      writer = controller;
      controller.enqueue(bytes.subarray(0, 1024));
    }
  })));
  const id = await add();
  try {
    for(let i = 0; i < 100 && !(await call('list')).jobs[0].offset; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal((await call('list')).jobs[0].offset, 1024);
    assert.equal((await call('read', {id, offset: 0})).bytes, undefined);
  } finally {
    writer.enqueue(bytes.subarray(1024));
    writer.close();
  }
  await call('media', {id});
  assert.deepEqual((await call('read', {id, offset: 0})).bytes, new Uint8Array(bytes));
});

test('coalesces verified blocks for high-speed uploads and preserves the selected mode', async t => {
  const bytes = Buffer.alloc(block * 2 + 57, 8);
  const {call} = setup(t, bytes, async() => new Response(bytes));
  await call('add');
  const {id} = (await call('list')).jobs[0];
  await call('start', {id, fast: true});
  await call('media', {id});
  assert.equal((await call('list')).jobs[0].fast, true);
  assert.deepEqual(Buffer.from((await call('read', {id, offset: 0})).bytes), bytes);
  await call('cancel', {id});
});

test('atomic submission and independent topic claims', async t => {
  const {call, target, file} = setup(t, Buffer.alloc(20));
  const results = await Promise.all([call('add'), call('add')]);
  assert.deepEqual(results.map(r => r.reasons[0]), ['', 'queued']);
  assert.deepEqual((await call('check', {target: {...target, threadId: 11}})).reasons, ['']);
  assert.deepEqual((await call('check', {files: [{...file, md5: 'a'.repeat(32)}]})).reasons, ['']);
});
