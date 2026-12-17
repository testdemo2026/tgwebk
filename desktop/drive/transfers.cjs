const {DatabaseSync} = require('node:sqlite');
const {createHash, randomUUID} = require('node:crypto');
const {mkdirSync, createReadStream} = require('node:fs');
const {open, rm, stat} = require('node:fs/promises');
const {join} = require('node:path');
const {upload, partSize} = require('./upload.cjs');

const chunk = 512 * 1024;

async function fingerprint(path, size) {
  const block = size <= 0x8000000 ? 262144 : size <= 0x10000000 ? 524288 : size <= 0x20000000 ? 1048576 : 2097152;
  const gcid = createHash('sha1');
  const sha = createHash('sha256');
  let rest = Buffer.alloc(0);
  for await (const bytes of createReadStream(path, {highWaterMark: block})) {
    sha.update(bytes);
    const data = rest.length ? Buffer.concat([rest, bytes]) : bytes;
    if(data.length >= block) gcid.update(createHash('sha1').update(data.subarray(0, block)).digest());
    rest = data.length >= block ? data.subarray(block) : data;
  }
  if(rest.length) gcid.update(createHash('sha1').update(rest).digest());
  return {gcid: gcid.digest('hex').toUpperCase(), hash: sha.digest('hex')};
}

