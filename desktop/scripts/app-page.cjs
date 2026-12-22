// Profile bootstrap uses a WebContentsView before the visible BrowserWindow.
module.exports = async function appPage(app) {
  for(let retry = 0; retry < 300; retry++) {
    const page = app.windows().find(candidate => candidate.url() === 'tweb://app/');
    if(page) return page;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Main page did not open: ' + app.windows().map(page => page.url()).join(', '));
};
