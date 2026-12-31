const {createRequire} = require('node:module');
const path = require('node:path');
const rootRequire = createRequire(path.resolve(__dirname, '../../package.json'));
const {_electron} = rootRequire('@playwright/test');
const assert = require('node:assert/strict');
const {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync} = require('node:fs');

(async() => {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.argv.includes('--packaged');
  const folder = process.argv.includes('--folder');
  const source = process.env.TWEB_SMOKE_FOLDER || path.resolve(__dirname, `../release/tgwebk-${require('../package.json').version}-Portable`);
  const folderRoot = folder ? mkdtempSync(path.join(require('node:os').tmpdir(), 'tgwebk-smoke-')) : source;
  if(folder) {
    // The release folder must remain pristine for migration. Never run smoke on a real profile.
    process.once('exit', () => rmSync(folderRoot, {recursive: true, force: true}));
    cpSync(source, folderRoot, {recursive: true, filter(file) {
      const info = lstatSync(file);
      if(info.isSymbolicLink() || (info.isDirectory() && file !== source &&
        !['locales', 'resources'].includes(path.relative(source, file).split(path.sep)[0]))) {
        throw Error('Smoke requires a clean portable build');
      }
      return true;
    }});
  }
  const electron = await _electron.launch({
    executablePath: folder ? path.join(folderRoot, 'tgwebk.exe') : packaged ? path.resolve(__dirname, '../release/win-unpacked/tgwebk.exe') : require('electron'),
    args: packaged || folder ? [] : [path.resolve(__dirname, '..')],
    env
  });
  try {
    const page = await require('./app-page.cjs')(electron);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForLoadState('domcontentloaded');
    await page.locator('input, .input-field, canvas').first().waitFor({timeout: 90000});
    const status = await page.evaluate(async() => ({
      url: location.href,
      secure: isSecureContext,
      node: typeof process,
      worker: typeof SharedWorker,
      serviceWorker: !!(await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 15000))
      ])),
      assets: (await fetch('/assets/img/android-chrome-144x144.png')).status
    }));
    assert.equal(status.secure, true);
    assert.equal(status.node, 'undefined');
    assert.equal(status.worker, 'function');
    assert.equal(status.serviceWorker, true);
    assert.equal(status.assets, 200);
    // Exercise assets that are looked up dynamically, including reads inside app.asar.
    const media = await page.evaluate(async() => {
      async function asset(name) {
        const response = await fetch('/' + name);
        if(!response.ok) throw new Error(name + ': ' + response.status);
        return response;
      }
      const images = ['emoji/1f600.png', 'pattern.svg', 'qr/input_smile.webp', 'stars_pay@2x.png', 'visa.svg'];
      for(const file of images) {
        const img = new Image();
        img.src = '/assets/img/' + file;
        await img.decode();
      }
      const face = await new FontFace('DesktopSmoke', 'url(/assets/fonts/tgico.ttf)').load();
      const audio = new OfflineAudioContext(1, 44100, 44100);
      const sound = await audio.decodeAudioData(await (await asset('assets/audio/notification.mp3')).arrayBuffer());
      const animation = await (await asset('assets/tgs/StarReactionEffect2.json')).json();
      const decoder = await (await asset('decoderWorker.min.wasm')).arrayBuffer();
      await asset('embed.html');
      await asset('version');
      return {
        images: images.length, font: face.status, audio: sound.duration > 0,
        animation: animation.layers.length > 0, decoder: WebAssembly.validate(decoder),
        oldPage: (await fetch('/snapshot.html')).status
      };
    });
    assert.deepEqual(media, {images: 5, font: 'loaded', audio: true, animation: true, decoder: true, oldPage: 404});
    console.log(JSON.stringify(media));
    assert.equal(errors.length, 0, errors.join('\n'));
    if(folder) {
      const storage = await electron.evaluate(({app, session}) => ({
        paths: Object.fromEntries(['home', 'desktop', 'appData', 'userData', 'sessionData', 'temp', 'logs', 'crashDumps', 'downloads'].map((name) => [name, app.getPath(name)])),
        env: Object.fromEntries(['TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA', 'CHROME_LOG_FILE', 'ELECTRON_LOG_FILE', 'HOME', 'USERPROFILE'].map((name) => [name, process.env[name]])),
        profile: process.env.HOMEDRIVE + process.env.HOMEPATH,
        sessionPath: session.defaultSession.storagePath,
        drivePath: session.fromPartition('guangya-drive').storagePath,
        switches: Object.fromEntries(['user-data-dir', 'disk-cache-dir', 'log-file', 'crash-dumps-dir'].map((name) => [
          name, app.commandLine.getSwitchValue(name)
        ])),
        cwd: process.cwd()
      }));
      assert.equal(storage.profile, storage.paths.home);
      assert.equal(storage.paths.desktop, path.join(storage.paths.home, 'Desktop'));
      assert.ok(existsSync(storage.paths.desktop));
      assert.equal(storage.paths.userData, path.join(folderRoot, 'Data'));
      assert.equal(storage.paths.sessionData, path.join(folderRoot, 'Data', 'Chromium'));
      assert.equal(storage.sessionPath, storage.paths.sessionData);
      assert.equal(storage.drivePath, null);
      assert.equal(storage.switches['user-data-dir'], storage.paths.sessionData);
      assert.equal(storage.switches['disk-cache-dir'], path.join(folderRoot, 'Cache', 'Chromium', 'HTTP'));
      assert.equal(storage.switches['log-file'], storage.env.CHROME_LOG_FILE);
      assert.equal(storage.switches['crash-dumps-dir'], storage.paths.crashDumps);
      const login = path.join(folderRoot, 'Login');
      assert.equal(realpathSync(path.join(storage.paths.sessionData, 'Local Storage')), path.join(login, 'Telegram', 'Local Storage'));
      const state = path.join(login, 'Guangya', 'Local State');
      for(let attempt = 0; attempt < 180 && !existsSync(state); ++attempt) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok(existsSync(state), 'Guangya profile state missing on first launch');
      const paths = await page.evaluate(() => window.desktopDownloads.paths());
      assert.equal(paths.destination, storage.paths.downloads);
      for(const direction of ['ToCloud', 'ToTelegram']) {
        assert.ok(existsSync(path.join(folderRoot, 'Transfers', direction)));
      }
      assert.equal(paths.cache, path.join(folderRoot, 'Cache', 'Telegram'));
      assert.equal(path.join(folderRoot, 'Cache', 'Chromium', 'Assets'), realpathSync(path.join(storage.paths.sessionData, 'Service Worker', 'CacheStorage')));
      for(const value of [...Object.values(storage.paths), ...Object.values(storage.env), storage.cwd]) {
        const relative = path.relative(folderRoot, value);
        assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative), `Outside portable folder: ${value}`);
      }
      await electron.evaluate(({session}) => {
        globalThis.smokeDownloads = [];
        session.defaultSession.on('will-download', (_event, item) => {
          item.once('done', (_event, state) => globalThis.smokeDownloads.push({file: item.getSavePath(), state}));
        });
      });
      // Exercise the native IPC and real Chromium writes without a human
      // choosing folders or granting access outside this fresh test build.
      const selected = path.join(folderRoot, 'Downloads', 'selected');
      mkdirSync(selected, {recursive: true});
      await electron.evaluate(({dialog}, selected) => {
        dialog.showOpenDialog = async() => ({canceled: false, filePaths: [selected]});
      }, selected);
      const name = `portable-smoke-${Date.now()}.txt`;
      await page.evaluate(async(name) => {
        const dir = await window.desktopDownloads.folder('smoke', '', 'once');
        for(let index = 0; index < 3; ++index) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob(['portable download test']));
          a.download = name;
          // One unconfigured download must still go to the portable Downloads folder.
          if(index) await window.desktopDownloads.target(a.href, dir);
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        }
      }, name);
      let downloads = [];
      for(let attempt = 0; attempt < 100; ++attempt) {
        downloads = await electron.evaluate(() => globalThis.smokeDownloads);
        if(downloads.length === 3) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(downloads.length, 3);
      assert.equal(new Set(downloads.map(({file}) => file.toLowerCase())).size, 3);
      assert.deepEqual(downloads.map(({file}) => path.dirname(file)).sort(), [storage.paths.downloads, selected, selected].sort());
      for(const download of downloads) {
        assert.equal(download.state, 'completed');
        assert.equal(readFileSync(download.file, 'utf8'), 'portable download test');
      }
      console.log(JSON.stringify({storage, downloads}, null, 2));
    }
    console.log(JSON.stringify(status, null, 2));
    mkdirSync(path.resolve(__dirname, '../release'), {recursive: true});
    await page.screenshot({path: path.resolve(__dirname, '../release/smoke.png')});
  } finally {
    await electron.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
