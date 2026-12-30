const path = require('node:path');
const {existsSync, rmSync, mkdirSync, lstatSync, accessSync, constants, renameSync, readlinkSync, symlinkSync, unlinkSync} = require('node:fs');

function prepareDirectory(directory) {
  if(lstatSync(directory, {throwIfNoEntry: false})?.isSymbolicLink()) {
    throw new Error('便携版数据目录不能使用目录链接：' + directory);
  }
  mkdirSync(directory, {recursive: true});
  accessSync(directory, constants.W_OK);
}

// Chromium owns a single CacheStorage tree (including indexes). Redirect the
// whole tree before session startup. A portable drive may change drive letters.
function connectMediaCache(data, media) {
  const parent = path.join(data, 'Service Worker');
  prepareDirectory(parent);
  const link = path.join(parent, 'CacheStorage');
  const info = lstatSync(link, {throwIfNoEntry: false});
  if(info?.isSymbolicLink()) {
    prepareDirectory(media);
    if(!path.relative(readlinkSync(link), media)) return media;
    unlinkSync(link);
  } else if(info) {
    if(!info.isDirectory()) throw new Error('Invalid CacheStorage directory');
    if(existsSync(media)) return link;
    renameSync(link, media);
  } else prepareDirectory(media);
  try {
    symlinkSync(media, link, 'junction');
  } catch{
    // Preserve existing downloads on file systems without junctions.
    renameSync(media, link);
    return link;
  }
  return media;
}

function configureStorage(app) {
  // The packaged executable sits in the portable root. Never fall back to AppData.
  const root = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, 'release/dev-data');
  const base = path.join(root, 'Data');
  const data = path.join(base, 'Chromium');
  const login = path.join(root, 'Login');
  const local = path.join(base, 'System/Local');
  const cache = path.join(root, 'Cache');
  const telegram = path.join(cache, 'Telegram');
  const browser = path.join(cache, 'Chromium');
  const ytdlpCache = path.join(cache, 'YtDlp');
  const transfers = path.join(root, 'Transfers');
  const toCloud = path.join(transfers, 'ToCloud');
  const toTelegram = path.join(transfers, 'ToTelegram');
  const home = path.join(base, 'System/Profile');
  const paths = {
    home,
    // Windows resolves the native file picker's Desktop under the redirected USERPROFILE.
    desktop: path.join(home, 'Desktop'),
    appData: path.join(base, 'System/Roaming'),
    userData: base,
    sessionData: data,
    temp: path.join(cache, 'Temp'),
    logs: path.join(root, 'Logs'),
    crashDumps: path.join(root, 'Logs/CrashDumps'),
    downloads: path.join(root, 'Downloads')
  };
  // Check parent directories before creating children, also for a direct Electron launch.
  const directories = new Set([base, data, path.join(base, 'System'), local, cache, browser, telegram, ytdlpCache, transfers, toCloud, toTelegram,
    path.join(base, 'Device'), path.join(base, 'History'), ...Object.values(paths)]);
  for(const directory of directories) prepareDirectory(directory);
  process.chdir(root);
  const drive = path.parse(paths.home).root.replace(/[\\/]$/, '');
  const logFile = path.join(paths.logs, 'chromium.log');
  Object.assign(process.env, {
    TEMP: paths.temp, TMP: paths.temp, TMPDIR: paths.temp,
    APPDATA: paths.appData, LOCALAPPDATA: local,
    HOME: paths.home, USERPROFILE: paths.home,
    HOMEDRIVE: drive, HOMEPATH: paths.home.slice(drive.length),
    CHROME_LOG_FILE: logFile, ELECTRON_LOG_FILE: logFile
  });
  for(const [name, directory] of Object.entries(paths)) app.setPath(name, directory);
  app.setAppLogsPath(paths.logs);
  app.commandLine.appendSwitch('user-data-dir', data);
  app.commandLine.appendSwitch('disk-cache-dir', path.join(browser, 'HTTP'));
  app.commandLine.appendSwitch('crash-dumps-dir', paths.crashDumps);
  app.commandLine.appendSwitch('log-file', process.env.CHROME_LOG_FILE);
  return {root, paths, login, ytdlpCache, toCloud, toTelegram, connectMedia() {
    const groups = {
      Cache: 'HTTP', 'Code Cache': 'Code', GPUCache: 'GPU', GPUPersistentCache: 'PersistentGPU',
      ShaderCache: 'Shaders', GrShaderCache: 'GrShaders', DawnGraphiteCache: 'Graphite', DawnWebGPUCache: 'WebGPU'
    };
    const clear = path.join(base, 'Device', 'clear-browser');
    if(existsSync(clear)) {
      // Only Chromium-owned directories in the checked cache root. Never
      // traverse the junctions inside the live browser profile.
      for(const name of [...Object.values(groups), 'Assets']) {
        const folder = path.join(browser, name);
        const info = lstatSync(folder, {throwIfNoEntry: false});
        if(info?.isDirectory() && !info.isSymbolicLink()) rmSync(folder, {recursive: true, force: true});
      }
      unlinkSync(clear);
    }
    for(const [name, destination] of Object.entries(groups)) {
      const link = path.join(data, name);
      const target = path.join(browser, destination);
      prepareDirectory(target);
      const info = lstatSync(link, {throwIfNoEntry: false});
      if(info) {
        if(!info.isSymbolicLink() || !path.relative(readlinkSync(link), target)) continue;
        unlinkSync(link);
      }
      symlinkSync(target, link, 'junction');
    }
    connectMediaCache(data, path.join(browser, 'Assets'));
    return telegram;
  }};
}

