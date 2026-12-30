const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createTransfers} = require('../drive/transfers.cjs');
const {partSize} = require('../drive/upload.cjs');
const {createPartDeadlines} = require('../drive/partDeadlines.cjs');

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
  const completions = [];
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
  async function request(url, {method, body, signal}) {
    if(url.searchParams.has('uploads')) return new Response('<UploadId>session</UploadId>');
    if(method === 'PUT') {
      const n = Number(url.searchParams.get('partNumber'));
      events.push(n);
      assert.deepEqual(body, input.subarray((n - 1) * partSize, n * partSize));
      await put(n, signal);
      return new Response('', {headers: {etag: String(n)}});
    }
    if(method === 'POST') completions.push(body.toString());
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
  return {events, call, append, restart, completions};
}

test('slow uploads on one account get grace without delaying isolated stalls elsewhere', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const watch = createPartDeadlines(Date.now);
  const first = watch('a', 15000);
  const isolated = watch('b', 15000);
  t.mock.timers.tick(3000);
  const second = watch('a', 15000);
  t.mock.timers.tick(12000);
  assert.equal(isolated.signal.aborted, true);
  assert.equal(first.signal.aborted, false);
  first.finish();
  t.mock.timers.tick(3000);
  assert.equal(second.signal.aborted, false);
  second.finish();
  t.mock.timers.tick(120000);
  assert.equal(second.signal.aborted, false);
  isolated.finish();
});

test('a fresh peer does not mask a single hung part and an outage staggers probes', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const watch = createPartDeadlines(Date.now);
  const hung = watch('a', 15000);
  t.mock.timers.tick(12000);
  const fresh = watch('a', 15000);
  t.mock.timers.tick(3000);
  assert.equal(hung.signal.aborted, true);
  hung.finish();
  fresh.finish();
  const parts = Array.from({length: 4}, () => watch('a', 15000));
  const count = () => parts.filter(p => p.signal.aborted).length;
  for(const delay of [15000, 15000, 5000, 5000]) {
    t.mock.timers.tick(delay);
    assert.equal(count(), 0);
  }
  t.mock.timers.tick(5000);
  assert.equal(count(), 1);
  t.mock.timers.tick(3000);
  assert.equal(count(), 2);
  parts.forEach(p => p.finish());
});

test('a timed-out PUT reuses its slot and part number without replaying later receipts', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const budgets = new Map();
  t.mock.method(AbortSignal, 'timeout', ms => {
    const signal = new AbortController().signal;
    budgets.set(signal, ms);
    return signal;
  });
  const order = [], later = Promise.withResolvers();
  const {call, append, completions} = setup(t, async(n, signal) => {
    order.push([n, budgets.get(signal)]);
    if(n === 1 && order.length === 1) {
      await later.promise;
      t.mock.timers.tick(29999);
      assert.equal(signal.aborted, false);
      t.mock.timers.tick(1);
      assert.equal(signal.aborted, true);
      throw signal.reason;
    }
    if(n === 3) later.resolve();
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, input.length);
  await call('step', {id});
  await call('step', {id, partConcurrency: 2});
  assert.deepEqual(order, [[1, undefined], [2, undefined], [3, undefined], [1, 120000]]);
  assert.equal(completions.length, 1);
  assert.deepEqual([...completions[0].matchAll(/<ETag>"(\d+)"<\/ETag>/g)].map(m => m[1]), ['1', '2', '3']);
});

test('fast part deadlines follow the checkpoint and pause suppresses replay', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const order = [];
  let paused;
  const {call, append, restart} = setup(t, async(n, signal) => {
    order.push(n);
    if(n === 2) {
      paused = call('pause', {ids: [id]});
      t.mock.timers.tick(14999);
      assert.equal(signal.aborted, false);
      t.mock.timers.tick(1);
      assert.equal(signal.aborted, true);
      throw signal.reason;
    }
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize);
  await call('prefix', {id, uploaded: 0, partConcurrency: 4});
  restart();
  await append(id, partSize, 2 * partSize);
  await call('prefix', {id, uploaded: partSize, partConcurrency: 4});
  await paused;
  assert.deepEqual(order, [1, 2]);
  const [job] = (await call('list')).jobs;
  assert.equal(job.status, 'paused');
  assert.equal(job.uploaded, partSize);
});

