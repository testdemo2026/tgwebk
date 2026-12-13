const {contextBridge, ipcRenderer} = require('electron');

if(process.isMainFrame) {
  contextBridge.exposeInMainWorld('guangya', (key, args, bytes) => ipcRenderer.invoke('guangya', key, args, bytes));
  contextBridge.exposeInMainWorld('desktopDownloads', {
    saved: (key) => ipcRenderer.invoke('download-saved', key),
    show: (name, size, directory, open) => ipcRenderer.invoke('download-show', name, size, directory, open),
    paths: () => ipcRenderer.invoke('download-paths'),
    selected: (name) => ipcRenderer.invoke('download-selected', name),
    exists: (name, size) => ipcRenderer.invoke('download-exists', name, size)
  });
}
