const {contextBridge, ipcRenderer} = require('electron');

if(process.isMainFrame) {
  if(process.argv.includes('--verify-portable-login')) {
    contextBridge.exposeInMainWorld('reportPortableLogin', (ok) => ipcRenderer.send('portable-login-result', ok === true));
  }
  contextBridge.exposeInMainWorld('guangya', (key, args, bytes) => ipcRenderer.invoke('guangya', key, args, bytes));
  contextBridge.exposeInMainWorld('desktopMediaViewer', {
    enabled: true,
    focusMain: () => ipcRenderer.invoke('media-viewer-focus-main')
  });
  contextBridge.exposeInMainWorld('desktopCloudDrive', {
    enabled: true,
    titleBarOverlay: process.platform === 'win32' || process.platform === 'linux',
    focus: (frameName) => ipcRenderer.invoke('cloud-drive-focus', frameName),
    setTitleBarTheme: (frameName, dark) => ipcRenderer.invoke('cloud-drive-titlebar-theme', frameName, !!dark)
  });
  contextBridge.exposeInMainWorld('desktopDownloads', {
    storage: (action, category) => ipcRenderer.invoke('portable-storage', action, category),
    saved: (key) => ipcRenderer.invoke('download-saved', key),
    show: (name, size, directory, open) => ipcRenderer.invoke('download-show', name, size, directory, open),
    paths: () => ipcRenderer.invoke('download-paths'),
    selected: (name) => ipcRenderer.invoke('download-selected', name),
    folder: (account, dir, mode) => ipcRenderer.invoke('download-folder', account, dir, mode),
    target: (key, dir) => ipcRenderer.invoke('download-target', key, dir),
    exists: (name, size, dir) => ipcRenderer.invoke('download-exists', name, size, dir)
  });
  contextBridge.exposeInMainWorld('desktopYtDlp', {
    status: () => ipcRenderer.invoke('ytdlp', 'status', {}),
    inspect: (options) => ipcRenderer.invoke('ytdlp', 'inspect', {options}),
    download: (options) => ipcRenderer.invoke('ytdlp', 'download', {options}),
    transfer: (id, command) => ipcRenderer.invoke('ytdlp', 'transfer', {id, command}),
    list: () => ipcRenderer.invoke('ytdlp', 'list', {}),
    cancel: (id) => ipcRenderer.invoke('ytdlp', 'cancel', {id}),
    retry: (id) => ipcRenderer.invoke('ytdlp', 'retry', {id}),
    remove: (id) => ipcRenderer.invoke('ytdlp', 'remove', {id}),
    clear: (scope, account) => ipcRenderer.invoke('ytdlp', 'clear', {scope, account}),
    pickDir: (currentDir) => ipcRenderer.invoke('ytdlp', 'pickDir', {currentDir}),
    openFile: (id, showInFolder) => ipcRenderer.invoke('ytdlp', 'openFile', {id, showInFolder: !!showInFolder}),
    getConfig: () => ipcRenderer.invoke('ytdlp', 'getConfig', {}),
    setConfig: (patch) => ipcRenderer.invoke('ytdlp', 'setConfig', {patch}),
    listSites: () => ipcRenderer.invoke('ytdlp', 'listSites', {}),
    loginSite: (siteId) => ipcRenderer.invoke('ytdlp', 'loginSite', {siteId}),
    importSiteCookies: (siteId, cookiesText) => ipcRenderer.invoke('ytdlp', 'importSiteCookies', {siteId, cookiesText}),
    logoutSite: (siteId) => ipcRenderer.invoke('ytdlp', 'logoutSite', {siteId}),
    setSiteEnabled: (siteId, enabled) => ipcRenderer.invoke('ytdlp', 'setSiteEnabled', {siteId, enabled: !!enabled}),
    addCustomSite: (payload) => ipcRenderer.invoke('ytdlp', 'addCustomSite', payload || {}),
    removeCustomSite: (siteId) => ipcRenderer.invoke('ytdlp', 'removeCustomSite', {siteId}),
    clearCache: () => ipcRenderer.invoke('ytdlp', 'clearCache', {})
  });
}
