const {contextBridge, ipcRenderer} = require('electron');

if(process.isMainFrame) {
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
}
