// Exercise four independent cold starts of the packaged executable. Never launch
// in the given folder or copy any profile from it.
const {join, resolve} = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {_electron} = require('@playwright/test');
const {DatabaseSync} = require('node:sqlite');
const asar = require('@electron/asar');
const appPage = require('./app-page.cjs');
const source = resolve(process.argv[2] || join(__dirname, '../release/win-unpacked'));
const root = fs.mkdtempSync(join(__dirname, '../../tmp/portable-'));
const bundle = join(source, 'resources/app.asar');
const modulePath = asar.listPackage(bundle).map(path => path.replaceAll('\\', '/'))
.filter(path => path.startsWith('/web/objectUrlUtils-') && path.endsWith('.js'))[0].slice(4);
function copy(from, to) {
  if(fs.statSync(from).isFile()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to);
  for(const name of fs.readdirSync(from)) copy(join(from, name), join(to, name));
}
function install(name) {
  const folder = join(root, name);
  fs.mkdirSync(folder);
  for(const item of fs.readdirSync(source, {withFileTypes: true})) {
    if(!['resources', 'locales'].includes(item.name) && !item.isFile()) continue;
    copy(join(source, item.name), join(folder, item.name));
  }
  return folder;
}
const first = install('first');
const second = install('新版 复制');
const env = {...process.env};
delete env.ELECTRON_RUN_AS_NODE;
async function launch(folder, test) {
  const app = await _electron.launch({executablePath: join(folder, 'tgwebk.exe'), env});
  app.process().stderr.on('data', line => {
    if(/Media storage|Media cache|Uncaught|Cannot find module/.test(line)) console.error(String(line));
  });
  try {
    const page = await appPage(app);
    await page.waitForLoadState();
    await page.waitForFunction(() => !!document.body.innerText.trim(), null, {timeout: 20000});
    await page.evaluate(async path => {
      const exports = await import(path);
      const Controller = Object.values(exports).find(value => value?.prototype?.minimalBlockingIterateResponses);
      if(!Controller) throw Error('Cannot find bundled cache controller');
      window.store = name => new Controller(name);
      window.database = (name, version) => new Promise((resolve, reject) => {
        const req = indexedDB.open(name, version);
        req.onupgradeneeded = () => req.result.createObjectStore('preferences');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      window.read = (db, store, key) => new Promise((resolve, reject) => {
        const req = db.transaction(store).objectStore(store).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }, modulePath);
    await test(page, app);
  } finally {
    await app.close();
  }
  const manifest = JSON.parse(fs.readFileSync(join(folder, 'Login/Settings/profile.json')));
  assert.equal(manifest.closed, true);
}

const driveKey = '00000000-0000-4000-8000-000000000001';
const proxy = {proxyMode: 'custom', proxyProtocol: 'http', proxyHost: 'localhost', proxyPort: 16789, proxyUsername: 'fixture'};

async function seed(page) {
  const lang = asar.listPackage(bundle).map(path => path.replaceAll('\\', '/')).find(path => path.startsWith('/web/langPack-') && path.endsWith('.js')).slice(4);
  await page.evaluate(async path => {
    const db = await window.database('tweb-common');
    const i18n = Object.values(await import(path)).find(value => value?.loadLocalLangPack);
    const pack = await i18n.loadLocalLangPack();
    const settings = await window.read(db, 'session', 'settings');
    pack.lang_code = 'zh-hans';
    pack.strings.push({_: 'langPackString', key: 'Login.QR.Title', value: '便携测试 · 扫码登录'});
    await i18n.saveLangPack(pack, true);
    const tx = db.transaction('session', 'readwrite');
    tx.objectStore('session').put({...settings, theme: 'night', cacheTTL: 86400, cacheSize: 345678901}, 'settings');
    const prefs = await window.database('tweb-downloads', 1);
    const pt = prefs.transaction('preferences', 'readwrite');
    pt.objectStore('preferences').put({threads: 16, resume: true, uploadThreads: 8}, '123456');
    pt.objectStore('preferences').put([{name: 'do-not-copy'}], 'history-123456');
    await new Promise((resolve, reject) => { pt.oncomplete = resolve; pt.onabort = reject; });
    localStorage.setItem('parallelDownload_123456', '1');
  }, lang);
  await page.evaluate(([key, options]) => window.guangya(key, {
    op: 'setTransferConfig', config: {...options, proxyPassword: 'portable-fixture-password'}
  }), [driveKey, proxy]);
  // A separate test namespace checks binary storage and lock metadata without
  // introducing an account or impersonating an authenticated user.
  await page.evaluate(async() => {
    const open = indexedDB.open('tweb-common_test', 8);
    open.onupgradeneeded = () => {
      for(const store of ['session', 'localStorage', 'localStorage__encrypted']) open.result.createObjectStore(store);
    };
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction(['session', 'localStorage__encrypted'], 'readwrite');
    tx.objectStore('session').put({passcode: {enabled: true}}, 'settings');
    tx.objectStore('session').put({verificationSalt: new Uint8Array([3, 5, 7])}, 'passcode');
    tx.objectStore('localStorage__encrypted').put(new Uint8Array([1, 9, 3, 4]), 'data');
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
  });
}
async function verify(page) {
  assert.deepEqual(await page.evaluate(async() => {
    const db = await window.database('tweb-common_test');
    const passcode = await window.read(db, 'session', 'passcode');
    const payload = await window.read(db, 'localStorage__encrypted', 'data');
    return [passcode.verificationSalt instanceof Uint8Array, Array.from(passcode.verificationSalt), Array.from(payload)];
  }), [true, [3, 5, 7], [1, 9, 3, 4]]);
  const encrypted = fs.readFileSync(join(second, 'Login/Guangya', driveKey + '.proxy'));
  assert.equal(encrypted.includes('portable-fixture-password'), false);
  await page.evaluate(([key, options]) => window.guangya(key, {
    op: 'setTransferConfig', config: {...options, proxyPassword: '••••••••'}
  }), [driveKey, proxy]);
  assert.ok(encrypted.equals(fs.readFileSync(join(second, 'Login/Guangya', driveKey + '.proxy'))));
  console.log('Binary lock records and encrypted per-account proxy round trip verified');
  const values = await page.evaluate(async() => {
    const db = await window.database('tweb-common');
    const prefs = await window.database('tweb-downloads');
    const settings = await window.read(db, 'session', 'settings');
    return [
      document.documentElement.lang, document.body.innerText.includes('便携测试 · 扫码登录'),
      (await window.read(db, 'session', 'langPack')).lang_code, settings.theme, settings.cacheSize,
      (await window.read(prefs, 'preferences', '123456'))?.threads,
      await window.read(prefs, 'preferences', 'history-123456'), localStorage.getItem('parallelDownload_123456')
    ];
  });
  console.log('Actual language, rendered title, pack, theme, quota, threads, history, switch', values);
  assert.deepEqual(values, ['zh-hans', true, 'zh-hans', 'night', 345678901, 16, undefined, '1']);
}

async function verifyFiles(page, video) {
  const folder = join(second, 'Cache/Telegram');
  const list = () => fs.readdirSync(folder, {recursive: true}).filter(p => p.endsWith('.mp4') && p.includes('Account_777'));
  const originModule = asar.listPackage(bundle).map(p => p.replaceAll('\\', '/')).find(p =>
    p.startsWith('/web/') && p.endsWith('.js') && !p.includes('worker') &&
    asar.extractFile(bundle, p.slice(1)).includes('X-Tweb-Cache') && asar.extractFile(bundle, p.slice(1)).includes('alt_documents'));
  assert.ok(originModule, 'media origin module');
  await page.evaluate(async path => {
    const exports = Object.values(await import(path));
    const register = exports.find(v => typeof v === 'function' && v.toString().includes('alt_documents') &&
      v.toString().includes('getPeer') && v.toString().includes('new Set'));
    if(!register) throw Error('Cannot find bundled messageOrigin');
    window.originFixture = (channel) => register(777, {
      getPeer: () => ({_: 'channel', title: channel ? '每日资讯 News' : '讨论组', pFlags: {broadcast: channel}})
    }, {_: 'message', peerId: channel ? -456 : -123, mid: 88}, {_: 'document', id: '701'});
    window.originFixture(false);
  }, originModule.slice(4));
  // A valid free box pushes the fixture beyond two normal stream boundaries.
  const box = Buffer.alloc(1048576);
  box.writeUInt32BE(box.length);
  box.write('free', 4);
  const movie = Buffer.concat([video, box]);
  const save = async(offset, end, hls = false) => page.evaluate(async([offset, data, size, hls]) => {
    const cache = window.store(hls ? 'cachedHlsStreamChunks' : 'cachedStreamChunks');
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const key = '1-701?offset=' + offset + '&limit=' + bytes.length + '&owner=777&total=' + size;
    await cache.saveFile(key, new Blob([bytes], {type: 'application/octet-stream'}));
  }, [offset, movie.subarray(offset, end).toString('base64'), movie.length, hls]);
  await save(1048576, movie.length, true);
  await save(0, 524288);
  await save(0, 4096, true);
  await save(524288, 1048575);
  assert.equal(list().length, 0, 'one missing byte');
  await save(1048575, 1048576);
  assert.equal(list().length, 1);
  assert.match(list()[0], /Peer_-123.*Local/);
  await page.evaluate(() => window.originFixture(true));
  // Local can disappear during a recursive scan as the second peer gets its hard link.
  let paths;
  for(let attempt = 0; attempt < 100; ++attempt) {
    try {
      paths = list();
      if(paths.length === 2 && paths.some(p => p.includes('SharedPrimary'))) break;
    } catch(error) {
      if(error.code !== 'ENOENT' || attempt === 99) throw error;
    }
    await require('node:timers/promises').setTimeout(50);
  }
  assert.ok(fs.readdirSync(folder, {recursive: true}).every(p => /^[\x20-\x7e]+$/.test(p)));
  console.log('Actual media paths', paths);
  assert.equal(paths.length, 2);
  assert.ok(paths.some(p => /Groups.*Peer_-123.*SharedPrimary/.test(p)));
  assert.ok(paths.some(p => /Channels.*Peer_-456.*HardLinks/.test(p)));
  const stats = paths.map(p => fs.statSync(join(folder, p), {bigint: true}));
  assert.equal(stats[0].ino, stats[1].ino);
  assert.equal(stats[0].dev, stats[1].dev);
  assert.equal(stats[0].nlink, 2n);
  for(const p of paths) assert.ok(fs.readFileSync(join(folder, p)).equals(movie));
  const decoded = await page.evaluate(async encoded => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], {type: 'video/mp4'}));
    try {
      video.muted = true;
      video.src = url;
      await video.play();
      await new Promise((resolve, reject) => {
        video.onseeked = resolve;
        video.onerror = reject;
        video.currentTime = 6;
        setTimeout(() => reject(Error('Merged video stalled')), 6000);
      });
      return [video.videoWidth, video.currentTime, video.duration];
    } finally {
      video.pause();
      URL.revokeObjectURL(url);
    }
  }, fs.readFileSync(join(folder, paths[0])).toString('base64'));
  assert.ok(decoded[0] > 0 && decoded[1] >= 6 && decoded[2] > 9);
  console.log('Decoded actual merged file from disk', decoded);
  const read = await page.evaluate(async size => {
    const key = '1-701?offset=520000&limit=12000&owner=777&total=' + size;
    return Array.from(new Uint8Array(await (await window.store('cachedStreamChunks').getFile(key)).arrayBuffer()));
  }, movie.length);
  assert.ok(Buffer.from(read).equals(movie.subarray(520000, 532000)));
  console.log('Merged byte comparison OK', movie.length, 'cross-range', read.length, 'file ID and links', stats[0].ino, stats[0].nlink);
  const db = new DatabaseSync(join(second, 'Data/CacheIndex/telegram.sqlite'), {readOnly: true});
  assert.ok(!db.prepare('SELECT sql FROM sqlite_master WHERE type=\'table\'').all().some(row => /blob/i.test(row.sql)));
  db.close();
  assert.ok(!fs.readdirSync(folder, {recursive: true}).some(p => p.endsWith('.sqlite')));
}

