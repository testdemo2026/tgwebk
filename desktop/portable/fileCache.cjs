// Runs only on the media worker. SQLite stores references and byte ranges.
// Every physical file is immutable: new paths are published before old paths retire.
const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const labels = {group: 'Groups', channel: 'Channels', user: 'Private', bot: 'Bots', saved: 'SavedMessages'};
const mimeTypes = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/ogg': 'ogg',
  'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/wav': 'wav',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-tgsticker': 'tgs',
  'application/x-7z-compressed': '7z', 'application/x-rar-compressed': 'rar',
  'application/x-tgwallpattern': 'tgv', 'application/gzip': 'gz', 'text/plain': 'txt'
};
function extension(bytes, mime) {
  const start = bytes.toString('latin1', 0, 16);
  if(start.startsWith('\xff\xd8\xff')) return 'jpg';
  if(start.startsWith('\x89PNG')) return 'png';
  if(start.startsWith('GIF8')) return 'gif';
  if(start.startsWith('OggS')) return 'ogg';
  if(start.startsWith('ID3')) return 'mp3';
  if(start.startsWith('fLaC')) return 'flac';
  if(start.startsWith('\x1aE\xdf\xa3')) return mime === 'video/x-matroska' ? 'mkv' : 'webm';
  if(start.slice(8, 12) === 'WEBP') return 'webp';
  if(start.slice(4, 8) === 'ftyp') {
    if(start.slice(8, 12) === 'avif') return 'avif';
    return mime.startsWith('audio/') || start.includes('M4A') ? 'm4a' : 'mp4';
  }
  return mimeTypes[mime.split(';')[0]] || 'bin';
}

function describe(name, url) {
  const key = new URL(url);
  const file = key.pathname.slice(1);
  const chunk = /^(\d+)-(-?\d+)$/.exec(file);
  const stream = !!chunk && /^cached(?:Hls)?StreamChunks/.test(name);
  const owner = key.searchParams.get('owner');
  const user = /^\d+$/.test(owner) ? owner : stream ? 'slot' + chunk[1] : 'shared';
  const account = (name.endsWith('_test') ? 'test_' : '') + user;
  const asset = stream ? 'document_' + chunk[2] : /^(?:photo|document|peerPhoto)_-?\d+/.exec(file)?.[0];
  const base = account + '/' + (asset || digest(file));
  const total = Number(key.searchParams.get('total'));
  const start = Number(key.searchParams.get('offset'));
  const limit = Number(key.searchParams.get('limit'));
  const valid = stream && [total, start, limit].every(Number.isSafeInteger) && total > 0 && start >= 0 &&
    start < total && limit > 0 && limit <= 1024 * 1024;
  return {base, account, asset, stream, valid, total, start, limit, file};
}

function covered(rows, start, end) {
  let position = start;
  for(const row of rows) {
    if(row.pos > position) break;
    position = Math.max(position, row.pos + row.len);
    if(position >= end) return true;
  }
  return false;
}

