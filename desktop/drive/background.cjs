const {app, Tray, Menu} = require('electron');
const path = require('node:path');

function attachTransferBackground(win) {
  let active = false;
  let quitting = false;
  let tray;
  const beforeQuit = () => { quitting = true; };
  const show = () => {
    if(win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  app.on('before-quit', beforeQuit);
  win.on('closed', () => {
    app.off('before-quit', beforeQuit);
    tray?.destroy();
  });
  win.on('close', event => {
    if(!active || quitting) return;
    if(!tray) {
      tray = new Tray(path.join(__dirname, '../assets/icon.ico'));
      tray.setToolTip('tgwebk · 光鸭云盘');
      tray.on('click', show);
      tray.setContextMenu(Menu.buildFromTemplate([
        {label: '打开 tgwebk', click: show},
        {label: '退出并保留传输进度', click: () => app.quit()}
      ]));
    }
    event.preventDefault();
    win.hide();
  });
  return value => {
    if(active === value || win.isDestroyed()) return;
    active = value;
    win.webContents.setBackgroundThrottling(!active);
  };
}

module.exports = {attachTransferBackground};
