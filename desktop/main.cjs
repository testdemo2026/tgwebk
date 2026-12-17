const {app, BrowserWindow, dialog, ipcMain, nativeTheme, net, powerSaveBlocker, protocol, safeStorage, session, shell} = require('electron');
const {existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync} = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {assetPath, devUrl} = require('./paths.cjs');
const {savedMedia, configureStorage, downloadPath, downloadFolders, alreadyDownloaded} = require('./storage.cjs');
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
const MEDIA_VIEWER_FRAME_NAME = 'tweb-media-viewer';
let mainWindow;
let transferActivity;
const mediaViewerWindows = new Set();
const cloudDriveWindows = new Map();

const CLOUD_DRIVE_TITLEBAR_HEIGHT = 54;
const supportsTitleBarOverlay = process.platform === 'win32' || process.platform === 'linux';

function cloudDriveTitleBarOverlay(dark) {
  return {
    color: '#00000000',
    symbolColor: dark ? '#e5e7eb' : '#333333',
    height: CLOUD_DRIVE_TITLEBAR_HEIGHT
  };
}

function isCloudDriveFrameName(frameName) {
  return typeof frameName === 'string' && /^tweb-cloud-drive-[a-z0-9-]+$/i.test(frameName);
}

function isMediaViewerContents(webContents) {
  if(!webContents) return false;
  for(const win of mediaViewerWindows) {
    if(!win.isDestroyed() && win.webContents === webContents) return true;
  }
  return false;
}