module.exports = function fileCache(root, categories) {
  const base = path.join(root, 'Cache', 'Telegram');
  function checked(parent, relative, create = false) {
    let dir = parent;
    const parts = relative.split('/');
    for(const [i, part] of parts.entries()) {
      if(!part || /[\\:\0]/.test(part) || /[ .]$/.test(part)) throw Error('Unsafe path');
      dir = path.join(dir, part);
      if(create && i < parts.length - 1 && !fs.existsSync(dir)) fs.mkdirSync(dir);
      if(fs.lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('Unexpected link');
    }
    return dir;
  }
  const file = (rel, create) => checked(root, 'Cache/Telegram/' + rel, create);
  const index = checked(root, 'Data/CacheIndex/telegram.sqlite', true);
  for(const suffix of ['-wal', '-shm', '-journal']) checked(root, 'Data/CacheIndex/telegram.sqlite' + suffix);
  const db = new DatabaseSync(index);
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000;' +
    'CREATE TABLE IF NOT EXISTS entries(name TEXT,url TEXT,headers TEXT,category TEXT,obj TEXT,pos INTEGER,len INTEGER,hash TEXT,part TEXT,PRIMARY KEY(name,url));' +
    'CREATE INDEX IF NOT EXISTS spans ON entries(obj,pos);' +
    'CREATE TABLE IF NOT EXISTS objects(obj TEXT PRIMARY KEY,asset TEXT,account TEXT,category TEXT,total INTEGER,mime TEXT,leaf TEXT);' +
    'CREATE INDEX IF NOT EXISTS assets ON objects(asset);' +
    'CREATE TABLE IF NOT EXISTS origins(asset TEXT,peer TEXT,folder TEXT,mid TEXT,forwarded TEXT,topic TEXT,PRIMARY KEY(asset,peer));' +
    'CREATE TABLE IF NOT EXISTS paths(obj TEXT,rel TEXT PRIMARY KEY,role TEXT);' +
    'CREATE INDEX IF NOT EXISTS links ON paths(obj);' +
    'CREATE TABLE IF NOT EXISTS garbage(rel TEXT PRIMARY KEY)');
  const query = sql => db.prepare(sql);
  if(!query('PRAGMA table_info(origins)').all().some(column => column.name === 'title')) {
    db.exec('ALTER TABLE origins ADD COLUMN title TEXT DEFAULT \'\'');
  }
  const rowsFor = obj => query('SELECT * FROM entries WHERE obj=? ORDER BY pos').all(obj);
  db.exec('CREATE INDEX IF NOT EXISTS partial_files ON entries(part)');
  const pathsFor = obj => query('SELECT * FROM paths WHERE obj=? ORDER BY rowid').all(obj);
  const pending = new Map();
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
  function retire(rel) {
    if(rel) query('INSERT OR IGNORE INTO garbage VALUES(?)').run(rel);
  }
  function collect() {
    for(const {rel} of query('SELECT rel FROM garbage').all()) {
      if(query('SELECT 1 FROM entries WHERE part=?').get(rel)) {
        query('DELETE FROM garbage WHERE rel=?').run(rel);
        continue;
      }
      const target = file(rel);
      try {
        fs.unlinkSync(target);
      } catch(error) {
        if(error.code !== 'ENOENT') continue;
      }
      query('DELETE FROM garbage WHERE rel=?').run(rel);
      let parent = path.dirname(target);
      while(parent !== base) {
        try { fs.rmdirSync(parent); } catch{ break; }
        parent = path.dirname(parent);
      }
    }
  }
  function temp(kind, suffix) {
    const rel = '_Internal/' + kind + '/' + randomUUID() + '.' + suffix;
    retire(rel); // recover an interrupted write on the next start
    return rel;
  }
  function write(kind, suffix, bytes) {
    const rel = temp(kind, suffix);
    fs.writeFileSync(file(rel, true), bytes, {flag: 'wx', flush: true});
    return rel;
  }
  function read(rel, offset, length) {
    const fd = fs.openSync(file(rel), 'r');
    try {
      const buffer = Buffer.alloc(length);
      let n = 0;
      while(n < length) {
        const got = fs.readSync(fd, buffer, n, length - n, offset + n);
        if(!got) throw Error('Short cache file');
        n += got;
      }
      return buffer;
    } finally { fs.closeSync(fd); }
  }
  function verified(row, complete) {
    const data = read(row.part || complete, row.part ? 0 : row.pos, row.len);
    if(digest(data) !== row.hash) throw Error('Invalid cached bytes');
    return data;
  }
  const stat = rel => fs.statSync(file(rel), {bigint: true, throwIfNoEntry: false});
  function same(a, b) {
    return a && b && a.ino === b.ino && a.dev === b.dev;
  }
  function current(obj) {
    return pathsFor(obj).find(p => stat(p.rel)?.isFile())?.rel;
  }
  function publish(object, source) {
    const {obj, account, category, asset, leaf} = object;
    const origins = query('SELECT folder FROM origins WHERE asset=? ORDER BY rowid').all(asset);
    const folders = origins.length ? origins.map(o => o.folder) :
      [['Stickers', 'Emoji', 'Wallpapers'].includes(category) ? 'Shared' : 'Unknown'];
    const prefix = 'Account_' + account + '/';
    const old = pathsFor(obj);
    const paths = [];
    const original = stat(source);
    if(!original || original.size !== BigInt(object.total)) throw Error('Wrong file length');
    function expose(folder, role, copy = false) {
      const rel = prefix + folder + '/' + category + '/' + role + '/' + leaf;
      const target = file(rel, true);
      if(!same(original, stat(rel))) {
        if(fs.existsSync(target)) {
          if(role === 'HardLinks' && old.some(p => p.rel === rel) && stat(rel).size === original.size) {
            // Copying a portable directory may expand hard links into files.
            for(const row of rowsFor(obj)) verified(row, rel);
            expose(folder, 'Copies', true);
            return;
          }
          if(old.some(p => p.rel === rel && p.role === 'Copies')) {
            paths.push({rel, role: 'Copies'});
            return;
          }
          throw Error('Occupied cache path');
        }
        retire(rel);
        if(copy) fs.copyFileSync(file(source), target, fs.constants.COPYFILE_EXCL);
        else {
          fs.linkSync(file(source), target);
          if(!same(original, stat(rel))) throw Error('Link verification failed');
        }
      }
      paths.push({rel, role});
    }
    let shared = false;
    for(const folder of folders.slice(1)) {
      try {
        expose(folder, 'HardLinks');
        shared ||= paths.at(-1).role === 'HardLinks';
      } catch(error) {
        if(!['EXDEV', 'EPERM', 'ENOTSUP', 'EINVAL', 'ENOSYS', 'EACCES', 'EMLINK', 'UNKNOWN'].includes(error.code)) throw error;
        expose(folder, 'Copies', true);
      }
    }
    try {
      expose(folders[0], shared ? 'SharedPrimary' : 'Local');
    } catch(error) {
      if(!['EXDEV', 'EPERM', 'ENOTSUP', 'EINVAL', 'ENOSYS', 'EACCES', 'EMLINK', 'UNKNOWN'].includes(error.code)) throw error;
      expose(folders[0], 'Local', true);
    }
    paths.unshift(paths.pop());
    transaction(() => {
      for(const p of old) retire(p.rel);
      for(const row of query('SELECT part FROM entries WHERE obj=? AND part IS NOT NULL').all(obj)) retire(row.part);
      query('UPDATE entries SET part=NULL WHERE obj=?').run(obj);
      query('UPDATE objects SET leaf=? WHERE obj=?').run(leaf, obj);
      query('DELETE FROM paths WHERE obj=?').run(obj);
      for(const {rel, role} of paths) {
        query('INSERT INTO paths VALUES(?,?,?)').run(obj, rel, role);
        query('DELETE FROM garbage WHERE rel=?').run(rel);
      }
    });
    collect();
  }
  function finish(object) {
    const {obj, total, mime} = object;
    if(query('SELECT sum(len) AS bytes FROM entries WHERE obj=?').get(obj).bytes < total) return;
    const rows = rowsFor(obj);
    if(!covered(rows, 0, total)) return;
    let source = rows[0].part;
    if(rows.length > 1) {
      source = temp('Merge', 'part');
      const fd = fs.openSync(file(source, true), 'wx');
      try {
        let end = 0;
        for(const row of rows) {
          const data = verified(row);
          const skip = Math.min(data.length, end - row.pos);
          if(skip && !read(source, row.pos, skip).equals(data.subarray(0, skip))) throw Error('Conflicting ranges');
          let n = skip;
          while(n < data.length) n += fs.writeSync(fd, data, n, data.length - n, row.pos + n);
          end = Math.max(end, row.pos + n);
        }
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    } else verified(rows[0]);
    const ext = extension(read(source, 0, Math.min(total, 32)), mime);
    const leaf = obj.slice(0, 20) + '.' + ext;
    publish({...object, leaf}, source);
  }

  function remove(rows) {
    const touched = new Set();
    transaction(() => {
      for(const row of rows) {
        touched.add(row.obj);
        retire(row.part);
        query('DELETE FROM entries WHERE name=? AND url=?').run(row.name, row.url);
      }
      for(const obj of touched) {
        const object = query('SELECT * FROM objects WHERE obj=?').get(obj);
        const remaining = rowsFor(obj);
        if(remaining.length && (!object.leaf || covered(remaining, 0, object.total))) continue;
        if(remaining.length) {
          const source = current(obj);
          for(const row of remaining) {
            const part = write('Parts', 'part', verified(row, source));
            query('UPDATE entries SET part=? WHERE name=? AND url=?').run(part, row.name, row.url);
            query('DELETE FROM garbage WHERE rel=?').run(part);
          }
          query('UPDATE objects SET leaf=NULL WHERE obj=?').run(obj);
        } else {
          query('DELETE FROM objects WHERE obj=?').run(obj);
          query('DELETE FROM origins WHERE asset=? AND NOT EXISTS(SELECT 1 FROM objects WHERE asset=?)').run(object.asset, object.asset);
        }
        for(const p of pathsFor(obj)) retire(p.rel);
        query('DELETE FROM paths WHERE obj=?').run(obj);
      }
    });
    collect();
    return rows.length;
  }

  function remember(asset, origin) {
    const {peer, folder, mid, forwarded, topic, title} = origin;
    const old = query('SELECT folder,title FROM origins WHERE asset=? AND peer=?').get(asset, peer);
    if(old?.folder === folder && old.title === title) return;
    query('INSERT INTO origins VALUES(?,?,?,?,?,?,?) ON CONFLICT(asset,peer) DO UPDATE SET folder=excluded.folder,title=excluded.title').run(asset, peer, folder, mid, forwarded, topic, title);
    if(old?.folder === folder) return;
    for(const obj of query('SELECT * FROM objects WHERE asset=? AND leaf IS NOT NULL').all(asset)) {
      const source = current(obj.obj);
      if(source) publish(obj, source);
    }
  }
  function origin(name, data) {
    const {owner, peerId, kind, assets, title, mid} = data;
    if(!Object.hasOwn(labels, kind) || !/^\d+$/.test(owner) || !/^-?\d+$/.test(peerId) || !Array.isArray(assets)) return false;
    const peer = String(peerId);
    const display = String(title || '').replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e]/g, '_').trim().slice(0, 32);
    const folder = labels[kind] + (kind === 'saved' ? '' : '/Peer_' + peer);
    for(const id of assets.slice(0, 64)) {
      if(!/^(photo|document|peerPhoto)_-?\d+$/.test(id)) continue;
      const asset = (name.endsWith('_test') ? 'test_' : '') + owner + '/' + id;
      const value = {peer, folder, title: display, mid: String(mid || ''), forwarded: String(data.forwarded || ''), topic: String(data.topic || '')};
      if(!pending.has(asset)) pending.set(asset, new Map());
      pending.get(asset).set(peer, value);
      if(pending.size > 12000) pending.delete(pending.keys().next().value);
      if(query('SELECT 1 FROM objects WHERE asset=?').get(asset)) remember(asset, value);
    }
    return true;
  }

  function put(name, url, headers, category, body, desc) {
    const {base, account, file: key, stream, valid, start, limit} = desc;
    const encrypted = headers['x-tweb-encrypted'] === '1';
    const internal = encrypted || (stream && !valid) || /^cachedHlsQualityFiles/.test(name);
    const pos = valid && !encrypted ? start : 0;
    const total = valid && !encrypted ? desc.total : body.length;
    if(valid && !encrypted && (!body.length || body.length > limit || pos + body.length > total)) throw Error('Invalid range');
    const hash = digest(body);
    let asset = encrypted ? digest(base) : base;
    const identity = internal ? name + url + hash : category === 'Wallpapers' ? hash :
      valid || /^document_-?\d+$/.test(key) ? 'raw' : key + hash;
    const obj = digest(JSON.stringify([category === 'Wallpapers' && !encrypted ? account : asset, category, total, identity]));
    const old = query('SELECT * FROM entries WHERE name=? AND url=?').get(name, url);
    if(old && old.obj !== obj) remove([old]);
    let object = query('SELECT * FROM objects WHERE obj=?').get(obj);
    if(object && category === 'Wallpapers') asset = object.asset;
    if(object?.leaf && !current(obj)) {
      remove(rowsFor(obj));
      object = undefined;
    }
    if(object && !internal) {
      const source = object.leaf && current(obj);
      const overlaps = query('SELECT * FROM entries WHERE obj=? AND pos<? AND pos+len>?').all(obj, pos + body.length, pos);
      for(const row of overlaps) {
        const left = Math.max(pos, row.pos), right = Math.min(pos + body.length, row.pos + row.len);
        if(!verified(row, source).subarray(left - row.pos, right - row.pos).equals(body.subarray(left - pos, right - pos))) {
          throw Error('Different content at the same offset');
        }
      }
    }
    const kind = encrypted ? 'Encrypted' : name.startsWith('cachedHlsQualityFiles') ? 'Playlists' : 'Parts';
    const identical = object && query('SELECT part FROM entries WHERE obj=? AND pos=? AND hash=?').get(obj, pos, hash);
    const part = object?.leaf ? null : identical?.part || write(kind, encrypted ? 'bin' : kind === 'Playlists' ? 'm3u8' : 'part', body);
    const mime = valid ? new URL(url).searchParams.get('format') || headers['content-type'] || '' : headers['content-type'] || '';
    transaction(() => {
      query('INSERT OR IGNORE INTO objects VALUES(?,?,?,?,?,?,NULL)').run(obj, asset, encrypted ? '' : account, category, total, mime);
      query('INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?,?,?,?,?)').run(name, url, JSON.stringify(headers), category, obj, pos, body.length, hash, part);
      if(old?.obj === obj) retire(old.part);
      if(part) query('DELETE FROM garbage WHERE rel=?').run(part);
    });
    if(!encrypted) {
      for(const value of pending.get(asset)?.values() || []) remember(asset, value);
    }
    try {
      if(!internal && !object?.leaf) finish({obj, asset, account, category, total, mime});
    } finally { collect(); }
    return true;
  }

  function match(name, url, desc) {
    const exact = query('SELECT * FROM entries WHERE name=? AND url=?').get(name, url);
    let obj = exact?.obj;
    if(!exact && desc.valid) {
      obj = query('SELECT obj FROM objects WHERE asset=? AND total=? AND category IN (?,?,?,?)').get(
        desc.base, desc.total, 'Videos', 'Audio', 'GIFs', 'Voice')?.obj;
    }
    if(!obj) return null;
    const source = current(obj);
    try {
      if(exact && desc.valid && !JSON.parse(exact.headers)['x-tweb-encrypted'] &&
        exact.len !== Math.min(desc.limit, desc.total - desc.start)) return null;
      if(exact) return {headers: exact.headers, body: new Uint8Array(verified(exact, source))};
      const {start, limit, total} = desc;
      const end = Math.min(total, start + limit);
      const rows = query('SELECT * FROM entries WHERE obj=? AND pos<? AND pos+len>? ORDER BY pos').all(obj, end, start);
      if(!covered(rows, start, end)) return null;
      const buffer = Buffer.alloc(end - start);
      for(const row of rows) {
        const offset = Math.max(row.pos, start);
        verified(row, source).copy(buffer, offset - start, offset - row.pos, Math.min(row.len, end - row.pos));
      }
      return {headers: JSON.stringify({'content-type': 'application/octet-stream', 'content-length': String(buffer.length)}),
        body: new Uint8Array(buffer)};
    } catch{
      remove(rowsFor(obj));
      return null;
    }
  }

  // Only rename paths registered by the cache. A process interruption after
  // rename and before COMMIT is recovered from the deterministic destination.
  function normalizeFolders() {
    if(query('PRAGMA user_version').get().user_version >= 1) return;
    const names = new Map([
      ['群组', 'Groups'],
      ['频道', 'Channels'],
      ['私聊', 'Private'],
      ['机器人', 'Bots'],
      ['收藏夹', 'SavedMessages'],
      ['_内部', '_Internal'],
      ['分片', 'Parts'],
      ['合并', 'Merge'],
      ['加密', 'Encrypted'],
      ['清单', 'Playlists'],
      ['公共资源', 'Shared'],
      ['未知来源', 'Unknown'],
      ['硬链接', 'HardLinks'],
      ['独立副本', 'Copies'],
      ['共享主入口', 'SharedPrimary'],
      ['本地文件', 'Local']
    ]);
    const mapped = rel => rel.split('/').map(segment => {
      const peer = / \[(-?\d+)\]$/.exec(segment);
      return peer ? 'Peer_' + peer[1] : names.get(segment) || segment.replace(/^账号_/, 'Account_');
    }).join('/');
    const move = rel => {
      const dest = mapped(rel);
      if(dest === rel) return rel;
      const from = file(rel);
      if(fs.existsSync(from)) {
        const to = file(dest, true);
        if(fs.existsSync(to)) throw Error('Cache path already occupied');
        fs.renameSync(from, to);
      }
      let dir = path.dirname(from);
      while(dir !== base) {
        try { fs.rmdirSync(dir); } catch{ break; }
        dir = path.dirname(dir);
      }
      return dest;
    };
    transaction(() => {
      for(const {rel, role} of query('SELECT rel,role FROM paths').all()) {
        query('UPDATE paths SET rel=?,role=? WHERE rel=?').run(move(rel), mapped(role), rel);
      }
      for(const {part} of query('SELECT DISTINCT part FROM entries WHERE part IS NOT NULL').all()) {
        query('UPDATE entries SET part=? WHERE part=?').run(move(part), part);
      }
      for(const {folder} of query('SELECT DISTINCT folder FROM origins').all()) {
        const title = folder.split('/')[1]?.replace(/ \[-?\d+\]$/, '') || '';
        query('UPDATE origins SET folder=?,title=? WHERE folder=?').run(mapped(folder), title, folder);
      }
      db.exec('PRAGMA user_version=1');
    });
  }

  function sessions() {
    const groups = new Map();
    for(const row of query('SELECT origins.peer,origins.folder,origins.title,objects.* FROM origins JOIN objects USING(asset) ORDER BY origins.rowid DESC').all()) {
      const key = 'peer:' + row.account + ':' + row.peer;
      let group = groups.get(key);
      if(!group) {
        const label = 'Account_' + row.account + '/' + row.folder;
        groups.set(key, group = {category: key, label: row.title ? row.title + ' · ' + label : label, path: file(label), count: 0, disk: 0});
      }
      ++group.count;
      if(!row.leaf) group.disk += query('SELECT sum(len) AS bytes FROM (SELECT len FROM entries WHERE obj=? GROUP BY part)').get(row.obj).bytes;
      else group.disk += row.total;
    }
    return [...groups.values()];
  }

  function purgePeer(key) {
    if(!/^peer:(test_)?[0-9]+:-?[0-9]+$/.test(key)) return false;
    const [, account, peer] = key.split(':');
    for(const [asset, peers] of pending) {
      if(asset.startsWith(account + '/')) peers.delete(peer);
    }
    const assets = query('SELECT DISTINCT asset FROM origins JOIN objects USING(asset) WHERE account=? AND peer=?').all(account, peer);
    for(const {asset} of assets) {
      query('DELETE FROM origins WHERE asset=? AND peer=?').run(asset, peer);
      const shared = query('SELECT 1 FROM origins WHERE asset=?').get(asset);
      for(const row of query('SELECT * FROM objects WHERE asset=?').all(asset)) {
        const source = current(row.obj);
        if(!shared || row.leaf && !source) remove(rowsFor(row.obj));
        else if(source) publish(row, source);
      }
    }
    return true;
  }

  collect();
  normalizeFolders();
  // An interrupted merge leaves the committed ranges readable. Reconcile
  // deleted files and moved/copied hard links before serving a new session.
  for(const row of query('SELECT * FROM objects WHERE leaf IS NOT NULL').all()) {
    const paths = pathsFor(row.obj);
    const source = current(row.obj);
    if(!source) remove(rowsFor(row.obj));
    else if(paths.some(p => !stat(p.rel) || p.role === 'HardLinks' && !same(stat(source), stat(p.rel)))) {
      try { publish(row, source); } catch{ /* never replace an unrelated file */ }
    }
  }
  for(const row of query('SELECT * FROM objects WHERE leaf IS NULL').all()) {
    const pieces = rowsFor(row.obj);
    const missing = pieces.filter(p => !p.part || !stat(p.part));
    if(missing.length) remove(missing);
    else if(pieces[0]?.part.startsWith('_Internal/Parts/') && covered(pieces, 0, row.total)) {
      const desc = describe(pieces[0].name, pieces[0].url);
      if(!desc.stream || desc.valid) {
        try { finish(row); } catch{ collect(); }
      }
    }
  }
  return ({op, name, url, headers, category, data, bytes}) => {
    if(op === 'sessions') return sessions();
    if(op === 'purgePeer') return purgePeer(category);
    if(op === 'origin') return origin(name, data);
    if(op === 'stats') return categories.map(category => {
      const info = query('SELECT count(*) AS count,coalesce(sum(len),0) AS size FROM entries WHERE category=?').get(category);
      const seen = new Set();
      let disk = 0;
      for(const {rel} of query('SELECT rel FROM paths JOIN objects USING(obj) WHERE category=? UNION ALL SELECT part FROM entries WHERE category=? AND part IS NOT NULL').iterate(category, category)) {
        const s = stat(rel);
        if(!s || seen.has(s.dev + '/' + s.ino)) continue;
        seen.add(s.dev + '/' + s.ino);
        disk += Number(s.size);
      }
      return {...info, category, disk};
    });
    if(op === 'list') return query('SELECT url,headers,category FROM entries WHERE name=?').all(name).map(r => [r.url, JSON.parse(r.headers), r.category]);
    if(['clear', 'wipe', 'purge'].includes(op)) {
      pending.clear();
      const n = remove(op === 'purge' ? query('SELECT * FROM entries WHERE category=?').all(category) :
        query('SELECT * FROM entries WHERE name=?').all(name));
      if(query('SELECT 1 FROM garbage').get()) throw Error('Cache file is busy');
      return op === 'purge' ? n : true;
    }
    if(!url.startsWith('https://tweb-cache.invalid/')) throw Error('Invalid key');
    const desc = describe(name, url);
    const hidden = 'https://tweb-cache.invalid/locked_' + digest(name + url);
    if(headers?.['x-tweb-encrypted'] === '1' || op !== 'put' &&
      query('SELECT 1 FROM entries WHERE name=? AND url=?').get(name, hidden)) url = hidden;
    if(op === 'delete') return !!remove(query('SELECT * FROM entries WHERE name=? AND url=?').all(name, url));
    if(op === 'put') return put(name, url, headers, category, Buffer.from(bytes), desc);
    if(op === 'match') return match(name, url, desc);
    throw Error('Invalid action');
  };
};
