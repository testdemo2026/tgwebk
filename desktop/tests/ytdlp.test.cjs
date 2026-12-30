const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createYtDlpService} = require('../tools/ytdlp.cjs');
const {createServer} = require('node:http');
const {setTimeout: wait} = require('node:timers/promises');
const {YTDLP_METHODS, YTDLP_SITE_PRESETS, extractRootDomain, matchSiteForUrl, formatNetscapeCookies} = require('../tools/contract.cjs');

test('transfer reads complete parts before EOF, reserves the tail and keeps failed files for retry', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-transfer-'));
  const svc = createYtDlpService({
    dataDir: path.join(root, 'data'), cacheDir: path.join(root, 'cache'),
    loginDir: path.join(root, 'login'), defaultDownloadDir: path.join(root, 'downloads')
  });
  const part = 1024 * 1024;
  let finish;
  const server = createServer((req, res) => {
    res.writeHead(200, {'Content-Type': 'video/mp4', 'Content-Length': part + 16});
    res.write(Buffer.alloc(part, 7));
    finish = () => res.end(Buffer.alloc(16, 8));
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    svc.shutdown();
    fs.rmSync(root, {recursive: true, force: true});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/sample.mp4';
  const task = await svc.dispatch('download', {options: {url, mode: 'video', embedMetadata: false, transfer: {stream: true}}});
  const call = (action, offset = 0, length = part) => svc.dispatch('transfer', {id: task.id, command: {action, offset, length}});
  async function until(condition) {
    for(let i = 0; i < 150; ++i) {
      if(await condition()) return;
      if(task.status === 'failed') break;
      await wait(100);
    }
    assert.fail(JSON.stringify(task));
  }
  await until(async() => (await call('read', 0, part / 2)).bytes?.length === part / 2);
  assert.equal((await call('read', 0, part / 2)).bytes[0], 7);
  assert.equal((await call('read', part)).bytes, undefined);
  assert.equal((await call('read', -1)).error, 'Invalid');
  assert.equal((await call('commit')).error, 'Inactive');
  finish();
  await until(() => task.status === 'uploading');
  assert.equal((await call('read', part)).bytes.length, 16);
  assert.equal((await call('read', part)).bytes[0], 8);
  const {url: token} = await call('media');
  assert.equal((await svc.media(token, 'bytes=0-5').arrayBuffer()).byteLength, 6);
  await call('fail');
  assert.equal(task.status, 'failed');
  await svc.dispatch('retry', {id: task.id});
  assert.equal(task.status, 'uploading');
  await call('commit');
  assert.equal((await svc.dispatch('cancel', {id: task.id})).ok, false);
  await call('complete');
  assert.equal(task.status, 'completed');
  assert.equal((await call('read')).error, 'Inactive');
  assert.equal(fs.existsSync(path.join(root, 'cache', 'Transfers', task.id)), false);
});

test('yt-dlp service reports bundled status and isolates config & queue', async() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-ytdlp-test-'));
  try {
    const binDir = path.resolve(__dirname, '../tools/bin');
    const svc = createYtDlpService({
      platform: 'desktop',
      binDir,
      dataDir: path.join(tmp, 'Data/Tools/YtDlp'),
      cacheDir: path.join(tmp, 'Cache/YtDlp'),
      loginDir: path.join(tmp, 'Login/YtDlp'),
      defaultDownloadDir: path.join(tmp, 'Downloads')
    });

    const status = await svc.dispatch('status');
    assert.equal(status.bundled, true);
    assert.equal(status.platform, 'desktop');
    assert.equal(status.ytdlp.ready, true);
    assert.equal(status.ffmpeg.ready, true);
    assert.equal(status.jsRuntime.ready, true);
    assert.equal(status.jsRuntime.name, 'deno');
    assert.equal(status.available, true);

    const cfg0 = await svc.dispatch('getConfig');
    assert.equal(cfg0.proxyMode, 'none');
    assert.equal(cfg0.maxConcurrent, 2);
    assert.equal(cfg0.cookieSource, 'auto');

    const cfg1 = await svc.dispatch('setConfig', {
      patch: {quality: '1080', maxConcurrent: 3, proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7890'}
    });
    assert.equal(cfg1.quality, '1080');
    assert.equal(cfg1.maxConcurrent, 3);
    assert.equal(cfg1.proxyMode, 'custom');
    assert.equal(cfg1.proxyUrl, 'http://127.0.0.1:7890');

    const invalid = await svc.dispatch('inspect', {options: {url: 'file:///etc/passwd'}});
    assert.equal(invalid.error, 'Invalid URL');

    const invalidDl = await svc.dispatch('download', {options: {url: 'javascript:alert(1)'}});
    assert.equal(invalidDl.error, 'Invalid URL');

    assert.ok(YTDLP_METHODS.includes('transfer'));
    assert.ok(YTDLP_SITE_PRESETS.length >= 13);
    svc.shutdown();
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('yt-dlp separates Login/YtDlp cookies from Cache/YtDlp and resolves site vs manual cookies', async() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-ytdlp-login-'));
  try {
    const dataDir = path.join(tmp, 'Data/Tools/YtDlp');
    const cacheDir = path.join(tmp, 'Cache/YtDlp');
    const loginDir = path.join(tmp, 'Login/YtDlp');
    fs.mkdirSync(dataDir, {recursive: true});

    // Seed legacy config.json with cookiesText to verify one-time migration to Login/YtDlp/Cookies/manual.txt
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
      quality: '720',
      cookiesText: '# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t0\tmanual_tok\t123'
    }));

    let clearedSessionId = '';
    let clearedWebCache = false;
    const svc = createYtDlpService({
      platform: 'desktop',
      binDir: path.resolve(__dirname, '../tools/bin'),
      dataDir,
      cacheDir,
      loginDir,
      defaultDownloadDir: path.join(tmp, 'Downloads'),
      loginSiteHandler: async(site) => ({
        saved: true,
        hasAuthCookie: true,
        cookies: [
          {name: 'SESSDATA', value: 'bili_secret', domain: '.bilibili.com', path: '/', secure: true, expirationDate: 1999999999},
          {name: 'DedeUserID', value: '42', domain: '.bilibili.com', path: '/', secure: true}
        ]
      }),
      clearSiteSessionHandler: async(id) => { clearedSessionId = id; },
      clearWebSessionsCacheHandler: async() => { clearedWebCache = true; },
      fetchSiteFavicon: async() => undefined
    });

    // Legacy migration checks
    const manualFile = path.join(loginDir, 'Cookies/manual.txt');
    assert.equal(fs.existsSync(manualFile), true);
    assert.match(fs.readFileSync(manualFile, 'utf8'), /manual_tok/);
    const rawCfgOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    assert.equal(rawCfgOnDisk.cookiesText, '');
    assert.match((await svc.dispatch('getConfig')).cookiesText, /manual_tok/);

    // Site login persists in Login/YtDlp/Cookies/sites/bilibili.txt
    const listed0 = await svc.dispatch('listSites');
    assert.equal(listed0.supportsInAppLogin, true);
    assert.equal(listed0.paths.loginDir, loginDir);
    assert.equal(listed0.paths.cacheDir, cacheDir);

    const loginRes = await svc.dispatch('loginSite', {siteId: 'bilibili'});
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.site.loggedIn, true);
    assert.equal(loginRes.site.cookieCount, 2);
    const biliTxt = path.join(loginDir, 'Cookies/sites/bilibili.txt');
    assert.equal(fs.existsSync(biliTxt), true);
    assert.match(fs.readFileSync(biliTxt, 'utf8'), /\.bilibili\.com\tTRUE\t\/\tTRUE\t1999999999\tSESSDATA\tbili_secret/);

    // Domain matching: short link b23.tv matches bilibili site cookies; other domain falls back to manual
    const biliTemp = svc.resolveCookiesForUrl('https://b23.tv/BV1xx411c7mD');
    assert.ok(biliTemp.startsWith(path.join(cacheDir, 'Temp')));
    assert.match(fs.readFileSync(biliTemp, 'utf8'), /bili_secret/);
    fs.unlinkSync(biliTemp);

    const otherTemp = svc.resolveCookiesForUrl('https://other.example.com/video');
    assert.match(fs.readFileSync(otherTemp, 'utf8'), /manual_tok/);
    fs.unlinkSync(otherTemp);

    // Disable bilibili site -> falls back to manual
    await svc.dispatch('setSiteEnabled', {siteId: 'bilibili', enabled: false});
    const fallbackTemp = svc.resolveCookiesForUrl('https://www.bilibili.com/video/BV1xx');
    assert.match(fs.readFileSync(fallbackTemp, 'utf8'), /manual_tok/);
    fs.unlinkSync(fallbackTemp);

    // cookieSource = 'none' returns empty
    await svc.dispatch('setConfig', {patch: {cookieSource: 'none'}});
    assert.equal(svc.resolveCookiesForUrl('https://www.bilibili.com/video/BV1xx'), '');
    await svc.dispatch('setConfig', {patch: {cookieSource: 'auto'}});

    // Custom site add & remove
    const added = await svc.dispatch('addCustomSite', {url: 'iwara.tv/videos', name: 'Iwara'});
    assert.equal(added.ok, true);
    assert.equal(added.site.custom, true);
    assert.ok(added.site.domains.includes('iwara.tv'));
    const removed = await svc.dispatch('removeCustomSite', {siteId: added.site.id});
    assert.equal(removed.ok, true);
    assert.equal(removed.sites.some((s) => s.id === added.site.id), false);

    // Clearing Cache/YtDlp removes cache artifacts while preserving Login/YtDlp cookies
    const fakeCacheFile = path.join(cacheDir, 'yt-dlp', 'dummy.json');
    fs.mkdirSync(path.dirname(fakeCacheFile), {recursive: true});
    fs.writeFileSync(fakeCacheFile, 'x'.repeat(2048));
    const cleared = await svc.dispatch('clearCache');
    assert.equal(cleared.ok, true);
    assert.ok(cleared.clearedBytes >= 2048);
    assert.equal(clearedWebCache, true);
    assert.equal(fs.existsSync(fakeCacheFile), false);
    assert.equal(fs.existsSync(biliTxt), true);
    assert.equal(fs.existsSync(manualFile), true);

    // Logout removes site cookies and calls clearSiteSessionHandler
    await svc.dispatch('logoutSite', {siteId: 'bilibili'});
    assert.equal(clearedSessionId, 'bilibili');
    assert.equal(fs.existsSync(biliTxt), false);

    // Contract helpers sanity check
    assert.equal(extractRootDomain('www.nicovideo.co.jp'), 'nicovideo.co.jp');
    assert.equal(matchSiteForUrl('https://youtu.be/dQw4w9WgXcQ', YTDLP_SITE_PRESETS)?.id, 'youtube');
    assert.match(formatNetscapeCookies([{name: 'a', value: '1', domain: 'example.com', hostOnly: false}]), /\.example\.com\tTRUE/);

    svc.shutdown();
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('yt-dlp rejects guest-only cookies and cancelled login windows without marking loggedIn', async() => {
  const {hasSiteAuthCookie} = require('../tools/contract.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-ytdlp-guest-'));
  try {
    const loginDir = path.join(tmp, 'Login/YtDlp');
    let clearedId = '';
    const svc = createYtDlpService({
      platform: 'desktop',
      binDir: path.resolve(__dirname, '../tools/bin'),
      dataDir: path.join(tmp, 'Data/Tools/YtDlp'),
      cacheDir: path.join(tmp, 'Cache/YtDlp'),
      loginDir,
      defaultDownloadDir: path.join(tmp, 'Downloads'),
      loginSiteHandler: async() => ({
        saved: true,
        hasAuthCookie: false,
        cookies: [
          {name: 'buvid3', value: 'guest_only', domain: '.bilibili.com', path: '/'},
          {name: 'b_nut', value: '123456', domain: '.bilibili.com', path: '/'}
        ]
      }),
      clearSiteSessionHandler: async(id) => { clearedId = id; }
    });

    const res = await svc.dispatch('loginSite', {siteId: 'bilibili'});
    assert.equal(res.ok, true);
    assert.equal(res.saved, false);
    assert.equal(res.cancelled, true);
    assert.equal(res.site.loggedIn, false);
    assert.equal(clearedId, 'bilibili');
    assert.equal(fs.existsSync(path.join(loginDir, 'Cookies/sites/bilibili.txt')), false);

    // Verify strict guest cookie filtering across tricky presets
    const douyin = YTDLP_SITE_PRESETS.find((s) => s.id === 'douyin');
    const xhs = YTDLP_SITE_PRESETS.find((s) => s.id === 'xiaohongshu');
    const xSite = YTDLP_SITE_PRESETS.find((s) => s.id === 'x');
    const weibo = YTDLP_SITE_PRESETS.find((s) => s.id === 'weibo');
    assert.equal(hasSiteAuthCookie(douyin, [{name: 'passport_csrf_token', value: 'csrf', domain: '.douyin.com'}]), false);
    assert.equal(hasSiteAuthCookie(douyin, [{name: 'sessionid', value: 'real_sid', domain: '.douyin.com'}]), true);
    assert.equal(hasSiteAuthCookie(xhs, [{name: 'a1', value: 'dev', domain: '.xiaohongshu.com'}, {name: 'web_session', value: '030037guest', domain: '.xiaohongshu.com'}]), false);
    assert.equal(hasSiteAuthCookie(xhs, [{name: 'web_session', value: '040069realuser', domain: '.xiaohongshu.com'}]), true);
    assert.equal(hasSiteAuthCookie(xSite, [{name: 'ct0', value: 'guest_csrf', domain: '.x.com'}]), false);
    assert.equal(hasSiteAuthCookie(xSite, [{name: 'auth_token', value: 'real_auth', domain: '.x.com'}]), true);
    assert.equal(hasSiteAuthCookie(weibo, [{name: 'SUB', value: '_2AkMvisitor', domain: '.weibo.com'}]), false);
    assert.equal(hasSiteAuthCookie(weibo, [{name: 'SSOLoginState', value: '1700000000', domain: '.weibo.com'}]), true);

    // Direct cookie login (header string, Netscape cookies.txt, JSON array) without password
    const {parseSiteCookiesInput} = require('../tools/contract.cjs');
    const bili = YTDLP_SITE_PRESETS.find((s) => s.id === 'bilibili');
    assert.equal(parseSiteCookiesInput('Cookie: SESSDATA=abc123; DedeUserID=9988; Path=/; Secure', bili).length, 2);
    assert.equal(parseSiteCookiesInput('[{"name":"SESSDATA","value":"json_val","domain":".bilibili.com"}]', bili).length, 1);
    assert.equal(parseSiteCookiesInput('#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1999999999\tSESSDATA\tnetscape_val', bili).length, 1);

    const impRes = await svc.dispatch('importSiteCookies', {
      siteId: 'bilibili',
      cookiesText: 'Cookie: SESSDATA=cookie_login_tok; DedeUserID=7788'
    });
    assert.equal(impRes.ok, true);
    assert.equal(impRes.saved, true);
    assert.equal(impRes.site.loggedIn, true);
    assert.equal(impRes.site.hasAuthCookie, true);
    assert.equal(impRes.site.cookieCount, 2);
    const resolvedCookieFile = svc.resolveCookiesForUrl('https://www.bilibili.com/video/BV1test');
    assert.match(fs.readFileSync(resolvedCookieFile, 'utf8'), /cookie_login_tok/);
    fs.unlinkSync(resolvedCookieFile);

    const badImp = await svc.dispatch('importSiteCookies', {siteId: 'bilibili', cookiesText: '   '});
    assert.equal(badImp.error, 'No valid cookies found');

    svc.shutdown();
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('yt-dlp fetches and persists real website favicons for custom sites', async(t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-ytdlp-favicon-'));
  // Minimal valid 1x1 PNG (67 bytes)
  const samplePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const server = createServer((req, res) => {
    if(req.url === '/site-icon.png') {
      res.writeHead(200, {'Content-Type': 'image/png'});
      res.end(samplePng);
      return;
    }
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    res.end('<!doctype html><html><head><link rel="icon" sizes="128x128" href="/site-icon.png"></head><body>ok</body></html>');
  });
  let loginFavicon = '';
  const svc = createYtDlpService({
    platform: 'desktop',
    binDir: path.resolve(__dirname, '../tools/bin'),
    dataDir: path.join(root, 'Data/Tools/YtDlp'),
    cacheDir: path.join(root, 'Cache/YtDlp'),
    loginDir: path.join(root, 'Login/YtDlp'),
    defaultDownloadDir: path.join(root, 'Downloads'),
    loginSiteHandler: async() => ({
      saved: true,
      hasAuthCookie: true,
      cookies: [{name: 'sid', value: 'abc', domain: '.127.0.0.1', path: '/'}],
      faviconDataUrl: loginFavicon
    })
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    svc.shutdown();
    fs.rmSync(root, {recursive: true, force: true});
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const added = await svc.dispatch('addCustomSite', {url: `http://127.0.0.1:${port}/videos`, name: 'LocalSite'});
  assert.equal(added.ok, true);
  assert.equal(added.site.custom, true);
  assert.equal(added.site.iconDataUrl, `data:image/png;base64,${samplePng.toString('base64')}`);

  // Verify persistence across listSites and live update from login window favicon capture
  const updatedDataUrl = `data:image/png;base64,${samplePng.toString('base64')}`;
  loginFavicon = updatedDataUrl;
  const logged = await svc.dispatch('loginSite', {siteId: added.site.id});
  assert.equal(logged.ok, true);
  assert.equal(logged.site.iconDataUrl, updatedDataUrl);
});