// Exercise 1 MiB streams on either side of a cold restart. The final free box
// has a different fill in each block so a misplaced part cannot pass comparison.
async function checkLargeMovie(page, complete) {
  const block = 1024 * 1024;
  const video = fs.readFileSync(join(__dirname, '../tests/fixtures/stream.mp4'));
  const total = 76 * block + 117;
  const names = () => fs.readdirSync(join(second, 'Cache/Telegram'), {recursive: true})
  .filter(path => path.includes('Account_888') && path.endsWith('.mp4'));
  const actual = await page.evaluate(async({complete, block, total, encoded}) => {
    const stream = window.store('cachedStreamChunks');
    const key = n => '1-991?offset=' + n * block + '&limit=' + block + '&owner=888&total=' + total + '&format=video/mp4';
    const save = async n => {
      const bytes = new Uint8Array(Math.min(total - n * block, block)).fill(n);
      if(!n) {
        const clip = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        bytes.set(clip);
        new DataView(bytes.buffer).setUint32(clip.length, total - clip.length);
        bytes.set([102, 114, 101, 101], clip.length + 4);
      }
      await stream.saveFile(key(n), new Blob([bytes]));
    };
    if(complete) {
      const tail = await stream.getFile(key(76));
      const partial = [tail.size, await stream.has(key(33))];
      await save(33);
      return partial;
    }
    for(let n = 76; n >= 0; --n) if(n !== 33) await save(n);
    return [await stream.has(key(0)), await stream.has(key(33))];
  }, {complete, block, total, encoded: video.toString('base64')});
  if(!complete) {
    assert.deepEqual(actual, [true, false]);
    assert.deepEqual(names(), []);
    console.log('76 MiB plus tail, missing block 33, no public MP4 before restart');
    return;
  }
  assert.deepEqual(actual, [117, false]);
  assert.equal(names().length, 1);
  const movie = fs.readFileSync(join(second, 'Cache/Telegram', names()[0]));
  assert.equal(movie.length, total);
  const expected = Buffer.alloc(total);
  video.copy(expected);
  expected.writeUInt32BE(total - video.length, video.length);
  expected.write('free', video.length + 4);
  for(let n = 1; n <= 76; ++n) expected.fill(n, n * block, Math.min(total, (n + 1) * block));
  assert.ok(movie.equals(expected));
  console.log('Cold restart restored tail and gap, merged MP4 identical', movie.length, names()[0]);
}

