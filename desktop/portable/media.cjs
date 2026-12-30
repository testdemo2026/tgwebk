const {Worker, workerData, parentPort, isMainThread} = require('node:worker_threads');
const {mkdirSync, lstatSync, existsSync} = require('node:fs');
const {join} = require('node:path');

const categories = [
  'Images', 'Videos', 'Audio', 'Voice', 'Documents', 'Archives', 'Stickers',
  'Emoji', 'GIFs', 'Avatars', 'Thumbnails', 'Wallpapers', 'Other'
];
const stores = ['cachedFiles', 'cachedStreamChunks', 'cachedHlsQualityFiles', 'cachedHlsStreamChunks', 'cachedBackgrounds', 'cachedChatBackgrounds'];
const validStore = name => stores.includes(name.replace(/_test$/, ''));

function classify(store, url, hint, mime) {
  if(store === 'cachedBackgrounds') return 'Theme';
  if(store === 'cachedChatBackgrounds') return 'Wallpapers';
  if(store !== 'cachedFiles') return ['Audio', 'Voice', 'GIFs', 'Avatars'].includes(hint) ? hint : 'Videos';
  const key = new URL(url).pathname.slice(1);
  if(key.startsWith('resume-v1_')) return 'Resume';
  if(key.startsWith('peerPhoto_')) return 'Avatars';
  if(key.startsWith('stickerSetThumb_')) return 'Stickers';
  if(categories.includes(hint)) return hint;
  if(mime === 'image/gif') return 'GIFs';
  if(mime.startsWith('image/')) return 'Images';
  if(mime.startsWith('video/')) return 'Videos';
  if(mime.startsWith('audio/')) return 'Audio';
  if(/^application\/(zip|x-7z-compressed|x-rar-compressed|vnd.rar|gzip|x-tar)/.test(mime)) return 'Archives';
  return key.startsWith('document_') ? 'Documents' : 'Other';
}

// Login wallpaper and resumable download records have separate lifetimes.
function library(root) {
  const {DatabaseSync} = require('node:sqlite');
  const handles = new Map();
  function folder(category) {
    if(category === 'Theme') return join(root, 'Login', 'Backgrounds');
    if(category === 'Resume') return join(root, 'Transfers', 'Downloads');
    if(!categories.includes(category)) throw Error('Unknown category');
    return join(root, 'Cache', 'Telegram', category);
  }
  function database(category, create = false) {
    if(handles.has(category)) return handles.get(category);
    const dir = folder(category);
    const file = join(dir, 'entries.sqlite');
    if(!create && !existsSync(file)) return;
    mkdirSync(dir, {recursive: true});
    for(const entry of [dir, file, file + '-journal']) {
      if(lstatSync(entry, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('Unexpected link');
    }
    const db = new DatabaseSync(file);
    db.exec('PRAGMA auto_vacuum=FULL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF; ' +
      'CREATE TABLE IF NOT EXISTS entries(store TEXT, url TEXT, headers TEXT, body BLOB, PRIMARY KEY(store,url))');
    handles.set(category, db);
    return db;
  }
  const files = require('./fileCache.cjs')(root, categories);
  return args => {
    const {op, name, url = '', headers = {}, hint, bytes, category} = args;
    if(op === 'sessions' || op === 'purgePeer' || op === 'stats' || op === 'purge' && categories.includes(category)) return files(args);
    if(typeof name !== 'string' || !validStore(name)) throw Error('Unknown cache');
    const store = name.replace(/_test$/, '');
    const primary = classify(store, url || 'https://tweb-cache.invalid/', hint, headers['content-type'] || '');
    if(op === 'resumeKeys' && store === 'cachedFiles') {
      return database('Resume')?.prepare('SELECT url FROM entries WHERE store=?').all(name).map(row => row.url) || [];
    }
    if(op === 'wipe' && store === 'cachedFiles') database('Resume')?.prepare('DELETE FROM entries WHERE store=?').run(name);
    if(!['Theme', 'Resume'].includes(primary)) return files({...args, headers, category: primary});
    const db = database(primary, op === 'put');
    if(op === 'list') return db?.prepare('SELECT url, headers FROM entries WHERE store=?').all(name)
    .map(row => [row.url, JSON.parse(row.headers), primary]) || [];
    if(op === 'clear' || op === 'wipe') {
      db?.prepare('DELETE FROM entries WHERE store=?').run(name);
      return true;
    }
    if(!url.startsWith('https://tweb-cache.invalid/')) throw Error('Invalid key');
    if(op === 'put') {
      db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?,?)').run(name, url, JSON.stringify(headers), bytes);
      return true;
    }
    if(op === 'match') return db?.prepare('SELECT headers, body FROM entries WHERE store=? AND url=?').get(name, url);
    if(op === 'delete') return !!db?.prepare('DELETE FROM entries WHERE store=? AND url=?').run(name, url).changes;
    throw Error('Invalid action');
  };
}

if(!isMainThread) {
  const run = library(workerData);
  parentPort.on('message', ({id, args}) => {
    try {
      const value = run(args);
      parentPort.postMessage({id, value}, value?.body ? [value.body.buffer] : []);
    } catch(error) {
      parentPort.postMessage({id, error: error.message});
    }
  });
}

function createMedia(root) {
  let worker;
  let serial = 0;
  const pending = new Map();
  let generation = 0;
  function call(args) {
    if(['clear', 'wipe', 'purge', 'purgePeer'].includes(args.op)) ++generation;
    if(!worker) {
      worker = new Worker(__filename, {workerData: root});
      worker.on('message', ({id, value, error}) => {
        const job = pending.get(id);
        pending.delete(id);
        if(error) job.reject(Error(error));
        else job.resolve(value);
      });
      worker.on('error', error => console.error('Media storage', error.message));
      worker.on('exit', () => {
        worker = undefined;
        for(const job of pending.values()) job.reject(Error('Media storage stopped'));
        pending.clear();
      });
    }
    return new Promise((resolve, reject) => {
      const id = ++serial;
      pending.set(id, {resolve, reject});
      worker.postMessage({id, args}, args.bytes ? [args.bytes] : []);
    });
  }
  async function handle(request) {
    // Same-origin POST with a non-simple header. No preflight or cross-origin access.
    const origin = request.headers.get('origin');
    const meta = request.headers.get('x-tweb-cache');
    if(request.method !== 'POST' || !meta || origin && origin !== 'tweb://app') return new Response(null, {status: 403});
    try {
      const {op, name, url, hint, headers, data} = JSON.parse(decodeURIComponent(meta));
      if(!['match', 'put', 'list', 'delete', 'clear', 'wipe', 'resumeKeys', 'origin'].includes(op)) return new Response(null, {status: 400});
      const started = generation;
      const bytes = op === 'put' ? await request.arrayBuffer() : undefined;
      if(op === 'put' && generation !== started && !url.includes('/resume-v1_')) return Response.json(false);
      const result = await call({op, name, url, headers, hint, bytes, data});
      if(op !== 'match') return Response.json(result);
      if(!result) return new Response(null, {status: 404});
      return new Response(result.body, {headers: {'Content-Type': 'application/octet-stream', 'X-Tweb-Meta': encodeURIComponent(result.headers)}});
    } catch(error) {
      console.error('Media cache operation failed', error.message);
      return new Response(null, {status: 500});
    }
  }
  return {call, handle, close: () => worker?.terminate()};
}

module.exports = {createMedia, classify, categories};
