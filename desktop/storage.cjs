const path = require('node:path');
const {existsSync, mkdirSync, accessSync, constants} = require('node:fs');

function configureStorage(app) {
  // Packaged runtime lives in <portable folder>/app/. Never fall back to AppData.
  const root = app.isPackaged ? path.resolve(path.dirname(process.execPath), '..') : path.resolve(__dirname, 'release/dev-data');
  const data = path.join(root, 'TWeb Desktop Data');
  const paths = {
    appData: path.join(data, 'System/Roaming'),
    userData: data,
    sessionData: data,
    temp: path.join(data, 'Temp'),
    logs: path.join(data, 'Logs'),
    crashDumps: path.join(data, 'CrashDumps'),
    downloads: path.join(root, 'Downloads')
  };
  for(const directory of Object.values(paths)) {
    mkdirSync(directory, {recursive: true});
    accessSync(directory, constants.W_OK);
  }
  const local = path.join(data, 'System/Local');
  mkdirSync(local, {recursive: true});
  process.chdir(root);
  Object.assign(process.env, {
    TEMP: paths.temp, TMP: paths.temp, TMPDIR: paths.temp,
    APPDATA: paths.appData, LOCALAPPDATA: local,
    CHROME_LOG_FILE: path.join(paths.logs, 'chromium.log')
  });
  for(const [name, directory] of Object.entries(paths)) app.setPath(name, directory);
  app.setAppLogsPath(paths.logs);
  app.commandLine.appendSwitch('disk-cache-dir', path.join(data, 'Cache'));
  app.commandLine.appendSwitch('crash-dumps-dir', paths.crashDumps);
  app.commandLine.appendSwitch('log-file', process.env.CHROME_LOG_FILE);
  return {root, paths};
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
  const pending = new Map();
  function allows({filePath, isDirectory}) {
    if(!filePath || !path.isAbsolute(filePath)) return false;
    const file = path.resolve(filePath);
    return approved.has(file) || (isDirectory === false && approved.has(path.dirname(file)));
  }

  async function request(details, confirm) {
    if(allows(details)) return true;
    const {filePath, isDirectory} = details;
    if(!isDirectory || !filePath || !path.isAbsolute(filePath)) return false;
    const folder = path.resolve(filePath);
    if(!pending.has(folder)) {
      pending.set(folder, confirm(folder).then((allowed) => {
        if(allowed) approved.add(folder);
        return allowed;
      }).finally(() => pending.delete(folder)));
    }
    return pending.get(folder);
  }
  return {allows, request};
}

module.exports = {configureStorage, downloadPath, downloadFolders};