function isCloudDriveContents(webContents) {
  if(!webContents) return false;
  for(const win of cloudDriveWindows.values()) {
    if(!win.isDestroyed() && win.webContents === webContents) return true;
  }
  return false;
}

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
    title: 'tgwebk',
    icon: path.join(__dirname, 'assets/icon.ico'),
    width: 1200,
    height: 820,
    minWidth: 420,
    minHeight: 560,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {preload: path.join(__dirname, 'downloads-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false}
  });
  mainWindow.on('page-title-updated', (event, title) => {
    event.preventDefault();
    const count = title.match(/^\(\d+\) /)?.[0] || '';
    mainWindow.setTitle(count + app.getName());
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  transferActivity = require('./drive/background.cjs').attachTransferBackground(mainWindow);
  configureWindowClose(mainWindow, dialog);
  mainWindow.on('closed', () => {
    for(const win of Array.from(mediaViewerWindows)) {
      if(!win.isDestroyed()) win.close();
    }
    mediaViewerWindows.clear();
    for(const win of Array.from(cloudDriveWindows.values())) {
      if(!win.isDestroyed()) win.close();
    }
    cloudDriveWindows.clear();
    mainWindow = undefined;
  });
  mainWindow.webContents.setWindowOpenHandler(({url, frameName}) => {
    if(frameName === MEDIA_VIEWER_FRAME_NAME && (!url || url === 'about:blank')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'tgwebk',
          icon: path.join(__dirname, 'assets/icon.ico'),
          width: 1120,
          height: 760,
          minWidth: 480,
          minHeight: 360,
          backgroundColor: '#000000',
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            spellcheck: false
          }
        }
      };
    }
    if(isCloudDriveFrameName(frameName) && (!url || url === 'about:blank')) {
      const dark = nativeTheme.shouldUseDarkColors;
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'tgwebk',
          icon: path.join(__dirname, 'assets/icon.ico'),
          width: 1200,
          height: 820,
          minWidth: 520,
          minHeight: 420,
          backgroundColor: dark ? '#212121' : '#f5f6f7',
          autoHideMenuBar: true,
          ...(supportsTitleBarOverlay ? {
            titleBarStyle: 'hidden',
            titleBarOverlay: cloudDriveTitleBarOverlay(dark)
          } : process.platform === 'darwin' ? {
            titleBarStyle: 'hiddenInset'
          } : {}),
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            spellcheck: false
          }
        }
      };
    }
    void openExternal(url);
    return {action: 'deny'};
  });
  mainWindow.webContents.on('did-create-window', (childWindow, details) => {
    const isMediaViewer = details.frameName === MEDIA_VIEWER_FRAME_NAME;
    const isCloudDrive = isCloudDriveFrameName(details.frameName);
    if(!isMediaViewer && !isCloudDrive) return;
    if(isMediaViewer) {
      mediaViewerWindows.add(childWindow);
      childWindow.on('closed', () => {
        mediaViewerWindows.delete(childWindow);
      });
    } else {
      cloudDriveWindows.set(details.frameName, childWindow);
      childWindow.on('closed', () => {
        if(cloudDriveWindows.get(details.frameName) === childWindow) {
          cloudDriveWindows.delete(details.frameName);
        }
      });
    }
    childWindow.setMenuBarVisibility(false);
    childWindow.webContents.setWindowOpenHandler(({url}) => {
      void openExternal(url);
      return {action: 'deny'};
    });
    childWindow.webContents.on('will-navigate', (event, url) => {
      if(url === 'about:blank' || isAppUrl(url)) return;
      event.preventDefault();
      void openExternal(url);
    });
    childWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      if(isMainFrame && url !== 'about:blank' && !isAppUrl(url)) event.preventDefault();
    });
    childWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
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
    if(isMainFrame && code !== -3) dialog.showErrorBox('tgwebk 加载失败', description);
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
    const {normalizeProxyConfig, toElectronProxyConfig} = require('./drive/proxy.cjs');
    const driveDownloadsDir = path.join(storage.paths.userData, 'Guangya');
    const driveSession = session.fromPartition('guangya-drive', {cache: false});
    const driveProxyFile = path.join(driveDownloadsDir, 'proxy.json');
    let driveProxyConfig = normalizeProxyConfig();
    try {
      driveProxyConfig = normalizeProxyConfig(JSON.parse(readFileSync(driveProxyFile, 'utf8')));
    } catch{}
    const applyDriveProxy = async(next, persist = false) => {
      driveProxyConfig = normalizeProxyConfig(next);
      if(persist) {
        try {
          mkdirSync(driveDownloadsDir, {recursive: true});
          writeFileSync(driveProxyFile, JSON.stringify(driveProxyConfig));
        } catch{}
      }
      await driveSession.setProxy(toElectronProxyConfig(driveProxyConfig));
    };
    let driveProxyReady = applyDriveProxy(driveProxyConfig, false);
    app.on('login', (event, webContents, _details, authInfo, callback) => {
      if(authInfo.isProxy && !webContents && driveProxyConfig.mode === 'custom' &&
        driveProxyConfig.host === authInfo.host && driveProxyConfig.port === authInfo.port &&
        driveProxyConfig.username) {
        event.preventDefault();
        callback(driveProxyConfig.username, driveProxyConfig.password);
      }
    });
    driveSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const reqHeaders = {...details.requestHeaders};
      const forwardedOrigin = reqHeaders['x-drive-origin'] || reqHeaders['X-Drive-Origin'];
      if(forwardedOrigin) {
        reqHeaders.Origin = forwardedOrigin;
        delete reqHeaders['x-drive-origin'];
        delete reqHeaders['X-Drive-Origin'];
      }
      callback({requestHeaders: reqHeaders});
    });
    const driveRequest = async(url, init) => {
      await driveProxyReady;
      if(driveProxyConfig.mode === 'direct') {
        return fetch(url, init);
      }
      let nextInit = init;
      if(init?.headers) {
        const headers = new Headers(init.headers);
        const rawOrigin = headers.get('origin');
        if(rawOrigin) {
          headers.delete('origin');
          headers.set('x-drive-origin', rawOrigin);
        }
        nextInit = {...init, headers};
      }
      return driveSession.fetch(typeof url === 'string' ? url : url.href, nextInit);
    };
    const driveStorage = require('./drive/storage.cjs').createDriveStorage(storage.paths.userData, safeStorage);
    let transfers;
    const drive = require('./drive/bridge.cjs').createBridge(driveRequest, driveStorage, {
      run(...args) {
        transfers ||= require('./drive/transfers.cjs').createTransfers(path.join(driveDownloadsDir, 'transfers'), safeStorage, active => transferActivity(active));
        return transfers.run(...args);
      }
    });
    const mediaPath = require('./drive/media.cjs').path;
    protocol.handle(development ? 'http' : 'tweb', (request) => {
      const pathname = new URL(request.url).pathname;
      if(isAppUrl(request.url) && pathname.startsWith(mediaPath)) {
        return drive.media(pathname, request.headers.get('range'), request.signal);
      }
      if(development) return net.fetch(request, {bypassCustomProtocolHandlers: true});
      const file = assetPath(webRoot, request.url);
      if(!file || !existsSync(file) || !statSync(file).isFile()) return new Response('Not found', {status: 404});
      return net.fetch(pathToFileURL(file).href, {method: request.method, headers: request.headers});
    });
    // These are local CacheStorage / ServiceWorker namespaces, never network hosts.
    // A stream requested before its worker is ready must fail instead of reaching DNS.
    protocol.handle('https', (request) => {
      const parsed = new URL(request.url);
      const host = parsed.hostname;
      if(host === 'tweb-media.invalid' && parsed.pathname.startsWith(mediaPath)) {
        const reqOrigin = request.headers.get('origin');
        if(!reqOrigin || reqOrigin === 'tweb://app') {
          if(request.method === 'OPTIONS') {
            return new Response(null, {
              status: 204,
              headers: {
                'access-control-allow-origin': 'tweb://app',
                'access-control-allow-methods': 'GET, HEAD, OPTIONS',
                'access-control-allow-headers': 'range'
              }
            });
          }
          return drive.media(parsed.pathname, request.headers.get('range'), request.signal, true);
        }
      }
      if(host === 'tweb-media.invalid' || host === 'tweb-cache.invalid') {
        return new Response('Local service worker is not ready', {status: 503});
      }
      return net.fetch(request, {bypassCustomProtocolHandlers: true});
    });
    session.defaultSession.setDownloadPath(storage.paths.downloads);
    const reservedDownloads = new Set();
    // The writer can finish before Chromium commits its temporary file.
    const receipts = new Map();
    const driveDownloads = new Map();
    const activeDriveDownloads = new Map();
    const driveTransferConfig = new Map();
    const pendingDrive = new Map();
    let drivePowerSaveId;
    const setDrivePowerSave = (enabled) => {
      if(enabled) {
        if(drivePowerSaveId == null || !powerSaveBlocker.isStarted(drivePowerSaveId)) {
          drivePowerSaveId = powerSaveBlocker.start('prevent-app-suspension');
        }
      } else if(drivePowerSaveId != null) {
        if(powerSaveBlocker.isStarted(drivePowerSaveId)) powerSaveBlocker.stop(drivePowerSaveId);
        drivePowerSaveId = undefined;
      }
    };
    const resolveDriveDownloadDir = (driveKey, explicitDir) => {
      const configured = (typeof explicitDir === 'string' && explicitDir.trim()) || driveTransferConfig.get(driveKey)?.downloadDir;
      if(typeof configured === 'string' && configured.trim()) {
        try {
          const stat = statSync(configured.trim(), {throwIfNoEntry: false});
          if(stat && stat.isDirectory()) return configured.trim();
        } catch{}
      }
      return storage.paths.downloads;
    };
    const driveDownloadsFile = (key) => path.join(driveDownloadsDir, key + '.downloads.json');
    const readDriveDownloads = (key) => {
      if(driveDownloads.has(key)) return driveDownloads.get(key);
      let rows = [];
      try {
        const raw = JSON.parse(readFileSync(driveDownloadsFile(key), 'utf8'));
        if(Array.isArray(raw)) {
          rows = raw.slice(0, 500).map((entry) => ({
            name: String(entry.name || 'Download'),
            status: entry.status === 2 ? 2 : 3,
            progress: entry.status === 2 ? 100 : Number(entry.progress || 0),
            ...(entry.size > 0 && {size: Number(entry.size)}),
            ...(entry.updated > 0 && {updated: Number(entry.updated)})
          }));
        }
      } catch{}
      driveDownloads.set(key, rows);
      return rows;
    };
    const saveDriveDownloads = (key) => {
      const rows = driveDownloads.get(key) || [];
      try {
        mkdirSync(driveDownloadsDir, {recursive: true});
        writeFileSync(driveDownloadsFile(key), JSON.stringify(rows.slice(0, 500)));
      } catch{}
    };
    const removeDriveDownloads = (key) => {
      driveDownloads.delete(key);
      try {
        unlinkSync(driveDownloadsFile(key));
      } catch{}
    };
    const handleWillDownload = (event, item) => {
      try {
        const url = item.getURL();
        const address = item.getURLChain().find((address) => pendingDrive.has(address));
        const pendingItem = pendingDrive.get(address)?.shift();
        const targetDir = pendingItem ? resolveDriveDownloadDir(pendingItem.key, pendingItem.dir) : storage.paths.downloads;
        const file = downloadPath(targetDir, item.getFilename(), reservedDownloads);
        reservedDownloads.add(file.toLowerCase());
        item.setSavePath(file);
        if(pendingItem) {
          const {key: driveKey, record} = pendingItem;
          if(!pendingDrive.get(address).length) pendingDrive.delete(address);
          activeDriveDownloads.set(record, item);
          record.canControl = true;
          let sampleTime = Date.now(), previous = 0;
          const update = () => {
            const now = Date.now();
            record.position = item.getReceivedBytes();
            if(now - sampleTime >= 500) {
              record.speed = Math.max(0, Math.round((record.position - previous) * 1000 / (now - sampleTime)));
              previous = record.position;
              sampleTime = now;
            }
            record.size = item.getTotalBytes();
            record.progress = record.size > 0 ? Math.floor(item.getReceivedBytes() * 100 / record.size) : 0;
          };
          update();
          item.on('updated', update);
          item.once('done', (_, state) => {
            activeDriveDownloads.delete(record);
            record.canControl = false;
            record.speed = 0;
            record.status = state === 'completed' ? 2 : state === 'cancelled' ? 4 : 3;
            if(record.status === 2) record.progress = 100;
            saveDriveDownloads(driveKey);
          });
        }
        const key = url.match(/\/d\/(\d+)$/)?.[1] || url;
        let finish;
        const receipt = new Promise((resolve) => finish = resolve);
        receipts.set(key, receipt);
        item.once('done', (_, status) => {
          reservedDownloads.delete(file.toLowerCase());
          const info = status === 'completed' && statSync(file, {throwIfNoEntry: false});
          finish(info && {name: path.basename(file), size: info.size});
          setTimeout(() => {
            if(receipts.get(key) === receipt) receipts.delete(key);
          }, 60000).unref();
        });
      } catch(error) {
        event.preventDefault();
        dialog.showErrorBox('无法保存下载', error.message);
      }
    };
    session.defaultSession.on('will-download', handleWillDownload);
    driveSession.on('will-download', handleWillDownload);
    session.defaultSession.on('file-system-access-restricted', (_event, _details, callback) => callback('deny'));
    const allowedPermissions = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write']);
    const folders = downloadFolders();
    const fromApp = (event) => mainWindow && event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame && isAppUrl(event.senderFrame.url);
    ipcMain.handle('guangya', async(event, key, args, bytes) => {
      if(!fromApp(event)) return {error: 'Invalid'};
      if(args.op === 'chooseDownloadDir') {
        const defaultPath = resolveDriveDownloadDir(key);
        const focused = BrowserWindow.getFocusedWindow();
        const dialogParent = focused && !focused.isDestroyed() ? focused : mainWindow;
        const chosen = await dialog.showOpenDialog(dialogParent, {
          properties: ['openDirectory', 'createDirectory'],
          defaultPath
        });
        if(chosen.canceled || !chosen.filePaths?.[0]) return {};
        const dir = chosen.filePaths[0];
        driveTransferConfig.set(key, {...driveTransferConfig.get(key), downloadDir: dir});
        return {dir};
      }
      if(args.op === 'setTransferConfig') {
        const cfg = args.config && typeof args.config === 'object' ? args.config : {};
        driveTransferConfig.set(key, {
          downloadDir: typeof cfg.downloadDir === 'string' ? cfg.downloadDir : '',
          useDefaultDownloadDir: !!cfg.useDefaultDownloadDir,
          maxUploadTasks: Number(cfg.maxUploadTasks) || 8,
          maxDownloadTasks: Number(cfg.maxDownloadTasks) || 8,
          downloadSpeedLimitEnabled: !!cfg.downloadSpeedLimitEnabled,
          downloadSpeedLimitKBps: Number(cfg.downloadSpeedLimitKBps) || 0,
          downloadBufferMB: Number(cfg.downloadBufferMB) || 512,
          preventSleepDuringTransfer: cfg.preventSleepDuringTransfer !== false
        });
        driveProxyReady = applyDriveProxy(cfg, true);
        await driveProxyReady;
        return {};
      }
      if(args.op === 'setPowerSave') {
        setDrivePowerSave(!!args.active);
        return {};
      }
      if(args.op === 'controlDownloads') {
        const rows = readDriveDownloads(key);
        for(const record of rows) {
          if(args.ids && !args.ids.includes(record.id)) continue;
          const item = activeDriveDownloads.get(record);
          if(!item) continue;
          if(args.control === 'pause' && record.status === 1) {
            item.pause();
            record.status = item.isPaused() ? 0 : 1;
            record.speed = 0;
          } else if(args.control === 'resume' && record.status === 0 && item.canResume()) {
            item.resume();
            record.status = item.isPaused() ? 0 : 1;
          } else if(args.control === 'cancel') item.cancel();
        }
        return {items: rows};
      }
      if(args.op === 'downloads' || args.op === 'clearDownloads') {
        const rows = readDriveDownloads(key);
        if(args.op === 'clearDownloads') {
          driveDownloads.set(key, rows.filter(row => row.status === 1 || row.status === 0 || (row.status === 2) !== !!args.completed));
          saveDriveDownloads(key);
        }
        return {items: driveDownloads.get(key) || []};
      }
      const result = await drive(key, args, bytes);
      if(args.op === 'logout' || result.error === 'Expired') {
        transferActivity(false);
        removeDriveDownloads(key);
        driveTransferConfig.delete(key);
        setDrivePowerSave(false);
      }
      if(args.op === 'download' && result.url && fromApp(event)) {
        if(!args.vault && !args.ref) {
          const record = {id: require('node:crypto').randomUUID(), name: args.name || 'Download', status: 1, progress: 0, updated: Math.floor(Date.now() / 1000)};
          const existing = readDriveDownloads(key);
          driveDownloads.set(key, [record, ...existing].slice(0, 500));
          saveDriveDownloads(key);
          const address = result.url;
          const queue = pendingDrive.get(address) || [];
          const entry = {key, record, dir: typeof args.dir === 'string' ? args.dir : undefined};
          pendingDrive.set(address, queue);
          queue.push(entry);
          setTimeout(() => {
            const index = queue.indexOf(entry);
            if(index < 0) return;
            record.status = 3;
            saveDriveDownloads(key);
            queue.splice(index, 1);
            if(!queue.length) pendingDrive.delete(address);
          }, 60000).unref();
        }
        await driveProxyReady;
        driveSession.downloadURL(result.url);
        return {};
      }
      return result;
    });
    ipcMain.handle('download-saved', async(event, key) => {
      if(!fromApp(event) || typeof key !== 'string') return;
      // Tiny cached blobs may still be entering will-download.
      for(let i = 0; i < 50 && !receipts.has(key); ++i) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return receipts.get(key);
    });
    ipcMain.handle('download-show', async(event, name, size, directory, open) => {
      if(!fromApp(event)) return false;
      if(directory && (typeof directory !== 'string' || !folders.allows({filePath: directory, isDirectory: true}))) return false;
      const file = savedMedia(directory || storage.paths.downloads, name, size, open);
      if(!file) return false;
      if(open) return !(await shell.openPath(file));
      shell.showItemInFolder(file);
      return true;
    });
    ipcMain.handle('download-paths', (event) => fromApp(event) && ({
      destination: storage.paths.downloads,
      cache: path.join(storage.paths.userData, 'Service Worker', 'CacheStorage')
    }));
    ipcMain.handle('download-selected', (event, name) => fromApp(event) && folders.selected(name));
    ipcMain.handle('media-viewer-focus-main', (event) => {
      if(!fromApp(event) || !mainWindow || mainWindow.isDestroyed()) return;
      if(mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    });
    ipcMain.handle('cloud-drive-focus', (event, frameName) => {
      if(!fromApp(event) || !isCloudDriveFrameName(frameName)) return false;
      const win = cloudDriveWindows.get(frameName);
      if(!win || win.isDestroyed()) return false;
      if(win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return true;
    });
    ipcMain.handle('cloud-drive-titlebar-theme', (event, frameName, dark) => {
      if(!fromApp(event) || !isCloudDriveFrameName(frameName)) return false;
      const win = cloudDriveWindows.get(frameName);
      if(!win || win.isDestroyed()) return false;
      const isDark = !!dark;
      try {
        win.setBackgroundColor(isDark ? '#212121' : '#f5f6f7');
        if(supportsTitleBarOverlay && typeof win.setTitleBarOverlay === 'function') {
          win.setTitleBarOverlay(cloudDriveTitleBarOverlay(isDark));
        }
      } catch{}
      return true;
    });
    ipcMain.handle('download-exists', (event, name, size) =>
      !!fromApp(event) && alreadyDownloaded(storage.paths.downloads, name, size));
    const mediaViewerPermissions = new Set(['fullscreen', 'clipboard-sanitized-write']);
    const cloudDrivePermissions = new Set(['fullscreen', 'clipboard-sanitized-write', 'clipboard-read']);
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if(isMediaViewerContents(webContents)) {
        return mediaViewerPermissions.has(permission);
      }
      if(isCloudDriveContents(webContents)) {
        return cloudDrivePermissions.has(permission);
      }
      if(permission === 'fileSystem') {
        return !!mainWindow && (!webContents || webContents === mainWindow.webContents) &&
          isAppUrl(requestingOrigin) && folders.allows(details);
      }
      return webContents === mainWindow?.webContents && isAppUrl(requestingOrigin) && allowedPermissions.has(permission);
    });
    session.defaultSession.setPermissionRequestHandler(async(webContents, permission, callback, details) => {
      if(isMediaViewerContents(webContents)) {
        callback(details.isMainFrame && mediaViewerPermissions.has(permission));
        return;
      }
      if(isCloudDriveContents(webContents)) {
        callback(details.isMainFrame && cloudDrivePermissions.has(permission));
        return;
      }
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
    dialog.showErrorBox('tgwebk 启动失败', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => {
    if(process.platform !== 'darwin') app.quit();
  });
}
