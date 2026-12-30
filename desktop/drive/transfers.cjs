const {transferFolders} = require('./transferFolders.cjs');
const {DatabaseSync} = require('node:sqlite');
const {fingerprint} = require('./transferFingerprint.cjs');
const {randomUUID} = require('node:crypto');
const {mkdirSync} = require('node:fs');
const {open, stat} = require('node:fs/promises');
const {join} = require('node:path');
const {upload, partSize, abortMultipart, createPartPool} = require('./upload.cjs');
const {createPartDeadlines} = require('./partDeadlines.cjs');

const chunk = 512 * 1024;
// Before automatic grouping, the destination itself was the root.
const recordRoot = `COALESCE(json_extract(data,'$.rootId'),json_extract(data,'$.parentId'),'')`;

// Only immutable, synced parts can go ahead. Keep the last part for the
// regular hash / duplicate check, since uploading it also commits the object.
function canStream(job) {
  return job.stream && !job.deferred && !(job.prefixRetry?.at > Date.now()) && job.phase === 'download' &&
    job.uploaded + partSize <= job.offset && job.uploaded + partSize < job.size;
}

async function readPart(path, offset, length) {
  const data = Buffer.alloc(length);
  const handle = await open(path, 'r');
  try {
    if((await handle.read(data, 0, length, offset)).bytesRead !== length) throw new Error('Cache');
    return data;
  } finally {
    await handle.close();
  }
}

