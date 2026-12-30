const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('siteLoginToolbar', {
  action: (name) => ipcRenderer.send('ytdlp-site-login-action', name),
  onState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('ytdlp-site-login-state', handler);
    return () => ipcRenderer.removeListener('ytdlp-site-login-state', handler);
  }
});
