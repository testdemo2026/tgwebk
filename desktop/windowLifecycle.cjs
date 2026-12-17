function configureWindowClose(window, dialog) {
  let requestedClose = false;
  window.on('close', event => { requestedClose = !event?.defaultPrevented; });
  window.webContents.on('will-prevent-unload', (event) => {
    if(!requestedClose) return;
    requestedClose = false;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question',
      title: '退出 tgwebk',
      message: '是否退出程序？',
      detail: '退出会停止正在播放的媒体或通话，尚未完成的操作可能中断。',
      buttons: ['退出', '继续使用'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    // Electron uses preventDefault here to allow the unload, not to cancel it.
    if(choice === 0) event.preventDefault();
  });
}

module.exports = configureWindowClose;