test('a fast second PUT starts the tail before the first replies, with ordered commit', {timeout: 10000}, async t => {
  const first = Promise.withResolvers();
  const tail = Promise.withResolvers();
  const {call, append, completions} = setup(t, async n => {
    if(n === 1) await first.promise;
    if(n === 3) tail.resolve();
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, input.length);
  await call('step', {id});
  const sending = call('step', {id, partConcurrency: 2});
  await tail.promise;
  assert.equal((await call('list')).jobs[0].uploaded, 0);
  assert.equal(completions.length, 0);
  first.resolve();
  await sending;
  assert.equal(completions.length, 1);
  assert.deepEqual([...completions[0].matchAll(/<ETag>"(\d+)"<\/ETag>/g)].map(m => m[1]), ['1', '2', '3']);
});

test('one prefix call refills from newly synced data without including the tail', {timeout: 10000}, async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const {call, append, events} = setup(t, async n => {
    if(n === 1) {
      started.resolve();
      await gate.promise;
    }
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize);
  const sending = call('prefix', {id, uploaded: 0, partConcurrency: 4});
  await started.promise;
  await append(id, partSize, input.length);
  gate.resolve();
  await sending;
  assert.equal((await call('list')).jobs[0].uploaded, 2 * partSize);
  assert.deepEqual(events.filter(Number.isInteger), [1, 2]);
});

test('a prefix stops refilling when pause waits for the lock', {timeout: 10000}, async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const {call, append, events} = setup(t, async n => {
    if(n === 1) {
      started.resolve();
      await gate.promise;
    }
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize);
  const sending = call('prefix', {id, uploaded: 0, partConcurrency: 3});
  await started.promise;
  await append(id, partSize, 2 * partSize);
  const pause = call('pause', {ids: [id]});
  gate.resolve();
  await Promise.all([pause, sending]);
  assert.equal((await call('list')).jobs[0].uploaded, partSize);
  assert.deepEqual(events.filter(Number.isInteger), [1]);
});

test('parallel prefix waits for earlier parts and reserves the final bytes for commit', {timeout: 10000}, async t => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const {call, append, completions, events} = setup(t, async n => {
    if(n === 1) await first.promise;
    if(n === 2) second.resolve();
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, 2 * partSize);
  const prefix = call('prefix', {id, uploaded: 0, partConcurrency: 3});
  await second.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await call('plan')).jobs[0].aheadParts, 1);
  assert.equal((await call('list')).jobs[0].aheadParts, undefined);
  assert.equal((await call('list')).jobs[0].uploaded, 0);
  await append(id, 2 * partSize, input.length);
  first.resolve();
  await prefix;
  assert.deepEqual(events, ['get_res_center_token', 1, 2]);
  assert.equal((await call('list')).jobs[0].uploaded, partSize * 2);
  await call('step', {id});
  await call('step', {id, partConcurrency: 3});
  assert.equal(completions.length, 1);
  assert.deepEqual([...completions[0].matchAll(/<ETag>"(\d+)"<\/ETag>/g)].map(m => m[1]), ['1', '2', '3']);
});

test('a missing middle part never advances the checkpoint past the gap', async t => {
  let reject = true;
  const {call, append, restart, events, completions} = setup(t, async n => {
    if(n === 2 && reject) throw Error('Offline');
  });
  await call('add', {files: [file], fast: true, part: MiB, stream: true});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, input.length);
  await call('step', {id});
  await call('step', {id, partConcurrency: 3});
  restart();
  assert.equal((await call('list')).jobs[0].uploaded, partSize);
  assert.equal(completions.length, 0);
  reject = false;
  await call('resume', {ids: [id]});
  await call('step', {id, partConcurrency: 3});
  assert.equal(completions.length, 1);
  assert.deepEqual(events.filter(Number.isInteger).sort(), [1, 2, 2, 3, 3]);
});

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

test('fast prefix retries before EOF across appends and restart, from the contiguous checkpoint', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const {call, append, restart, events} = setup(t, async n => {
    if(events.filter(x => x === n).length === 1) throw Error('Offline');
  });
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  const send = uploaded => call('prefix', {id, uploaded, partConcurrency: 4});
  await append(id, 0, partSize);
  await send(0);
  await append(id, partSize, partSize + MiB);
  restart();
  now += 1999;
  assert.deepEqual((await call('plan')).jobs.map(j => j.phase), ['download']);
  await send(0);
  now++;
  assert.equal((await call('plan')).jobs[0].prefix, true);
  await send(0);
  await append(id, partSize + MiB, partSize * 2);
  await send(partSize);
  const [job] = (await call('list')).jobs;
  assert.deepEqual(job.prefixRetry, {attempt: 1, at: now + 2000});
  now += 2000;
  await send(partSize);
  const [done] = (await call('list')).jobs;
  assert.equal(done.uploaded, partSize * 2);
  assert.equal(done.prefixRetry, undefined);
  assert.equal(done.phase, 'download');
  assert.deepEqual(events, ['get_res_center_token', 1, 1, 2, 2]);
});

test('repeated first PUT failures exhaust prefix retries without blocking download', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const {call, append, events} = setup(t, async() => {throw Error('Offline');});
  await call('add', {files: [file], stream: true, fast: true, part: MiB});
  const [{id}] = (await call('plan')).jobs;
  await append(id, 0, partSize);
  for(const delay of [2000, 4000, 8000, 16000]) {
    await call('prefix', {id, uploaded: 0, partConcurrency: 4});
    now += delay;
    assert.equal((await call('list')).jobs[0].prefixRetry.at, now);
  }
  await call('prefix', {id, uploaded: 0, partConcurrency: 4});
  now += 60000;
  assert.deepEqual((await call('plan')).jobs.map(j => j.phase), ['download']);
  assert.equal((await call('list')).jobs[0].deferred, true);
  assert.deepEqual(events, ['get_res_center_token', 1, 1, 1, 1, 1]);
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
