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
    saved: (key) => ipcRenderer.invoke('download-saved', key),
    show: (name, size, directory, open) => ipcRenderer.invoke('download-show', name, size, directory, open),
    paths: () => ipcRenderer.invoke('download-paths'),
    selected: (name) => ipcRenderer.invoke('download-selected', name),
    exists: (name, size) => ipcRenderer.invoke('download-exists', name, size)
  });
}
