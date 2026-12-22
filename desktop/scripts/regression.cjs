const {createRequire} = require('node:module');
const {readFileSync, writeFileSync, mkdirSync, rmSync, cpSync} = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const rootRequire = createRequire(path.resolve(__dirname, '../../package.json'));
const {_electron} = rootRequire('@playwright/test');
const {transformSync} = rootRequire('esbuild');

const desktop = path.resolve(__dirname, '..');
const fixtures = path.join(desktop, 'web/__desktop_regression__');
const helper = transformSync(readFileSync(path.join(desktop, 'cacheKey.ts'), 'utf8'), {
  loader: 'ts', format: 'iife', globalName: 'desktopCache'
}).code;
const mediaHelper = transformSync(readFileSync(path.join(desktop, 'mediaUrl.ts'), 'utf8'), {
  loader: 'ts', format: 'iife', globalName: 'desktopMedia'
}).code;
const cacheCheck = `async function checkCache() {
  const cache = await caches.open('desktop-regression');
  const key = desktopCache.cacheKey('/desktop-regression');
  await cache.put(key, new Response('cache-ok'));
  return (await cache.match(key)).text();
}`;

(async() => {
  mkdirSync(fixtures, {recursive: true});
  cpSync(path.join(desktop, 'tests/fixtures/stream.mp4'), path.join(fixtures, 'clip.mp4'));
  writeFileSync(path.join(fixtures, 'index.html'), '<!doctype html><button id="play">Play</button><video muted></video>');
  writeFileSync(path.join(fixtures, 'worker.js'), helper + cacheCheck + '\ncheckCache().then(value => postMessage(value));');
  writeFileSync(path.join(fixtures, 'shared.js'), helper + cacheCheck + '\nonconnect = event => checkCache().then(value => event.ports[0].postMessage(value));');
  writeFileSync(path.join(fixtures, 'sw.js'), helper + cacheCheck + `
    self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
    self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', event => {
      if(new URL(event.request.url).pathname !== '/stream/desktop-regression') return;
      event.respondWith((async() => {
        const cacheResult = await checkCache();
        const bytes = await (await fetch('./clip.mp4')).arrayBuffer();
        const match = /bytes=(\\d+)-(\\d*)/.exec(event.request.headers.get('range') || '');
        const start = match ? Number(match[1]) : 0;
        const end = Math.min(bytes.byteLength - 1, start + 65535, match?.[2] ? Number(match[2]) : Infinity);
        const client = await self.clients.get(event.clientId);
        client?.postMessage({range: !!match, start, end, cacheResult});
        if(start >= bytes.byteLength) return new Response(null, {status: 416, headers: {'Content-Range': 'bytes */' + bytes.byteLength}});
        return new Response(bytes.slice(start, end + 1), {status: 206, headers: {
          'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.byteLength
        }});
      })());
    });
  `);
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = await _electron.launch({executablePath: require('electron'), args: [desktop], env});
  try {
    const page = await require('./app-page.cjs')(electron);
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => {}); });
    // firstWindow may still point at about:blank while main.cjs starts the initial navigation.
    await page.waitForURL('tweb://app/', {waitUntil: 'domcontentloaded'});
    await page.goto('tweb://app/__desktop_regression__/index.html');
    await page.addScriptTag({content: helper + mediaHelper + cacheCheck});
    assert.equal(await electron.evaluate(async({net}) => (await net.fetch('https://tweb-media.invalid/no-worker')).status), 503);
    assert.equal(await page.evaluate(() => checkCache()), 'cache-ok');
    const realms = await page.evaluate(async() => {
      const dedicated = new Promise(resolve => {
        const worker = new Worker('./worker.js');
        worker.onmessage = event => { worker.terminate(); resolve(event.data); };
      });
      const shared = new Promise(resolve => {
        const worker = new SharedWorker('./shared.js');
        worker.port.onmessage = event => { worker.port.close(); resolve(event.data); };
      });
      return Promise.all([dedicated, shared]);
    });
    assert.deepEqual(realms, ['cache-ok', 'cache-ok']);
    await page.evaluate(async() => {
      const registration = await navigator.serviceWorker.register('./sw.js', {scope: './'});
      if(!registration.active) await new Promise(resolve => {
        const worker = registration.installing || registration.waiting;
        worker.addEventListener('statechange', () => { if(worker.state === 'activated') resolve(); });
      });
      if(!navigator.serviceWorker.controller?.scriptURL.endsWith('/__desktop_regression__/sw.js')) {
        await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, {once: true}));
      }
      window.mediaRequests = [];
      navigator.serviceWorker.addEventListener('message', event => window.mediaRequests.push(event.data));
      document.querySelector('#play').onclick = () => {
        const video = document.querySelector('video');
        video.src = desktopMedia.mediaUrl('/stream/desktop-regression');
        video.play();
      };
    });
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('video').currentTime > 2, null, {timeout: 15000});
    const samples = [];
    for(let index = 0; index < 6; ++index) {
      await page.waitForTimeout(400);
      samples.push(await page.locator('video').evaluate(video => video.currentTime));
    }
    for(let index = 1; index < samples.length; ++index) assert.ok(samples[index] >= samples[index - 1], 'Playback jumped backwards');
    await page.locator('video').evaluate(video => { video.currentTime = 8; });
    await page.waitForFunction(() => document.querySelector('video').currentTime > 9, null, {timeout: 15000}).catch(async(error) => {
      console.log('Seek failure:', await page.locator('video').evaluate(video => ({
        currentTime: video.currentTime, duration: video.duration, paused: video.paused, seeking: video.seeking,
        readyState: video.readyState, error: video.error?.message,
        seekable: Array.from({length: video.seekable.length}, (_, i) => [video.seekable.start(i), video.seekable.end(i)]),
        requests: window.mediaRequests
      })));
      throw error;
    });
    const requests = await page.evaluate(() => window.mediaRequests);
    assert.ok(requests.length > 1 && requests.every(request => request.range && request.cacheResult === 'cache-ok'));
    await page.evaluate(() => { window.onbeforeunload = event => { event.preventDefault(); event.returnValue = ''; }; });
    await electron.evaluate(({BrowserWindow, dialog}) => {
      globalThis.closePrompts = 0;
      dialog.showMessageBoxSync = () => ++globalThis.closePrompts === 1 ? 1 : 0;
      BrowserWindow.getAllWindows()[0].close();
    });
    await page.waitForTimeout(200);
    assert.equal(await electron.evaluate(() => globalThis.closePrompts), 1);
    assert.equal(page.isClosed(), false);
    const closed = electron.waitForEvent('close', {timeout: 10000});
    await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].close());
    await closed;
    console.log(JSON.stringify({cacheRealms: ['page', 'worker', 'shared-worker', 'service-worker'], samples, rangeRequests: requests.length, seekPast9Seconds: true, closeCancelThenConfirm: true}));
  } finally {
    await electron.close().catch(() => {});
    rmSync(fixtures, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