function downloadPath(directory, name, reserved = new Set()) {
  let filename = path.posix.basename(name.replace(/\\/g, '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(0, 180).replace(/[. ]+$/, '');
  if(!filename || filename === '.' || filename === '..') filename = 'download';
  if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) filename = '_' + filename;
  const extension = path.extname(filename);
  const stem = filename.slice(0, filename.length - extension.length);
  let file = path.join(directory, filename);
  for(let index = 1; existsSync(file) || reserved.has(file.toLowerCase()); ++index) {
    file = path.join(directory, `${stem} (${index})${extension}`);
  }
  return file;
}

// Electron calls permission checks without a WebContents for file system handles.
// Keep grants for this run only. The download writer only creates direct children.
function downloadFolders() {
  const approved = new Set();
  let lastDirectory;
  const pending = new Map();
  function allows({filePath, isDirectory}) {
    if(!filePath || !path.isAbsolute(filePath)) return false;
    const file = path.resolve(filePath);
    if(isDirectory && approved.has(file)) lastDirectory = file;
    return approved.has(file) || (isDirectory === false && approved.has(path.dirname(file)));
  }

  async function request(details, confirm) {
    if(allows(details)) return true;
    const {filePath, isDirectory} = details;
    if(!isDirectory || !filePath || !path.isAbsolute(filePath)) return false;
    const folder = path.resolve(filePath);
    if(!pending.has(folder)) {
      pending.set(folder, confirm(folder).then((allowed) => {
        if(allowed) {
          approved.add(folder);
          lastDirectory = folder;
        }
        return allowed;
      }).finally(() => pending.delete(folder)));
    }
    return pending.get(folder);
  }
  // Only disclose a path already granted to this window.
  function selected(name) {
    if(lastDirectory && path.basename(lastDirectory) === name) return lastDirectory;
  }
  return {allows, request, selected};
}

async function alreadyDownloaded(directory, name, size) {
  if(typeof name !== 'string' || !Number.isSafeInteger(size) || size <= 0) return false;
  const {readdir, stat} = require('node:fs/promises');
  const stem = path.parse(name).name.toLowerCase();
  for(const entry of await readdir(directory, {withFileTypes: true})) {
    if(!entry.isFile() || path.parse(entry.name).name.toLowerCase() !== stem) continue;
    const info = await stat(path.join(directory, entry.name)).catch(() => undefined);
    if(info?.size === size) return true;
  }
  return false;
}

// Only reveal direct, regular files in an approved folder. Never launch scripts or shortcuts.
function savedMedia(directory, name, size, open) {
  if(typeof name !== 'string' || !name || /[\\/:<>"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    /[. ]$/.test(name) || !Number.isSafeInteger(size) || size <= 0) return;
  if(open && !/\.(mp4|mkv|webm|mov|m4v|avi|mp3|m4a|wav|flac|ogg|opus|jpeg|jpg|gif|png|webp)$/i.test(name)) return;
  const file = path.join(directory, name);
  const info = require('node:fs').lstatSync(file, {throwIfNoEntry: false});
  if(info?.isFile() && info.size === size) return file;
}

module.exports = {connectMediaCache, savedMedia, configureStorage, downloadPath, downloadFolders, alreadyDownloaded};
