const {DatabaseSync} = require('node:sqlite');
const {randomUUID, randomBytes} = require('node:crypto');
const {mkdirSync, rmSync} = require('node:fs');
const {open} = require('node:fs/promises');
const {join} = require('node:path');
const {download, describe, block, reject} = require('./exportDownload.cjs');

function identities(owner, file, sha) {
  const keys = [];
  if(sha) keys.push('sha:' + sha);
  if(file.gcid) keys.push('gcid:' + file.gcid);
  if(file.md5) keys.push('md5:' + file.md5);
  if(!file.gcid && !file.md5) keys.push(JSON.stringify([owner, file.id, file.updated]));
  return keys.map(key => file.size + ':' + key);
}

function createExports(directory, cacheDirectory = directory) {
  mkdirSync(directory, {recursive: true});
  const db = new DatabaseSync(join(directory, 'exports.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, scope TEXT, dest TEXT, data TEXT);
    CREATE TABLE IF NOT EXISTS receipts(dest TEXT, identity TEXT, mid INTEGER, doc TEXT, PRIMARY KEY(dest,identity,mid));
    CREATE TABLE IF NOT EXISTS claims(dest TEXT, identity TEXT, id TEXT, PRIMARY KEY(dest,identity));
  `);
  const all = db.prepare('SELECT data FROM tasks WHERE scope=? ORDER BY rowid');
  const put = db.prepare('INSERT INTO tasks(id,scope,dest,data) VALUES(?,?,?,?)');
  const update = db.prepare('UPDATE tasks SET data=? WHERE id=?');
  const receipt = db.prepare('SELECT mid, doc FROM receipts WHERE dest=? AND identity=?');
  const claim = db.prepare('SELECT id FROM claims WHERE dest=? AND identity=?');
  const reserve = db.prepare('INSERT OR IGNORE INTO claims VALUES(?,?,?)');
  const release = db.prepare('DELETE FROM claims WHERE id=?');
  const live = new Map();
  const cache = require('./transferCache.cjs').transferCache(db, cacheDirectory, directory);
  const path = cache.path;
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function save(job) {
    update.run(JSON.stringify(job), job.id);
  }
  function finish(job, state) {
    transaction(() => {
      cache.schedule(job.id);
      job.state = state;
      if(state === 'cancelled' && (!job.sha || job.downloadCleared)) {
        db.prepare('DELETE FROM tasks WHERE id=?').run(job.id);
      } else save(job);
      release.run(job.id);
    });
    live.delete(job.id);
    cache.flush(job.id);
  }
  for(const row of db.prepare('SELECT data FROM tasks').all()) {
    const job = JSON.parse(row.data);
    if(job.state === 'sending') job.state = 'uncertain';
    if(job.state === 'running') job.state = 'queued';
    // Older versions could leave a part beside the database after a crash.
    if(['done', 'cancelled', 'duplicate'].includes(job.state) && !job.options?.keepCache) {
      rmSync(join(directory, job.id + '.part'), {force: true});
    }
    if(['queued', 'uncertain'].includes(job.state)) save(job);
  }

  async function run(key, owner, args, bytes, api, request) {
    if(args.owner && owner !== args.owner) reject('AccountChanged');
    const scope = JSON.stringify([key, owner]);
    const {action, id, target, files, options} = args;
    const result = {owner};
    if(action === 'suspend') {
      await suspend(key);
      return result;
    }
    if(action === 'recover') {
      for(const item of all.all(scope)) {
        const job = JSON.parse(item.data);
        if(job.state === 'sending' || job.state === 'running') {
          const old = live.get(job.id);
          old?.controller.abort();
          await old?.work;
          live.delete(job.id);
          const state = job.state === 'sending' ? 'uncertain' : 'queued';
          save({...((old && old.job) || job), state});
        }
      }
      return result;
    }
    if(action === 'list') {
      return {...result, jobs: all.all(scope).map(row => {
        const job = JSON.parse(row.data);
        const received = live.get(job.id)?.received;
        if(received > job.offset) job.offset = received;
        return job;
      })};
    }
    if(action === 'describe') {
      if(typeof id !== 'string' || !id) reject('Invalid');
      return {...result, file: await describe(api, id)};
    }
    if(action === 'check' || action === 'add') {
      if(!Number.isSafeInteger(target?.peerId) || !target.peerId || !Number.isSafeInteger(target.threadId || 0) ||
        !Array.isArray(files) || files.length > 5000) reject('Invalid');
      const dest = JSON.stringify([key, target.peerId, target.threadId || 0]);
      const seen = new Set();
      const batch = randomUUID();
      const candidates = new Map();
      const reasons = transaction(() => files.map(file => {
        if(typeof file.id !== 'string' || !file.id || typeof file.name !== 'string' || !file.name ||
          !Number.isSafeInteger(file.size) || file.size <= 0) reject('Invalid');
        const keys = identities(owner, file);
        const reason = keys.some(k => seen.has(k)) ? 'batch' : keys.some(k => claim.get(dest, k)) ? 'queued' :
          !options.force && keys.some(k => {
            if(!file.md5 && !file.gcid) return false;
            const rows = receipt.all(dest, k);
            for(const row of rows) candidates.set(row.mid, row);
            return rows.length;
          }) ? 'saved' : '';
        keys.forEach(k => seen.add(k));
        if(!reason && action === 'add') {
          const job = {id: randomUUID(), batch, target, file, options, state: 'queued', offset: 0, uploaded: 0,
            randomId: String(randomBytes(8).readBigUInt64LE() >> 1n)};
          put.run(job.id, scope, dest, JSON.stringify(job));
          keys.forEach(k => reserve.run(dest, k, job.id));
        }
        return reason;
      }));
      return {...result, reasons, candidates: [...candidates.values()]};
    }
    if(action === 'invalidate') {
      const dest = JSON.stringify([key, target.peerId, target.threadId || 0]);
      transaction(() => args.mids.forEach(mid => db.prepare('DELETE FROM receipts WHERE dest=? AND mid=?').run(dest, mid)));
      return result;
    }
    const row = db.prepare('SELECT data,dest FROM tasks WHERE scope=? AND id=?').get(scope, id);
    if(!row) reject('Missing');
    const {dest} = row;
    const task = live.get(id);
    const job = task?.job || JSON.parse(row.data);
    const keys = () => identities(owner, job.file, job.sha);
    if(action === 'start') {
      if(task || job.state !== 'queued') reject('Inactive');
      const controller = new AbortController();
      const entry = {job, controller, key};
      live.set(id, entry);
      Object.assign(job, {state: 'running', fast: args.fast === true, uploaded: args.offset || 0, sha: undefined, error: undefined});
      save(job);
      const resume = job.offset;
      job.offset = 0;
      entry.work = download(path(id), job, api, request, controller.signal, () => save(job), args.limit, resume, pos => entry.received = pos)
      .catch(error => {
        if(error.reason === 'Restart') job.offset = 0;
        entry.error = error.reason || error.code || 'Download';
      }).finally(() => save(job));
      return result;
    }
    // Clearing one history must keep the other stage and its temporary file alive.
    if(action === 'clearDownload' && job.sha || action === 'clearUpload' && ['done', 'duplicate'].includes(job.state)) {
      if(action === 'clearDownload') job.downloadCleared = true;
      else job.uploadCleared = true;
      if(job.downloadCleared && (job.uploadCleared || job.state === 'cancelled')) {
        db.prepare('DELETE FROM tasks WHERE id=?').run(id);
      } else save(job);
      return result;
    }
    if(action === 'clear' && ['done', 'cancelled', 'duplicate'].includes(job.state)) {
      db.prepare('DELETE FROM tasks WHERE id=?').run(id);
      return result;
    }
    if(job.state === 'uncertain' && action === 'discard') {
      finish(job, 'cancelled');
      return result;
    }
    if(job.state === 'uncertain' && action === 'retryUnconfirmed') {
      job.state = 'queued';
      save(job);
      return result;
    }
    if(action === 'resume' && ['paused', 'failed'].includes(job.state)) {
      transaction(() => {
        for(const identity of identities(owner, job.file)) {
          const other = claim.get(dest, identity);
          if(other && other.id !== id) reject('PendingDuplicate');
          reserve.run(dest, identity, id);
        }
        job.state = 'queued';
        save(job);
      });
      return result;
    }
    if(action === 'failed' && job.state === 'paused') return result;
    if(['pause', 'cancel', 'failed'].includes(action) && ['queued', 'running', 'failed', 'paused'].includes(job.state)) {
      if(task) {
        task.controller.abort();
        await task.work;
        if(live.get(id) !== task) return result;
        live.delete(id);
      }
      if(action === 'cancel') finish(job, 'cancelled');
      else {
        job.state = action === 'pause' ? 'paused' : 'failed';
        job.error = args.error;
        transaction(() => {
          if(job.state === 'failed') release.run(id);
          save(job);
        });
      }
      return result;
    }
    if(action === 'uncertain' && job.state === 'sending') {
      job.state = 'uncertain';
      job.error = args.error;
      live.delete(id);
      save(job);
      return result;
    }
    if(action === 'rejected' && job.state === 'sending') {
      job.state = 'failed';
      job.error = args.error;
      live.delete(id);
      transaction(() => {
        release.run(id);
        save(job);
      });
      return result;
    }
    if(action === 'complete' && ['sending', 'uncertain'].includes(job.state)) {
      const {mid, doc} = args;
      if(!Number.isSafeInteger(mid) || mid <= 0 || !doc) reject('Receipt');
      const keep = job.options.keepCache === true && job.file.name;
      transaction(() => {
        cache.schedule(id, keep);
        keys().forEach(k => db.prepare('INSERT OR REPLACE INTO receipts VALUES(?,?,?,?)').run(dest, k, mid, String(doc)));
        Object.assign(job, {mid, doc, state: 'done', uploaded: job.file.size});
        save(job);
        release.run(id);
      });
      live.delete(id);
      cache.flush(id, keep);
      return result;
    }
    if(!task || job.state !== 'running' || task.controller.signal.aborted) reject('Inactive');
    if(task.error) reject(task.error);
    if(action === 'read') {
      const offset = args.offset;
      if(!Number.isSafeInteger(offset) || offset < 0 || offset >= job.file.size) reject('Invalid');
      // One 4 MiB range only feeds eight fast Telegram parts. Coalesce
      // already verified ranges without delaying a streaming first read.
      const available = job.sha && job.fast ? 4 * block : block;
      const length = Math.min(available, job.file.size - offset);
      const info = {...result, downloaded: job.offset};
      if((!job.options.stream || offset + length === job.file.size) && !job.sha || offset + length > job.offset) return info;
      const handle = await open(path(id), 'r');
      try {
        const {buffer, bytesRead} = await handle.read(Buffer.alloc(length), 0, length, offset);
        if(bytesRead !== length) reject('Storage');
        if(live.get(id) !== task || task.controller.signal.aborted) reject('Inactive');
        if(!job.uploadStarted) {
          job.uploadStarted = true;
          save(job);
        }
        return {...info, bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, length)};
      } finally {
        await handle.close();
      }
    }
    if(action === 'media') {
      await task.work;
      if(live.get(id) !== task || task.controller.signal.aborted) reject('Inactive');
      if(task.error) reject(task.error);
      task.token = '/_guangya/media/export-' + randomUUID();
      return {...result, url: task.token};
    }
    if(action === 'progress') {
      job.uploaded = args.uploaded;
      save(job);
      return result;
    }
    if(!job.sha && action === 'prepare') {
      await task.work;
      if(live.get(id) !== task || task.controller.signal.aborted) reject('Inactive');
      if(task.error) reject(task.error);
    }
    if(job.sha && action === 'prepare') {
      const hash = keys()[0];
      if(!job.options.force) {
        const candidates = receipt.all(dest, hash);
        if(candidates.length) return {...result, candidates};
        const other = claim.get(dest, hash);
        if(other && other.id !== id) {
          const prior = db.prepare('SELECT data FROM tasks WHERE id=?').get(other.id);
          if(prior && JSON.parse(prior.data).state === 'sending') return {...result, wait: true};
          reject('PendingDuplicate');
        }
        reserve.run(dest, hash, id);
      }
      job.state = 'sending';
      save(job);
      return result;
    }
    if(job.sha && action === 'duplicate') {
      finish(job, 'duplicate');
      return result;
    }
    reject('Invalid');
  }
  function media(url, range, signal) {
    if(!url.startsWith('/_guangya/media/export-')) return;
    const task = [...live.values()].find(item => item.token === url);
    if(!task) return new Response(null, {status: 404});
    const {id, file: {size}} = task.job;
    const parts = range && /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = parts ? Number(parts[1]) : 0;
    const end = parts?.[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
    if(start > end || range && !parts) return new Response(null, {status: 416});
    const stream = require('node:fs').createReadStream(path(id), {start, end, signal});
    return new Response(require('node:stream').Readable.toWeb(stream), {status: parts ? 206 : 200, headers: {
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store',
      'content-length': String(end - start + 1), 'access-control-allow-origin': 'tweb://app',
      ...(parts && {'content-range': 'bytes ' + start + '-' + end + '/' + size})
    }});
  }
  async function suspend(key) {
    for(const task of live.values()) {
      if(task.key !== key || task.job.state !== 'running') continue;
      task.controller.abort();
      await task.work;
      if(live.get(task.job.id) === task) {
        live.delete(task.job.id);
        task.job.state = 'queued';
        save(task.job);
      }
    }
  }
  return {run, media, suspend, close: () => db.close()};
}

module.exports = {createExports};
