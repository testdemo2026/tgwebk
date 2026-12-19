const {createRequire} = require('node:module');
const path = require('node:path');
const rootRequire = createRequire(path.resolve(__dirname, '../../package.json'));
const {_electron} = rootRequire('@playwright/test');
const assert = require('node:assert/strict');
const {mkdirSync, readFileSync} = require('node:fs');

(async() => {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.argv.includes('--packaged');
  const folder = process.argv.includes('--folder');
  const folderRoot = path.resolve(__dirname, `../release/tgwebk-${require('../package.json').version}-Portable`);
  const electron = await _electron.launch({
    executablePath: folder ? path.join(folderRoot, 'tgwebk.exe') : packaged ? path.resolve(__dirname, '../release/win-unpacked/tgwebk.exe') : require('electron'),
    args: packaged || folder ? [] : [path.resolve(__dirname, '..')],
    env
  });
  try {
    const page = await electron.firstWindow();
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
    assert.equal(errors.length, 0, errors.join('\n'));
    if(folder) {
      const storage = await electron.evaluate(({app}) => ({
        paths: Object.fromEntries(['appData', 'userData', 'sessionData', 'temp', 'logs', 'crashDumps', 'downloads'].map((name) => [name, app.getPath(name)])),
        env: Object.fromEntries(['TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA', 'CHROME_LOG_FILE'].map((name) => [name, process.env[name]])),
        cwd: process.cwd()
      }));
      const paths = await page.evaluate(() => window.desktopDownloads.paths());
      assert.equal(paths.destination, storage.paths.downloads);
      assert.equal(paths.cache, path.join(storage.paths.userData, 'Service Worker', 'CacheStorage'));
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
        for(let index = 0; index < 2; ++index) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob(['portable download test']));
          a.download = name;
          await window.desktopDownloads.target(a.href, dir);
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        }
      }, name);
      let downloads = [];
      for(let attempt = 0; attempt < 100; ++attempt) {
        downloads = await electron.evaluate(() => globalThis.smokeDownloads);
        if(downloads.length === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(downloads.length, 2);
      assert.equal(new Set(downloads.map(({file}) => file.toLowerCase())).size, 2);
      for(const download of downloads) {
        assert.equal(download.state, 'completed');
        assert.equal(path.dirname(download.file), selected);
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