async function main() {
  console.log('Test directory', root);
  await launch(first, seed);
  copy(join(first, 'Login'), join(second, 'Login'));
  assert.ok(!fs.existsSync(join(second, 'Data')));
  await launch(second, async(page, app) => {
    await verify(page);
    const rows = await page.evaluate(async() => {
      const fixtures = [
        ['cachedFiles', 'photo_123_x', 'image/jpeg'],
        ['cachedFiles', 'peerPhoto_888_big', 'image/jpeg'],
        ['cachedFiles', 'document_33', 'video/mp4'],
        ['cachedFiles', 'document_45', 'video/mp4', 'GIFs'],
        ['cachedFiles', 'document_56', 'audio/ogg', 'Voice'],
        ['cachedFiles', 'document_67', 'image/webp', 'Stickers'],
        ['cachedFiles', 'document_78', 'image/webp', 'Emoji'],
        ['cachedFiles', 'document_89', 'image/jpeg', 'Thumbnails'],
        ['cachedFiles', 'document_90', 'audio/mpeg'],
        ['cachedFiles', 'document_91', 'application/pdf'],
        ['cachedFiles', 'document_92', 'application/zip'],
        ['cachedFiles', 'resume-v1_10_0', 'application/octet-stream'],
        ['cachedHlsStreamChunks', '1-33?offset=0&limit=128', 'application/octet-stream'],
        ['cachedStreamChunks', '1-33?offset=0&limit=128', 'application/octet-stream'],
        ['cachedHlsQualityFiles', 'hls_quality_33', 'application/octet-stream'],
        ['cachedBackgrounds', 'backgrounds/test', 'image/jpeg'],
        ['cachedChatBackgrounds', 'backgrounds/test2', 'image/jpeg']
      ];
      for(const [store, key, type, group] of fixtures) {
        const cache = window.store(store);
        await cache.saveFile(key, new Blob([key], {type}), group);
        if(await cache.getFile(key, 'text') !== key) throw Error('Roundtrip failed: ' + key);
      }
      return window.desktopDownloads.storage('stats');
    });
    console.table(rows.map(({category, count, size, disk}) => ({category, count, size, disk})));
    for(const row of rows.filter(r => !r.protected && !['Other', 'Chromium', 'YtDlp'].includes(r.category))) {
      assert.equal(row.count, row.category === 'Videos' ? 4 : 1, row.category);
      assert.ok(row.disk > 0, row.category);
    }
    const video = fs.readFileSync(join(__dirname, '../tests/fixtures/stream.mp4'));
    const playback = await page.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      const cache = window.store('cachedFiles');
      await cache.saveFile('document_sample', new Blob([bytes], {type: 'video/mp4'}));
      const stored = await cache.getFile('document_sample');
      await navigator.serviceWorker.ready;
      if(!navigator.serviceWorker.controller) throw Error('Service worker is not controlling this page');
      const stream = window.store('cachedStreamChunks');
      await stream.saveFile('1-1234567?offset=0&limit=524288', stored);
      const url = '/stream/' + encodeURIComponent(JSON.stringify({
        accountNumber: 1, size: bytes.length, mimeType: stored.type,
        location: {_: 'inputDocumentFileLocation', id: '1234567'}
      }));
      const range = await fetch(url, {headers: {Range: 'bytes=0-'}, signal: AbortSignal.timeout(8000)});
      const part = new Uint8Array(await range.arrayBuffer());
      if(range.status !== 206 || part.length !== bytes.length || !part.every((v, i) => v === bytes[i])) {
        throw Error('Service worker returned different bytes ' + range.status);
      }
      const player = document.createElement('video');
      player.muted = true;
      document.body.append(player);
      player.src = 'https://tweb-media.invalid' + url;
      await player.play();
      player.currentTime = 8;
      await new Promise((resolve, reject) => {
        player.ontimeupdate = () => { if(player.currentTime > 9) resolve(); };
        setTimeout(() => reject(Error('Video seek stalled')), 10000);
      });
      const result = [stored.size, stored.type, player.videoWidth, player.currentTime, range.status];
      player.pause();
      player.removeAttribute('src');
      player.remove();
      return result;
    }, video.toString('base64'));
    console.log('Decoded cached MP4, bytes / MIME / width / seek time / SW status', playback);
    assert.ok(playback[0] === video.length && playback[1] === 'video/mp4' && playback[2] && playback[3] > 9);
    await verifyFiles(page, video);
    await app.evaluate(({dialog}) => { dialog.showMessageBox = async() => ({response: 1}); });
    const sessions = await page.evaluate(() => window.desktopDownloads.storage('sessions'));
    assert.equal(sessions.length, 2);
    const remaining = await page.evaluate(() => window.desktopDownloads.storage('purge', 'peer:777:-123'));
    assert.equal(remaining.length, 1);
    const files = fs.readdirSync(remaining[0].path, {recursive: true}).filter(p => p.endsWith('.mp4'));
    assert.equal(files.length, 1);
    assert.match(files[0], /Local/);
    assert.equal(fs.statSync(join(remaining[0].path, files[0])).nlink, 1);
    console.log('Removed group and verified surviving independent channel file', remaining[0].label, files[0]);
    await page.evaluate(() => window.desktopDownloads.storage('purge', 'Videos'));
    assert.deepEqual(await page.evaluate(async() => {
      const cache = window.store('cachedFiles');
      return [await cache.has('document_33'), await cache.has('photo_123_x'), await cache.has('document_45'),
        await window.store('cachedHlsStreamChunks').has('1-33?offset=0&limit=128')];
    }), [false, true, true, false]);
    await page.evaluate(async() => {
      const cache = window.store('cachedFiles');
      await cache.deleteAll();
      if(await cache.has('photo_123_x') || !await cache.has('resume-v1_10_0')) throw Error('Clear isolation');
    });
    await checkLargeMovie(page, false);
    await page.evaluate(() => window.desktopDownloads.storage('purge', 'Chromium'));
    console.log('Physical category rows and video-only / general clears verified');
  });
  const sentinel = join(second, 'Cache/Chromium/Code/portable-test');
  fs.writeFileSync(sentinel, 'browser-only');
  await launch(second, async page => {
    assert.equal(fs.existsSync(sentinel), false);
    await checkLargeMovie(page, true);
    assert.equal(await page.evaluate(() => window.store('cachedChatBackgrounds').getFile('backgrounds/test2', 'text')), 'backgrounds/test2');
    console.log('Scheduled browser cleanup removed the sentinel and preserved Telegram data');
  });
  const cache = join(second, 'Cache');
  assert.equal(fs.realpathSync(cache), cache);
  fs.renameSync(cache, join(root, 'removed-cache'));
  await launch(second, async page => {
    await verify(page);
    const values = await page.evaluate(async() => [
      await window.store('cachedFiles').getFile('resume-v1_10_0', 'text'),
      await window.store('cachedBackgrounds').getFile('backgrounds/test', 'text'),
      await window.store('cachedChatBackgrounds').has('backgrounds/test2')
    ]);
    console.log('After removing Cache, resume, theme, disposable wallpaper', values);
    assert.deepEqual(values, ['resume-v1_10_0', 'backgrounds/test', false]);
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
