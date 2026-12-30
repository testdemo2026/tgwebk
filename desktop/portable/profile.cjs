const {randomUUID, createHash} = require('node:crypto');
const {serialize, deserialize} = require('node:v8');
const {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, lstatSync, readdirSync} = require('node:fs');
const {join} = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');

// Chromium may first commit Local State several seconds after an encrypted
// record was written. A fast quit must not publish a profile without its pair.
async function ensureDriveState(storage) {
  const folder = join(storage.login, 'Guangya');
  if(!readdirSync(folder).some(name => /\.(bin|proxy)$/.test(name))) return;
  const active = join(storage.paths.sessionData, 'Local State');
  const saved = join(folder, 'Local State');
  for(let i = 0; i < 150; i++) {
    if(existsSync(active)) {
      const bytes = readFileSync(active);
      const state = JSON.parse(bytes);
      if(process.platform !== 'win32' || state.os_crypt?.encrypted_key) {
        if(!existsSync(saved) || !bytes.equals(readFileSync(saved))) writeAtomic(saved, bytes);
        if(!bytes.equals(readFileSync(saved))) throw Error('Profile state mismatch');
        return;
      }
    }
    await pause(100);
  }
  throw Error('Local State missing');
}

function writeAtomic(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, bytes, {flag: 'wx', flush: true, mode: 0o600});
  renameSync(temp, file);
}

function profileFiles({login, paths}) {
  const settings = join(login, 'Settings');
  if(lstatSync(settings, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('Invalid Settings folder');
  mkdirSync(settings, {recursive: true});
  const manifest = join(settings, 'profile.json');
  const file = join(settings, 'preferences.bin');
  const binding = join(paths.userData, 'profile.id');
  const meta = existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8'));
  const id = meta ? meta.id : randomUUID();
  const current = existsSync(binding) && readFileSync(binding, 'utf8');
  if((current && current !== id) || (meta && meta.version !== 1)) throw Error('Login 和 Data 不匹配，请使用全新的解压目录。');
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  let initial;
  if(!current && meta) {
    const pending = join(paths.userData, 'import.pending');
    if(existsSync(pending) ? readFileSync(pending, 'utf8') !== id : existsSync(join(paths.sessionData, 'IndexedDB'))) {
      throw Error('目标已有数据库。请将 Login 复制到尚未启动的新目录。');
    }
    if(!meta.closed) throw Error('请先在原目录正常退出，再复制完整 Login。');
    const bytes = readFileSync(file);
    if(digest(bytes) !== meta.digest) throw Error('Login 设置副本不完整，请重新复制。');
    initial = deserialize(bytes);
    writeAtomic(join(paths.userData, 'import.pending'), id);
  }
  function mark(closed, hash) {
    writeAtomic(manifest, JSON.stringify({version: 1, id, closed, digest: hash, saved: Date.now()}));
  }
  return {
    initial,
    start() {
      if(!current) writeAtomic(binding, id);
      const pending = join(paths.userData, 'import.pending');
      if(existsSync(pending)) require('node:fs').unlinkSync(pending);
      mark(false);
    },
    save(data, closed) {
      const bytes = serialize(data);
      writeAtomic(file, bytes);
      mark(closed, digest(bytes));
    }
  };
}

async function prepareProfile(storage) {
  const {app, ipcMain, WebContentsView, dialog, session} = require('electron');
  const files = profileFiles(storage);
  const view = new WebContentsView({webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    preload: join(__dirname, 'profile-preload.cjs')
  }});
  const page = view.webContents;
  const trusted = event => event.sender === page && event.senderFrame === page.mainFrame;
  let finished = false, quitting = false, timer;
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('读取便携设置超时。')), 30000);
    ipcMain.handle('profile-start', event => trusted(event) ? files.initial : undefined);
    ipcMain.on('profile-ready', event => {
      if(!trusted(event)) return;
      clearTimeout(timeout);
      resolve();
    });
    ipcMain.on('profile-error', (event, final) => {
      if(!trusted(event)) return;
      if(final === 'boot') {
        clearTimeout(timeout);
        reject(Error('无法恢复便携设置。已停止启动，以保护原数据。'));
      } else if(final) finish(false);
      else console.warn('Portable snapshot pending');
    });
  });
  function finish(success) {
    if(finished) return;
    finished = true;
    clearTimeout(timer);
    if(!success) dialog.showErrorBox('设置尚未备份', '请保留 Data 并重新启动后正常退出。暂时不要单独复制 Login。');
    page.close();
    setImmediate(() => app.quit());
  }
  ipcMain.handle('profile-save', async(event, data, final) => {
    if(!trusted(event) || finished) return;
    session.defaultSession.flushStorageData();
    if(final) await ensureDriveState(storage);
    files.save(data, !!final);
    if(final) setImmediate(() => finish(true));
  });
  await page.loadURL('tweb://app/__profile');
  await ready;
  files.start();
  app.on('will-quit', event => {
    if(finished) return;
    event.preventDefault();
    if(quitting) return;
    quitting = true;
    timer = setTimeout(() => finish(false), 20000);
    page.send('profile-finish');
  });
  return view;
}

module.exports = {prepareProfile, profileFiles, writeAtomic};
