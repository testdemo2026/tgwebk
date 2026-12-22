const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createTransfers} = require('../drive/transfers.cjs');
const {partSize} = require('../drive/upload.cjs');

const MiB = 1024 * 1024;
const input = Buffer.alloc(2 * partSize + 37);
for(let i = 0; i < input.length; i += MiB) input.fill(i / MiB, i, Math.min(input.length, i + MiB));
const file = {source: 'document:123', name: 'test.mp4', size: input.length, mid: 20, peerId: -42};

function setup(t, put) {
  const directory = mkdtempSync(join(tmpdir(), 'tgwebk-stream-'));
  const storage = {
    encryptStringAsync: async text => Buffer.from(text),
    decryptStringAsync: async bytes => ({result: bytes.toString()})
  };
  let db = createTransfers(directory, storage);
  t.after(() => {
    db.close();
    rmSync(directory, {recursive: true, force: true, maxRetries: 3});
  });
  const events = [];
  const api = async path => {
    if(path === 'file/get_file_detail') return {fileId: 'done'};
    if(path.endsWith('/get_file_list')) return {list: [{fileId: 'done'}]};
    events.push(path);
    if(path === 'get_res_center_token') return {
      taskId: 'task', creds: {accessKeyID: 'fixture', secretAccessKey: 'fixture', sessionToken: 'fixture'},
      fullEndPoint: 'https://test.invalid', objectPath: 'object', bucketName: 'test'
    };
    if(path === 'file/get_info_by_task_id') return {fileId: 'done'};
    throw Error(path);
  };
  async function request(url, {method, body}) {
    if(url.searchParams.has('uploads')) return new Response('<UploadId>session</UploadId>');
    if(method === 'PUT') {
      const n = Number(url.searchParams.get('partNumber'));
      events.push(n);
      assert.deepEqual(body, input.subarray((n - 1) * partSize, n * partSize));
      await put(n);
      return new Response('', {headers: {etag: String(n)}});
    }
    events.push(method);
    return new Response('');
  }
  const call = (action, args, bytes) => db.run('user', 'drive', {action, ...args}, bytes, api, request, () => assert.fail());
  const append = async(id, start, end) => {
    for(let offset = start; offset < end; offset += MiB) {
      await call('step', {id, offset, downloading: true}, input.subarray(offset, offset + MiB));
    }
  };
  const restart = () => {
    db.close();
    db = createTransfers(directory, storage);
  };
  return {events, call, append, restart};
}

test('ordinary downloads keep streaming enabled with the default part size across restarts', async t => {
  const {call, restart} = setup(t);
  await call('add', {files: [file], stream: true, fast: false, part: MiB});
  restart();
  const [job] = (await call('plan')).jobs;
  assert.equal(job.fast, false);
  assert.equal(job.part, MiB / 2);
  assert.equal(job.stream, true);
});

test('prefix PUT overlaps appends, survives restart and reserves the tail for deduplication', {timeout: 10000}, async t => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const {call, append, events, restart} = setup(t, async n => {
    if(n === 1) {
      started.resolve();
      await gate.promise;
    }
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize - MiB);
  assert.deepEqual((await call('plan')).jobs.map(j => j.phase), ['download']);
  await append(id, partSize - MiB, partSize);
  assert.deepEqual((await call('plan')).jobs.map(j => j.phase), ['upload', 'download']);
  const sending = call('prefix', {id, uploaded: 0});
  await started.promise;
  await append(id, partSize, 2 * partSize);
  assert.equal((await call('list')).jobs[0].offset, 2 * partSize);
  const pause = call('pause', {ids: [id]});
  gate.resolve();
  await Promise.all([sending, pause]);
  restart();
  const [job] = (await call('list')).jobs;
  assert.equal(job.status, 'paused');
  assert.equal(job.uploaded, partSize);
  assert.equal(job.offset, 2 * partSize);
  await call('resume', {ids: [id]});
  await call('prefix', {id, uploaded: 0});
  await call('prefix', {id, uploaded: partSize});
  await append(id, 2 * partSize, input.length);
  await call('prefix', {id, uploaded: 2 * partSize});
  assert.deepEqual(events, ['get_res_center_token', 1, 2]);
  await call('step', {id});
  await call('step', {id});
  assert.deepEqual(events, ['get_res_center_token', 1, 2, 3, 'POST', 'file/get_info_by_task_id']);
  assert.deepEqual((await call('list')).jobs, []);
  await call('add', {files: [{...file, source: 'document:456'}], stream: true, fast: true, part: MiB});
  const other = (await call('plan')).jobs[0].id;
  await append(other, 0, partSize);
  await call('prefix', {id: other, uploaded: 0});
  await append(other, partSize, input.length);
  assert.equal((await call('step', {id: other})).duplicate, true);
  assert.equal(events.at(-1), 'DELETE');
});

test('an interrupted prefix resumes from its checkpoint after the download', async t => {
  let interrupted = false;
  const {call, append, events} = setup(t, async n => {
    if(n === 2 && !interrupted) {
      interrupted = true;
      throw new Error('Offline');
    }
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize * 2);
  await call('prefix', {id, uploaded: 0});
  await call('prefix', {id, uploaded: partSize});
  assert.deepEqual((await call('plan')).jobs.map(j => j.phase), ['download']);
  await append(id, 2 * partSize, input.length);
  for(let i = 0; i < 3; i++) await call('step', {id});
  assert.deepEqual(events, ['get_res_center_token', 1, 2, 2, 3, 'POST', 'file/get_info_by_task_id']);
});
