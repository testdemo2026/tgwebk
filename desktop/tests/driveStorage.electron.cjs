// Executed by driveStorage.test.cjs in fresh Electron processes, using only fixtures.
const {app, safeStorage, BrowserWindow, protocol} = require('electron');
const assert = require('node:assert/strict');
const {readFile, readdir} = require('node:fs/promises');
const path = require('node:path');
const {createDriveStorage} = require('../drive/storage.cjs');
const {createBridge} = require('../drive/bridge.cjs');

const [directory, key, phase] = process.argv.slice(-3);
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.disableHardwareAcceleration();
if(phase === 'media') protocol.registerSchemesAsPrivileged([{
  scheme: 'tweb', privileges: {standard: true, secure: true, supportFetchAPI: true, stream: true}
}]);

async function checkMedia() {
  const {createMedia} = require('../drive/media.cjs');
  const bytes = await readFile(path.join(__dirname, 'fixtures/stream.mp4'));
  const ranges = [];
  const media = createMedia(async(url, {headers}) => {
    ranges.push(headers.range);
    const match = /^bytes=(\d+)-(\d*)$/.exec(headers.range || '');
    const start = match ? Number(match[1]) : 0;
    const requestedEnd = match?.[2] ? Number(match[2]) : bytes.length - 1;
    const end = Math.min(bytes.length - 1, requestedEnd, start + 32767);
    return new Response(bytes.subarray(start, end + 1), {
      status: 206,
      headers: {
        'accept-ranges': 'bytes', 'content-type': 'video/mp4', 'content-length': String(end - start + 1),
        'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length
      }
    });
  });
  const src = media.register(key, 'https://fixture.example/movie', 'video');
  protocol.handle('tweb', (request) => {
    const pathname = new URL(request.url).pathname;
    if(pathname === '/') return new Response('<video muted src="https://tweb-media.invalid' + src + '"></video>', {
      headers: {'content-type': 'text/html', 'content-security-policy': 'media-src \'self\' https://tweb-media.invalid data: blob:'}
    });
    return media.serve(pathname, request.headers.get('range'), request.signal);
  });
  protocol.handle('https', (request) => {
    const parsed = new URL(request.url);
    if(parsed.hostname === 'tweb-media.invalid') {
      return media.serve(parsed.pathname, request.headers.get('range'), request.signal, true);
    }
    return new Response(null, {status: 503});
  });
  const win = new BrowserWindow({show: false, webPreferences: {sandbox: true}});
  await win.loadURL('tweb://app/');
  const time = await win.webContents.executeJavaScript(`
    (async() => {
      const video = document.querySelector('video');
      video.muted = true;
      await video.play();
      return new Promise((resolve) => {
        video.onseeked = () => resolve(video.currentTime);
        video.currentTime = 8;
      });
    })()
  `);
  assert.ok(time >= 8);
  assert.ok(ranges.some((range) => range?.startsWith('bytes=')));
  win.destroy();
}

app.whenReady().then(async() => {
  if(phase === 'media') {
    await checkMedia();
    app.exit(0);
    return;
  }
  const storage = createDriveStorage(directory, safeStorage);
  const request = async(url) => {
    switch(new URL(url).pathname) {
      case '/v1/auth/device/code':
        return Response.json({device_code: 'fixture', verification_uri_complete: 'https://example.org/'});
      case '/v1/auth/token':
        return Response.json({access_token: 'fixture-access', refresh_token: 'fixture-refresh'});
      default: throw new Error('Unexpected request');
    }
  };
  const invoke = createBridge(request, storage);
  if(phase === 'save') {
    await invoke(key, {op: 'qrStart'});
    assert.deepEqual(await invoke(key, {op: 'qrPoll'}), {signedIn: true});
    const bytes = await readFile(path.join(directory, 'Guangya', key + '.bin'));
    assert.ok(bytes.length > 0 && !bytes.includes('fixture'));
  } else {
    assert.deepEqual(await invoke(key, {op: 'status'}), {signedIn: true});
    assert.deepEqual(await invoke(key, {op: 'logout'}), {});
    assert.deepEqual(await readdir(path.join(directory, 'Guangya')), []);
  }
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