// Serialize changes to each file independently, including pause/cancel during a PUT.
// Paths, OSS capabilities and the raw upload state never cross IPC.
function createTransfers(directory, safeStorage, activity = () => {}) {
  mkdirSync(directory, {recursive: true});
  const db = new DatabaseSync(join(directory, 'transfers.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, scope TEXT, file TEXT, data TEXT, status TEXT, checkpoint BLOB,
      UNIQUE(scope, file)
    );
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY, scope TEXT, file TEXT, hash TEXT, data TEXT
    );
    CREATE INDEX IF NOT EXISTS by_file ON records(scope, file);
    CREATE INDEX IF NOT EXISTS by_hash ON records(scope, hash);
    CREATE TABLE IF NOT EXISTS recent (scope TEXT, data TEXT);
    CREATE INDEX IF NOT EXISTS recent_scope ON recent(scope);
    CREATE TABLE IF NOT EXISTS fingerprints (
      scope TEXT, file TEXT, hash TEXT, gcid TEXT, PRIMARY KEY(scope, file)
    );
  `);
  const statements = new Map();
  function query(sql) {
    if(!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  async function readState(buffer) {
    if(buffer) return JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(buffer))).result);
  }
  const filePath = id => join(directory, id + '.part');
  const history = (scope, file, hash) => query('SELECT 1 FROM records WHERE scope=? AND (file=? OR hash=?)').get(scope, file, hash || '');
  const save = job => query('UPDATE jobs SET data=?, status=? WHERE id=?').run(JSON.stringify(job), job.status, job.id);
  const active = scope => !!query('SELECT 1 FROM jobs WHERE scope=? AND status=\'running\'').get(scope);
  const pending = scope => query('SELECT * FROM jobs WHERE scope=? AND status=\'running\' ORDER BY rowid LIMIT 1').get(scope);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const locks = new Map();
  const rates = new Map();
  function sample(job, position) {
    const now = Date.now();
    let rate = rates.get(job.id);
    if(!rate || rate.phase !== job.phase) {
      rate = {phase: job.phase, position, at: now, speed: 0};
      rates.set(job.id, rate);
    } else if(now - rate.at >= 400) {
      rate.speed = Math.max(0, Math.round((position - rate.position) * 1000 / (now - rate.at)));
      rate.position = position;
      rate.at = now;
    }
  }
  function log(scope, entry) {
    query('INSERT INTO recent VALUES(?,?)').run(scope, JSON.stringify({...entry, date: Date.now()}));
    query('DELETE FROM recent WHERE scope=? AND rowid <= (SELECT rowid FROM recent WHERE scope=? ORDER BY rowid DESC LIMIT 1 OFFSET 500)').run(scope, scope);
  }
  async function run(key, owner, args, ...rest) {
    const ids = args.id ? [args.id] : Array.isArray(args.ids) ? args.ids : [];
    const wait = ids.map(id => locks.get(id)).filter(Boolean);
    const promise = Promise.all(wait).then(() => execute(key, owner, args, ...rest));
    const settled = promise.catch(() => {});
    for(const id of ids) locks.set(id, settled);
    try {
      return await promise;
    } finally {
      for(const id of ids) if(locks.get(id) === settled) locks.delete(id);
    }
  }

  async function execute(key, owner, args, bytes, api, request, fail) {
    const scope = JSON.stringify([key, owner]);
    const {action, ids, parentId = '', force = false} = args;
    if(args.owner && args.owner !== owner) fail('AccountChanged');
    const result = {owner};
    if(action === 'add' || action === 'check') {
      if(!Array.isArray(args.files) || args.files.length > 5000 || typeof parentId !== 'string') fail('Invalid');
      const seen = new Set();
      const fast = args.fast !== false;
      const part = fast && [262144, chunk, 1048576].includes(args.part) ? args.part : chunk;
      const reasons = [];
      const destination = typeof args.destination === 'string' ? args.destination.slice(0, 1024) : '';
      let skipped = 0;
      transaction(() => {
        for(const {peerId, mid, name, size, source} of args.files) {
          if(!Number.isSafeInteger(peerId) || !Number.isSafeInteger(mid) || !Number.isSafeInteger(size) ||
            size <= 0 || size > partSize * 10000 || typeof name !== 'string' || !name || name.length > 1024 ||
            typeof source !== 'string' || !/^(document|photo):-?\d+(:[\w-]+)?$/.test(source)) fail('Invalid');
          const file = source + '/' + size;
          const known = query('SELECT hash FROM fingerprints WHERE scope=? AND file=?').get(scope, file);
          const reason = seen.has(file) ? 'batch' : query('SELECT 1 FROM jobs WHERE scope=? AND file=?').get(scope, file) ?
            'queued' : !force && history(scope, file, known?.hash) ? 'saved' : '';
          reasons.push(reason);
          if(reason) {
            if(action === 'add') log(scope, {id: randomUUID(), source, name, peerId, mid, size, destination, status: 'skipped', reason});
            skipped++;
            continue;
          }
          seen.add(file);
          if(action === 'check') continue;
          const job = {id: randomUUID(), file, source, peerId, mid, name, size, parentId, destination, force, fast, part,
            status: 'running', offset: 0, uploaded: 0, phase: 'download'};
          query('INSERT INTO jobs VALUES(?,?,?,?,?,NULL)').run(job.id, scope, file, JSON.stringify(job), job.status);
        }
      });
      result.skipped = skipped;
      result.reasons = reasons;
    } else if(action === 'plan') {
      // Send only cursors and identifiers, never file bytes or encrypted checkpoints.
      const slots = {download: 10, upload: 10, hash: 2};
      const backlog = query('SELECT COUNT(*) AS n FROM jobs WHERE scope=? AND status=\'running\' AND json_extract(data,\'$.phase\') != \'download\'').get(scope).n;
      if(backlog >= Math.max(2, Math.min(10, Number(args.uploads) || 2))) slots.download = 0;
      // A priority change or retry must not assign an upload already in
      // progress to another Telegram document with the same contents.
      const reserved = new Map();
      const uploads = query(`SELECT id, checkpoint IS NOT NULL AS started, json_extract(data,'$.hash') AS hash
        FROM jobs WHERE scope=? AND status='running' AND json_extract(data,'$.phase') IN ('upload','verify')`);
      for(const row of uploads.iterate(scope)) {
        if(row.started || locks.has(row.id)) reserved.set(row.hash, row.id);
      }
      const hashes = new Set();
      result.jobs = [];
      const rows = query('SELECT data FROM jobs WHERE scope=? AND status=\'running\' ORDER BY COALESCE(json_extract(data,\'$.priority\'),0) DESC,rowid').iterate(scope);
      for(const row of rows) {
        const job = JSON.parse(row.data);
        if(job.retryAt > Date.now()) continue;
        const lane = job.phase === 'download' || job.phase === 'hash' ? job.phase : 'upload';
        if(!slots[lane]) continue;
        if(lane === 'upload' && !job.force && (hashes.has(job.hash) || reserved.has(job.hash) && reserved.get(job.hash) !== job.id)) continue;
        if(lane === 'upload') hashes.add(job.hash);
        slots[lane]--;
        result.jobs.push(job);
      }
    } else if(action === 'clearRecent') {
      query('DELETE FROM recent WHERE scope=?').run(scope);
    } else if(action === 'list') {
      result.jobs = query('SELECT data FROM jobs WHERE scope=? ORDER BY COALESCE(json_extract(data,\'$.priority\'),0) DESC,rowid').all(scope).map(row => {
        const job = JSON.parse(row.data);
        const rate = rates.get(job.id);
        job.started = !!rate || locks.has(job.id);
        if(rate?.phase === job.phase && Date.now() - rate.at < 12000) job.speed = rate.speed;
        return job;
      });
      result.recent = query('SELECT data FROM recent WHERE scope=? ORDER BY rowid DESC').all(scope).map(row => JSON.parse(row.data));
      result.count = query('SELECT COUNT(*) AS n FROM records WHERE scope=?').get(scope).n;
      if(!args.jobsOnly) result.records = query('SELECT data FROM records WHERE scope=? ORDER BY rowid DESC').all(scope).map(row => JSON.parse(row.data));
    } else if(action === 'clear') {
      if(!Array.isArray(ids)) fail('Invalid');
      transaction(() => {
        const remove = query('DELETE FROM records WHERE scope=? AND id=?');
        for(const id of ids) remove.run(scope, id);
      });
    } else if(['pause', 'resume', 'cancel', 'priority'].includes(action)) {
      if(!Array.isArray(ids)) fail('Invalid');
      for(const id of ids) {
        const row = query('SELECT data FROM jobs WHERE scope=? AND id=?').get(scope, id);
        if(!row) continue;
        const job = JSON.parse(row.data);
        rates.delete(job.id);
        if(action === 'priority') {
          job.priority = Date.now();
          save(job);
        } else if(action === 'cancel') {
          await rm(filePath(job.id), {force: true});
          query('DELETE FROM jobs WHERE id=?').run(job.id);
        } else {
          job.status = action === 'pause' ? 'paused' : 'running';
          job.retryAt = 0;
          job.error = undefined;
          job.attempt = 0;
          save(job);
        }
      }
    } else if(action === 'step') {
      const row = args.id ? query('SELECT * FROM jobs WHERE scope=? AND id=? AND status=\'running\'').get(scope, args.id) : pending(scope);
      if(row && (!args.id || args.id === row.id)) {
        const job = JSON.parse(row.data);
        const path = filePath(job.id);
        job.retryAt = 0;
        const skip = async() => {
          transaction(() => {
            log(scope, {...job, status: 'skipped', reason: 'content'});
            query('DELETE FROM jobs WHERE id=?').run(job.id);
          });
          result.duplicate = true;
          rates.delete(job.id);
          await rm(path, {force: true}).catch(() => {});
        };
        try {
          if(args.failed) throw new Error('Source');
          if(job.offset && ((await stat(path).catch(() => null))?.size ?? 0) < job.offset) {
            job.offset = 0;
            job.phase = 'download';
            save(job);
          }
          if(job.offset < job.size) {
            sample(job, job.offset);
            if(bytes && args.id === job.id && args.offset === job.offset) {
              if(bytes.length !== Math.min(job.part || chunk, job.size - job.offset)) fail('Invalid');
              const handle = await open(path, job.offset ? 'r+' : 'w', 0o600);
              try {
                const {bytesWritten} = await handle.write(bytes, 0, bytes.length, job.offset);
                if(bytesWritten !== bytes.length) throw new Error('Write');
                await handle.sync();
              } finally {
                await handle.close();
              }
              job.error = undefined;
              job.offset += bytes.length;
              sample(job, job.offset);
              job.attempt = 0;
              if(job.offset === job.size) job.phase = 'hash';
              save(job);
            }
            if(job.offset < job.size) result.read = {...job, limit: job.part || chunk};
          } else if(!job.hash || job.phase === 'hash') {
            const digest = await fingerprint(path, job.size);
            if(job.hash && job.hash !== digest.hash) fail('Changed');
            Object.assign(job, digest);
            query('INSERT OR REPLACE INTO fingerprints VALUES(?,?,?,?)').run(scope, job.file, job.hash, job.gcid);
            if(!job.force && history(scope, job.file, job.hash)) {
              await skip();
            } else {
              job.phase = 'upload';
              save(job);
            }
          } else if(!job.force && job.phase !== 'verify' && history(scope, job.file, job.hash)) {
            await skip();
          } else {
            sample(job, job.uploaded);
            const state = await readState(row.checkpoint);
            const offset = state?.received || 0;
            const data = Buffer.alloc(state?.verifying ? 0 : Math.min(partSize, job.size - offset));
            const handle = await open(path, 'r');
            try {
              if((await handle.read(data, 0, data.length, offset)).bytesRead !== data.length) throw new Error('Cache');
            } finally {
              await handle.close();
            }
            let fileId;
            const next = await upload(api, state, {...job, offset}, data, request, fail, async value => {
              const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
              job.uploaded = value.received;
              sample(job, job.uploaded);
              job.flash = !value.uploadId && (job.size >= 1048576 || !value.token.creds);
              if(value.verifying) job.phase = 'verify';
              query('UPDATE jobs SET checkpoint=?, data=? WHERE id=?').run(encrypted, JSON.stringify(job), job.id);
            }, id => fileId = id);
            job.attempt = 0;
            job.error = undefined;
            if(next) {
              save(job);
              result.next = job;
            } else {
              if(!fileId) throw new Error('Pending');
              rates.delete(job.id);
              transaction(() => {
                log(scope, {...job, status: 'done', fileId});
                query('DELETE FROM records WHERE scope=? AND hash=?').run(scope, job.hash);
                query('INSERT INTO records VALUES(?,?,?,?,?)').run(job.id, scope, job.file, job.hash,
                  JSON.stringify({...job, status: 'done', fileId, date: Date.now()}));
                query('DELETE FROM jobs WHERE id=?').run(job.id);
              });
              await rm(path, {force: true}).catch(() => {});
            }
          }
        } catch(error) {
          if(error.reason === 'Expired') throw error;
          const checkpoint = error.stale && query('SELECT checkpoint FROM jobs WHERE id=?').get(job.id)?.checkpoint;
          if(checkpoint && job.phase !== 'verify') {
            const state = await readState(checkpoint);
            const info = await api('file/get_info_by_task_id', {taskId: state.token.taskId}).catch(() => null);
            if(info?.fileId || info?.fileInfo?.fileId) {
              state.verifying = true;
              query('UPDATE jobs SET checkpoint=? WHERE id=?').run(await safeStorage.encryptStringAsync(JSON.stringify(state)), job.id);
            } else if(job.uploaded < job.size) {
              query('UPDATE jobs SET checkpoint=NULL WHERE id=?').run(job.id);
              job.uploaded = 0;
            }
          }
          rates.delete(job.id);
          job.error = error.code === 'ENOSPC' ? '磁盘空间不足' : error.reason === 'Rejected' ? '光鸭拒绝请求 ' + (error.providerCode || '') :
            error.reason === 'Pending' ? '等待云盘确认' : error.stale ? '上传授权过期' :
              job.phase === 'download' ? '下载中断或文件不可用' : job.phase === 'hash' ? '文件校验失败' : '上传中断';
          job.attempt = (job.attempt || 0) + 1;
          if(job.attempt >= 5 || error.code === 'ENOSPC') job.status = 'failed';
          else {
            result.delay = 1000 * 2 ** job.attempt;
            job.retryAt = Date.now() + result.delay;
          }
          save(job);
        }
      }
    } else fail('Invalid');
    result.active = active(scope);
    activity(result.active);
    return result;
  }
  return {run, close: () => db.close()};
}

module.exports = {createTransfers};