// A prefix PUT and a tail append can overlap. Controls and finalization take both locks.
// Paths, OSS capabilities and the raw upload state never cross IPC.
function createTransfers(directory, safeStorage, activity = () => {}, cacheDirectory = directory) {
  mkdirSync(directory, {recursive: true});
  const db = new DatabaseSync(join(directory, 'transfers.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, scope TEXT, file TEXT, data TEXT, status TEXT, checkpoint BLOB,
      UNIQUE(scope, file)
    );
    DROP TABLE IF EXISTS recent;
    CREATE TABLE IF NOT EXISTS saved_files (
      scope TEXT, root TEXT, hash TEXT, file TEXT, fileId TEXT, parents TEXT,
      PRIMARY KEY(scope, root, hash)
    );
    CREATE INDEX IF NOT EXISTS saved_source ON saved_files(scope, root, file);
    CREATE TABLE IF NOT EXISTS fingerprints (
      scope TEXT, file TEXT, hash TEXT, gcid TEXT, PRIMARY KEY(scope, file)
    );
  `);
  // Keep only remote identifiers needed to check live folder membership.
  if(db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=\'records\'').get()) {
    db.exec(`
      BEGIN IMMEDIATE;
      INSERT OR REPLACE INTO saved_files
        SELECT scope, ${recordRoot}, hash, file, json_extract(data,'$.fileId'),
          COALESCE(json_extract(data,'$.parents'),json_array(json_extract(data,'$.parentId')))
        FROM records ORDER BY rowid;
      DROP TABLE records;
      COMMIT;
    `);
  }
  const statements = new Map();
  function query(sql) {
    if(!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  async function readState(buffer) {
    if(buffer) return JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(buffer))).result);
  }
  const cache = require('./transferCache.cjs').transferCache(db, cacheDirectory, directory);
  const filePath = cache.path;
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

  function discard(id) {
    transaction(() => {
      cache.schedule(id);
      query('DELETE FROM jobs WHERE id=?').run(id);
    });
    cache.flush(id);
  }

  const locks = new Map();
  const windows = new Map();
  const runPart = createPartPool(8);
  const watchPart = createPartDeadlines();
  const rates = new Map();
  function sample(job, position, key = job.id) {
    const now = Date.now();
    let rate = rates.get(key);
    if(!rate || rate.phase !== job.phase) {
      rate = {phase: job.phase, position, at: now, speed: 0};
      rates.set(key, rate);
    } else if(now - rate.at >= 400) {
      rate.speed = Math.max(0, Math.round((position - rate.position) * 1000 / (now - rate.at)));
      rate.position = position;
      rate.at = now;
    }
  }
  async function run(key, owner, args, ...rest) {
    const files = args.id ? [args.id] : Array.isArray(args.ids) ? args.ids : [];
    const scope = JSON.stringify([key, owner]);
    // A control waiting on the PUT lock stops refills before waiting for the drain.
    for(const [id, window] of windows) {
      if(window.scope !== scope) continue;
      if(args.action === 'plan') {
        if(args.partConcurrency === 1) window.stop = true;
        window.until = Date.now() + 15000;
      } else if(args.action === 'priority' || (files.includes(id) && ['pause', 'cancel'].includes(args.action))) {
        window.stop = true;
      }
    }
    const ids = files.flatMap(id => args.action === 'prefix' ? ['put:' + id] :
      args.action === 'step' && args.downloading ? [id] : [id, 'put:' + id]);
    const wait = ids.map(id => locks.get(id)).filter(Boolean);
    const rolling = args.id && args.partConcurrency > 1 && (args.action === 'prefix' || args.action === 'step' && !args.downloading);
    const window = rolling && {scope, until: Date.now() + 15000};
    if(rolling) windows.set(args.id, window);
    const promise = Promise.all(wait).then(() => execute(key, owner, args, window, ...rest));
    const settled = promise.catch(() => {});
    for(const id of ids) locks.set(id, settled);
    try {
      return await promise;
    } finally {
      if(rolling && windows.get(args.id) === window) windows.delete(args.id);
      for(const id of ids) if(locks.get(id) === settled) locks.delete(id);
    }
  }

  async function execute(key, owner, args, window, bytes, api, request, fail) {
    const scope = JSON.stringify([key, owner]);
    const {action, ids, parentId = '', force = false} = args;
    if(args.owner && args.owner !== owner) fail('AccountChanged');
    const result = {owner};
    function uploadWindow(job, path, prefix) {
      if(!job.fast || !window) return;
      let synced = job.offset;
      const active = () => !window.stop && Date.now() <= window.until && windows.get(job.id) === window;
      return {
        active,
        onAhead: count => window.aheadParts = count,
        watch: budget => watchPart(scope, budget),
        width: Math.min(4, Math.floor(args.partConcurrency)),
        run: runPart,
        read: position => readPart(path, position, Math.min(partSize, job.size - position)),
        ready(position) {
          if(position >= job.size || !active()) return false;
          if(!prefix) return true;
          // Only synced, immutable bytes. Reserve the last part for hash/dedup.
          if(position + partSize >= job.size) return false;
          if(position + partSize > synced) {
            const row = query('SELECT json_extract(data,\'$.offset\') AS synced FROM jobs WHERE id=? AND status=\'running\'').get(job.id);
            synced = row?.synced || 0;
          }
          return position + partSize <= synced;
        }
      };
    }
    const folders = transferFolders(api, fail);
    async function saved(job) {
      if(job.force) return false;
      const rootId = job.rootId ?? job.parentId;
      const matches = query(`SELECT fileId, parents FROM saved_files WHERE scope=? AND root=? AND (file=? OR hash=?)`)
      .all(scope, rootId, job.file, job.hash || '');
      for(const {fileId, parents} of matches) {
        if(fileId !== job.checkedFile && await folders.contains(rootId, {fileId, parents: JSON.parse(parents).filter(Boolean)})) return true;
      }
      job.checkedFile = matches[0]?.fileId;
      return false;
    }
    if(action === 'identity') return result;
    if(action === 'root') return {...result, path: await folders.root(args.path)};
    if(action === 'add' || action === 'check') {
      if(!Array.isArray(args.files) || args.files.length > 5000 || typeof parentId !== 'string') fail('Invalid');
      const root = args.organize ? await folders.root(args.path) : [];
      const rootId = root.at(-1)?.id || parentId;
      const seen = new Set();
      const fast = args.fast === true;
      const part = fast && [262144, chunk, 1048576].includes(args.part) ? args.part : chunk;
      const reasons = [];
      const destination = args.organize ? ['我的云盘', ...root.map(item => item.name)].join(' / ') :
        typeof args.destination === 'string' ? args.destination.slice(0, 1024) : '';
      const pendingJobs = [];
      for(const {peerId, mid, name, size, source, folders: names = []} of args.files) {
        if(!Number.isSafeInteger(peerId) || !Number.isSafeInteger(mid) || !Number.isSafeInteger(size) ||
          size <= 0 || size > partSize * 10000 || typeof name !== 'string' || !name || name.length > 1024 ||
          !Array.isArray(names) || names.length > 2 ||
          typeof source !== 'string' || !/^(document|photo):-?\d+(:[\w-]+)?$/.test(source)) fail('Invalid');
        const file = source + '/' + size;
        const queueKey = rootId ? JSON.stringify([rootId, file]) : file;
        const known = query('SELECT hash FROM fingerprints WHERE scope=? AND file=?').get(scope, file);
        // Older queued jobs stored the unqualified source in the unique column.
        const queued = query(`SELECT 1 FROM jobs WHERE scope=? AND file IN (?,?) AND ${recordRoot}=?`).get(scope, queueKey, file, rootId);
        const reason = seen.has(file) ? 'batch' : queued ?
          'queued' : await saved({force, file, rootId, hash: known?.hash}) ? 'saved' : '';
        const stream = args.stream === true && size > partSize;
        const job = {id: randomUUID(), file, source, peerId, mid, name, size, rootId, parentId: rootId, destination, force, fast, part, stream, keepCache: args.keepCache === true,
          parents: args.organize ? root.map(item => item.id) : [rootId].filter(Boolean),
          status: 'running', offset: 0, uploaded: 0, phase: 'download'};
        if(!reason) {
          seen.add(file);
          if(action === 'add' && args.organize) {
            for(const folder of names) {
              job.parentId = await folders.child(job.parentId, folder);
              job.parents.push(job.parentId);
              job.destination += ' / ' + folder;
            }
          }
        }
        pendingJobs.push({job, reason, queueKey});
      }
      // No network awaits in SQLite transactions. A concurrent click can
      // have queued the same source while we were resolving its folders.
      transaction(() => {
        for(let {job, reason, queueKey} of pendingJobs) {
          if(action === 'add') {
            if(!reason && !query('INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?,NULL)').run(job.id, scope, queueKey, JSON.stringify(job), job.status).changes) reason = 'queued';
          }
          reasons.push(reason);
        }
      });
      result.skipped = reasons.filter(Boolean).length;
      result.reasons = reasons;
    } else if(action === 'plan') {
      // Send only cursors and identifiers, never file bytes or encrypted checkpoints.
      const slots = {download: 10, upload: 10, hash: 2};
      const backlog = query('SELECT COUNT(*) AS n FROM jobs WHERE scope=? AND status=\'running\' AND json_extract(data,\'$.phase\') != \'download\'').get(scope).n;
      if(backlog >= Math.max(2, Math.min(10, Number(args.uploads) || 2))) slots.download = 0;
      // A priority change or retry must not assign an upload already in
      // progress to another Telegram document with the same contents.
      const reserved = new Map();
      // Multiple sources can already have prefix checkpoints when their hashes
      // turn out to match. Only the one selected to finish owns the hash.
      const uploads = query(`SELECT id, checkpoint IS NOT NULL AS started, json_array(${recordRoot},json_extract(data,'$.hash')) AS hash
        FROM jobs WHERE scope=? AND status='running' AND json_extract(data,'$.phase') IN ('upload','verify')
        AND (NOT COALESCE(json_extract(data,'$.stream'),0) OR json_extract(data,'$.finalizing'))`);
      for(const row of uploads.iterate(scope)) {
        if(row.started || locks.has(row.id)) reserved.set(row.hash, row.id);
      }
      const hashes = new Set();
      result.jobs = [];
      const rows = query('SELECT data FROM jobs WHERE scope=? AND status=\'running\' ORDER BY COALESCE(json_extract(data,\'$.priority\'),0) DESC,rowid').iterate(scope);
      for(const row of rows) {
        const job = JSON.parse(row.data);
        if(job.retryAt > Date.now()) continue;
        if(canStream(job) && slots.upload && !locks.has('put:' + job.id)) {
          slots.upload--;
          result.jobs.push({...job, phase: 'upload', prefix: true});
        }
        if(job.phase === 'hash' && locks.has('put:' + job.id)) continue;
        // Progress beyond a hole is a scheduling hint, never a durable cursor.
        const ahead = job.phase === 'download' && windows.get(job.id)?.aheadParts;
        if(ahead) job.aheadParts = ahead;
        const lane = job.phase === 'download' || job.phase === 'hash' ? job.phase : 'upload';
        if(!slots[lane]) continue;
        if(lane === 'upload') {
          const hash = JSON.stringify([job.rootId ?? job.parentId, job.hash]);
          if(!job.force && (hashes.has(hash) || reserved.has(hash) && reserved.get(hash) !== job.id)) continue;
          hashes.add(hash);
        }
        slots[lane]--;
        result.jobs.push(job);
      }
    } else if(action === 'list') {
      result.jobs = query('SELECT data FROM jobs WHERE scope=? ORDER BY COALESCE(json_extract(data,\'$.priority\'),0) DESC,rowid').all(scope).map(row => {
        const job = JSON.parse(row.data);
        const rate = rates.get(job.id);
        const sending = rates.get('put:' + job.id);
        if(job.phase === 'download' && sending && Date.now() - sending.at < 12000) job.uploadSpeed = sending.speed;
        job.started = !!rate || locks.has(job.id);
        if(rate?.phase === job.phase && Date.now() - rate.at < 12000) job.speed = rate.speed;
        return job;
      });
    } else if(action === 'prefix') {
      const row = query('SELECT * FROM jobs WHERE scope=? AND id=? AND status=\'running\'').get(scope, args.id);
      if(row) {
        const job = JSON.parse(row.data);
        if(canStream(job) && job.uploaded === args.uploaded) {
          const offset = job.uploaded;
          const key = 'put:' + job.id;
          try {
            const state = await readState(row.checkpoint);
            const data = await readPart(filePath(job.id), offset, partSize);
            sample(job, offset, key);
            await upload(api, state, {...job, offset}, data, request, fail, async value => {
              const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
              // The download cursor may have advanced while OSS was responding.
              if(value.received) {
                query('UPDATE jobs SET checkpoint=?, data=json_set(json_remove(data,\'$.prefixRetry\'),\'$.uploaded\',?) WHERE id=?')
                .run(encrypted, value.received, job.id);
              } else {
                query('UPDATE jobs SET checkpoint=? WHERE id=?').run(encrypted, job.id);
              }
              sample(job, value.received, key);
            }, undefined, true, uploadWindow(job, filePath(job.id), true));
          } catch(error) {
            if(error.reason === 'Expired' || error.reason === 'AccountChanged') throw error;
            // Back off only the prefix. A download append may have advanced while
            // the PUT was pending, and a successful PUT resets this retry budget.
            const current = query('SELECT data, checkpoint IS NOT NULL AS started FROM jobs WHERE id=?').get(job.id);
            const fresh = JSON.parse(current.data);
            const attempt = (fresh.prefixRetry?.attempt || 0) + 1;
            if(window && current.started && !error.stale && (!error.reason || error.reason === 'Failed') && attempt < 5) {
              fresh.prefixRetry = {attempt, at: Date.now() + 1000 * 2 ** attempt};
            } else {
              fresh.deferred = true;
            }
            save(fresh);
            rates.delete(key);
          }
        }
      }
    } else if(['pause', 'resume', 'cancel', 'priority'].includes(action)) {
      if(!Array.isArray(ids)) fail('Invalid');
      for(const id of ids) {
        const row = query('SELECT data, checkpoint FROM jobs WHERE scope=? AND id=?').get(scope, id);
        if(!row) continue;
        const job = JSON.parse(row.data);
        rates.delete(job.id);
        rates.delete('put:' + job.id);
        if(action === 'priority') {
          job.priority = Date.now();
          save(job);
        } else if(action === 'cancel') {
          if(job.stream) await readState(row.checkpoint).then(state => abortMultipart(request, state)).catch(() => {});
          discard(job.id);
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
        if(args.downloading && job.phase !== 'download') return {...result, active: active(scope)};
        const path = filePath(job.id);
        const saveDownload = () => {
          if(job.stream) {
            const current = JSON.parse(query('SELECT data FROM jobs WHERE id=?').get(job.id).data);
            job.uploaded = current.uploaded;
            job.deferred = current.deferred;
            job.prefixRetry = current.prefixRetry;
          }
          save(job);
        };
        job.retryAt = 0;
        const skip = async() => {
          if(job.stream) await readState(row.checkpoint).then(state => abortMultipart(request, state)).catch(() => {});
          discard(job.id);
          result.duplicate = true;
          rates.delete(job.id);
        };
        try {
          if(args.failed) throw new Error('Source');
          if(job.offset && ((await stat(path).catch(() => null))?.size ?? 0) < job.offset) {
            job.offset = 0;
            job.phase = 'download';
            saveDownload();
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
              saveDownload();
            }
            if(job.offset < job.size) result.read = {...job, limit: job.part || chunk};
          } else if(!job.hash || job.phase === 'hash') {
            rates.delete('put:' + job.id);
            const digest = await fingerprint(path, job.size);
            if(job.hash && job.hash !== digest.hash) fail('Changed');
            Object.assign(job, digest);
            query('INSERT OR REPLACE INTO fingerprints VALUES(?,?,?,?)').run(scope, job.file, job.hash, job.gcid);
            if(await saved(job)) {
              await skip();
            } else {
              job.phase = 'upload';
              save(job);
            }
          } else if(job.phase !== 'verify' && await saved(job)) {
            await skip();
          } else {
            if(job.stream && !job.finalizing) {
              job.finalizing = true;
              save(job);
            }
            sample(job, job.uploaded);
            const state = await readState(row.checkpoint);
            const offset = state?.received || 0;
            const data = await readPart(path, offset, state?.verifying ? 0 : Math.min(partSize, job.size - offset));
            let fileId;
            const next = await upload(api, state, {...job, offset}, data, request, fail, async value => {
              const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
              job.uploaded = value.received;
              sample(job, job.uploaded);
              if(value.verifying) job.phase = 'verify';
              query('UPDATE jobs SET checkpoint=?, data=? WHERE id=?').run(encrypted, JSON.stringify(job), job.id);
            }, id => fileId = id, job.stream, uploadWindow(job, path, false));
            job.attempt = 0;
            job.error = undefined;
            if(next) {
              save(job);
              result.next = job;
            } else {
              if(!fileId) throw new Error('Pending');
              rates.delete(job.id);
              const keep = job.keepCache && job.name;
              transaction(() => {
                cache.schedule(job.id, keep);
                result.completed = job.name;
                result.finished = {id: job.id, peerId: job.peerId, mid: job.mid, name: job.name, size: job.size, fast: job.fast};
                query('INSERT OR REPLACE INTO saved_files VALUES(?,?,?,?,?,?)').run(scope, job.rootId ?? job.parentId,
                  job.hash, job.file, fileId, JSON.stringify(job.parents || [job.parentId]));
                query('DELETE FROM jobs WHERE id=?').run(job.id);
              });
              cache.flush(job.id, keep);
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
          if(job.phase === 'download') saveDownload();
          else save(job);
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
