const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {createMedia, path} = require('./media.cjs');
const {createClient} = require('./client.cjs');
const {partSize} = require('./upload.cjs');

function createBridge(request = fetch, storage) {
  const media = createMedia(request);
  const sessions = new Map();
  async function stored(operation) {
    try {
      return await operation();
    } catch{
      throw Object.assign(new Error('Drive storage unavailable'), {reason: 'Storage'});
    }
  }

  async function invoke(key, args, bytes) {
    if(typeof key !== 'string' || !/^[\da-f-]{36}$/.test(key) || !args || bytes?.length > partSize) return {error: 'Invalid'};
    if(!sessions.has(key)) {
      if(!storage && args.op === 'status') return {signedIn: false};
      if(!storage && !['send', 'qrStart', 'logout'].includes(args.op)) return {error: 'Expired'};
      if(sessions.size >= 32) return {error: 'Failed'};
      sessions.set(key, {});
    }
    const session = sessions.get(key);
    if(args.op === 'lock' && args.ref && args.ref === session.vault) {
      media.clear(session);
      clearTimeout(session.lockTimer);
      session.vault = undefined;
      if(session.busy) {
        session.pendingLock = args.ref;
        return {};
      }
    }
    if(args.vault && session.vault !== args.vault) return {error: 'Locked'};
    if(session.busy) return {error: 'Busy'};
    clearTimeout(session.timer);
    session.busy = true;
    session.private = !!args.vault;
    try {
      if(args.op === 'logout') {
        if(storage) await stored(() => storage.remove(key));
        drop(key);
        return {};
      }
      if(!session.call) {
        const saved = storage && await stored(() => storage.load(key));
        const persist = storage && ((next) => stored(() => storage.save(key, next)));
        session.call = createClient(request, saved, persist, (address, kind, thumb) => media.register(session.private ? session : key, address, kind, thumb));
      }
      const result = await session.call(args, bytes);
      if(args.op === 'unlock') {
        media.clear(session);
        clearTimeout(session.lockTimer);
        session.vault = result.ref;
        session.lockTimer = setTimeout(() => invoke(key, {op: 'lock', ref: result.ref}), 600000);
        session.lockTimer.unref();
      } else if(args.vault && args.vault === session.vault) {
        clearTimeout(session.lockTimer);
        session.lockTimer = setTimeout(() => invoke(key, {op: 'lock', ref: session.vault}), 600000);
        session.lockTimer.unref();
      }
      if(args.vault && args.vault !== session.vault) return {error: 'Locked'};
      return result;
    } catch(error) {
      if(error.reason === 'Locked' && args.vault) session.pendingLock = args.vault;
      if(error.reason === 'Expired') {
        try {
          await storage?.remove(key);
        } catch{
          return {error: 'Storage'};
        } finally {
          drop(key);
        }
      }
      if(error.reason === 'Rejected') return {error: 'Rejected', providerCode: error.providerCode};
      if(error instanceof SyntaxError) return {error: 'InvalidList'};
      return {error: error.reason || 'Failed'};
    } finally {
      if(session.pendingLock) {
        const ref = session.pendingLock;
        session.pendingLock = session.vault = undefined;
        clearTimeout(session.lockTimer);
        media.clear(session);
        await session.call({op: 'lock', ref}).catch(() => {});
      }
      session.busy = false;
      if(sessions.get(key) === session) {
        session.timer = setTimeout(() => drop(key), 3600000);
        session.timer.unref();
      }
    }
  }
  function drop(key) {
    const session = sessions.get(key);
    clearTimeout(session?.lockTimer);
    media.clear(session);
    media.clear(key);
    sessions.delete(key);
  }
  invoke.media = media.serve;
  return invoke;
}

// Only serve the local Web K origin. Never enable a public drive proxy.
function middleware() {
  const invoke = createBridge();
  return async(req, res, next) => {
    const stream = req.url.startsWith(path);
    if(!stream && req.url !== '/_guangya') return next();
    const host = req.headers.host;
    const protocol = req.socket.encrypted ? 'https://' : 'http://';
    if(req.method !== (stream ? 'GET' : 'POST') || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
      !['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      (!stream && req.headers.origin !== protocol + host) || req.headers['sec-fetch-site'] !== 'same-origin') {
      res.writeHead(403).end();
      return;
    }
    try {
      if(stream) {
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const result = await invoke.media(req.url, req.headers.range, controller.signal);
        res.writeHead(result.status, Object.fromEntries(result.headers));
        if(result.body) await pipeline(Readable.fromWeb(result.body), res);
        else res.end();
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if(size > partSize) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const action = req.headers['x-drive-action'];
      const body = Buffer.concat(chunks);
      const args = JSON.parse(action === 'json' ? body.toString() : decodeURIComponent(action));
      const result = await invoke(req.headers['x-drive-session'], args, action === 'json' ? undefined : body);
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(result));
    } catch{
      if(res.headersSent) return res.destroy();
      res.writeHead(400).end();
    }
  }
  function drop(key) {
    const session = sessions.get(key);
    clearTimeout(session?.lockTimer);
    media.clear(session);
    media.clear(key);
    sessions.delete(key);
  }
  invoke.media = media.serve;
  return invoke;
}

module.exports = {createBridge, middleware};
