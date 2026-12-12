const {app, BrowserWindow, dialog, net, protocol, session, shell} = require('electron');
const {existsSync, statSync} = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {assetPath, devUrl} = require('./paths.cjs');
const {configureStorage, downloadPath, downloadFolders} = require('./storage.cjs');
const configureWindowClose = require('./windowLifecycle.cjs');

let storage;
try {
  storage = configureStorage(app);
} catch(error) {
  dialog.showErrorBox('无法创建便携版数据目录', `请完整解压程序，并放在可写目录中。不会回退到系统用户目录。\n${error.message}`);
  app.exit(1);
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'tweb',
  privileges: {standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: true, corsEnabled: true, stream: true}
}]);

const development = !app.isPackaged && process.argv.includes('--dev');
const entry = development ? devUrl(process.env.TWEB_DESKTOP_URL || 'http://localhost:9101/') : 'tweb://app/';
const origin = new URL(entry).host;
const scheme = new URL(entry).protocol;
let mainWindow;

function isAppUrl(input) {
  try {
    const url = new URL(input);
    return url.protocol === scheme && url.host === origin && !url.username && !url.password;
  } catch{
    return false;
  }
}

async function openExternal(input) {
  let url;
  try {
    url = new URL(input);
  } catch{
    return;
  }
  if(!['https:', 'http:', 'mailto:'].includes(url.protocol)) return;
  if(app.isPackaged) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: '请在浏览器中手动打开链接',
      detail: url.href,
      buttons: ['关闭']
    });
    return;
  }
  const {response} = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    message: '在默认应用中打开链接？',
    detail: url.href,
    buttons: ['取消', '打开'],
    defaultId: 0,
    cancelId: 0
  });
  if(response === 1) await shell.openExternal(url.href);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'TWeb Desktop',
    icon: path.join(__dirname, 'assets/icon.ico'),
    width: 1200,
    height: 820,
    minWidth: 420,
    minHeight: 560,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false}
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  configureWindowClose(mainWindow, dialog);
  mainWindow.on('closed', () => { mainWindow = undefined; });
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    void openExternal(url);
    return {action: 'deny'};
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if(isAppUrl(url)) return;
    event.preventDefault();
    void openExternal(url);
  });
  mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if(isMainFrame && !isAppUrl(url)) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if(isMainFrame && code !== -3) dialog.showErrorBox('TWeb Desktop 加载失败', description);
  });
  void mainWindow.loadURL(entry);
}

if(!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if(!mainWindow) return;
    if(mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(() => {
    const webRoot = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, 'web');
    if(!development && !existsSync(path.join(webRoot, 'index.html'))) {
      dialog.showErrorBox('缺少前端构建', '请先在 desktop 目录运行 npm run build:web');
      app.quit();
      return;
    }
    protocol.handle('tweb', (request) => {
      const file = assetPath(webRoot, request.url);
      if(!file || !existsSync(file) || !statSync(file).isFile()) return new Response('Not found', {status: 404});
      return net.fetch(pathToFileURL(file).href, {method: request.method, headers: request.headers});
    });
    // These are local CacheStorage / ServiceWorker namespaces, never network hosts.
    // A stream requested before its worker is ready must fail instead of reaching DNS.
    protocol.handle('https', (request) => {
      const host = new URL(request.url).hostname;
      if(host === 'tweb-media.invalid' || host === 'tweb-cache.invalid') {
        return new Response('Local service worker is not ready', {status: 503});
      }
      return net.fetch(request, {bypassCustomProtocolHandlers: true});
    });
    session.defaultSession.setDownloadPath(storage.paths.downloads);
    const reservedDownloads = new Set();
    session.defaultSession.on('will-download', (event, item) => {
      try {
        const file = downloadPath(storage.paths.downloads, item.getFilename(), reservedDownloads);
        reservedDownloads.add(file.toLowerCase());
        item.setSavePath(file);
        item.once('done', () => reservedDownloads.delete(file.toLowerCase()));
      } catch(error) {
        event.preventDefault();
        dialog.showErrorBox('无法保存下载', error.message);
      }
    });
    session.defaultSession.on('file-system-access-restricted', (_event, _details, callback) => callback('deny'));
    const allowedPermissions = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write']);
    const folders = downloadFolders();
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if(permission === 'fileSystem') {
        return !!mainWindow && (!webContents || webContents === mainWindow.webContents) &&
          isAppUrl(requestingOrigin) && folders.allows(details);
      }
      return webContents === mainWindow?.webContents && isAppUrl(requestingOrigin) && allowedPermissions.has(permission);
    });
    session.defaultSession.setPermissionRequestHandler(async(webContents, permission, callback, details) => {
      if(!mainWindow || webContents !== mainWindow.webContents || !details.isMainFrame || !isAppUrl(details.requestingUrl)) {
        callback(false);
        return;
      }
      if(permission === 'fileSystem') {
        const allowed = await folders.request(details, async(folder) => {
          const {response} = await dialog.showMessageBox(mainWindow, {
            type: 'question',
            message: '允许高速下载在此文件夹中读写文件？',
            detail: folder,
            buttons: ['取消', '允许'],
            defaultId: 0,
            cancelId: 0
          });
          return response === 1;
        }).catch(() => false);
        callback(allowed);
        return;
      }
      if(!allowedPermissions.has(permission)) {
        callback(false);
        return;
      }
      const {response} = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        message: `允许 TWeb 使用 ${permission} 权限？`,
        buttons: ['拒绝', '允许'],
        defaultId: 0,
        cancelId: 0
      });
      callback(response === 1);
    });
    createWindow();
    app.on('activate', () => {
      if(BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox('TWeb Desktop 启动失败', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => {
    if(process.platform !== 'darwin') app.quit();
  });
}
