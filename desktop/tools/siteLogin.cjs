const fs = require('node:fs');
const path = require('node:path');
const {BrowserWindow, WebContentsView, ipcMain, nativeTheme, session} = require('electron');
const {hasSiteAuthCookie} = require('./contract.cjs');

const TOOLBAR_HEIGHT = 56;
const activeWindows = new Map();

function safeSiteKey(siteId) {
  return String(siteId || 'site').replace(/[^a-z0-9_-]/gi, '_').slice(0, 64) || 'site';
}

function getCleanChromeUserAgent() {
  const chrome = process.versions.chrome || '134.0.0.0';
  if(process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  if(process.platform === 'linux') {
    return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function buildCookieUrl(cookie) {
  const scheme = cookie.secure ? 'https' : 'http';
  const domain = String(cookie.domain || '').replace(/^\.+/, '');
  const cookiePath = String(cookie.path || '/').startsWith('/') ? cookie.path : '/';
  return `${scheme}://${domain}${cookiePath}`;
}

async function hydrateSessionCookies(ses, savedCookies) {
  if(!Array.isArray(savedCookies) || !savedCookies.length) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const existing = await ses.cookies.get({}).catch(() => []);
  const existingKeys = new Set(existing.map((c) => `${c.domain}|${c.path}|${c.name}`));

  for(const c of savedCookies) {
    if(!c || !c.name || !c.domain) continue;
    if(Number.isFinite(Number(c.expirationDate)) && Number(c.expirationDate) > 0 && Number(c.expirationDate) < nowSec) {
      continue;
    }
    const key = `${c.domain}|${c.path || '/'}|${c.name}`;
    if(existingKeys.has(key)) continue;
    try {
      const details = {
        url: buildCookieUrl(c),
        name: String(c.name),
        value: String(c.value ?? ''),
        path: String(c.path || '/'),
        secure: !!c.secure,
        httpOnly: !!c.httpOnly
      };
      if(String(c.domain).startsWith('.') && !String(c.name).startsWith('__Host-')) {
        details.domain = String(c.domain);
      }
      if(Number.isFinite(Number(c.expirationDate)) && Number(c.expirationDate) > 0) {
        details.expirationDate = Number(c.expirationDate);
      }
      if(['no_restriction', 'lax', 'strict'].includes(c.sameSite)) {
        details.sameSite = c.sameSite;
      }
      await ses.cookies.set(details);
    } catch{}
  }
}

async function configureSessionProxy(ses, proxyUrl) {
  const trimmed = String(proxyUrl || '').trim();
  if(trimmed) {
    await ses.setProxy({proxyRules: trimmed});
  } else {
    await ses.setProxy({mode: 'direct'});
  }
}

function buildToolbarHtml(siteName, isCustom, dark) {
  const safeTitle = String(siteName || 'Website').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'
  }[ch]));
  const bg = dark ? '#212121' : '#ffffff';
  const border = dark ? '#2f2f2f' : '#dfe1e5';
  const text = dark ? '#ffffff' : '#000000';
  const muted = dark ? '#aaaaaa' : '#707579';
  const accent = dark ? '#8774e1' : '#3390ec';
  const accentSoft = dark ? 'rgba(135,116,225,.16)' : 'rgba(51,144,236,.12)';
  const green = dark ? '#60c659' : '#4fae4e';
  const soft = dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)';
  const hover = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.09)';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: ${bg}; color: ${text};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px; user-select: none;
  }
  .bar {
    display: flex; align-items: center; gap: 10px;
    height: 100%; padding: 0 14px;
    border-bottom: 1px solid ${border};
  }
  .nav { display: flex; align-items: center; gap: 4px; flex: none; }
  button {
    height: 36px; padding: 0 14px; border-radius: 10px;
    border: none; background: ${soft}; color: ${text};
    font-size: 13.5px; font-weight: 500; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    transition: background-color .15s ease, opacity .15s ease;
  }
  button:hover { background: ${hover}; }
  button.icon {
    width: 36px; padding: 0; border-radius: 50%;
    background: transparent; color: ${muted};
  }
  button.icon:hover { background: ${soft}; color: ${text}; }
  button.plain { background: transparent; color: ${accent}; }
  button.plain:hover { background: ${accentSoft}; }
  button.primary {
    background: ${accent}; color: #ffffff;
    padding: 0 16px; flex: none;
  }
  button.primary:hover { filter: brightness(1.06); background: ${accent}; }
  button.primary.pending {
    background: ${soft}; color: ${muted};
  }
  button.primary.pending:hover { background: ${hover}; filter: none; }
  .meta {
    flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;
  }
  .top { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .name { font-size: 15px; font-weight: 600; white-space: nowrap; }
  .status {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12px; font-weight: 500; padding: 2px 9px; border-radius: 999px;
    background: ${soft}; color: ${muted}; white-space: nowrap;
  }
  .status::before {
    content: ""; width: 7px; height: 7px; border-radius: 50%;
    background: currentColor; opacity: .75;
  }
  .status.ok { background: rgba(79,174,78,.16); color: ${green}; }
  .status.warn { background: rgba(245,158,11,.18); color: #e59a24; }
  .url {
    font-size: 12px; color: ${muted};
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  svg { width: 20px; height: 20px; display: block; }
</style>
</head>
<body>
  <div class="bar">
    <div class="nav">
      <button class="icon" id="back" title="Back" aria-label="Back">
        <svg viewBox="0 0 24 24" fill="none"><path d="M15 6l-6 6 6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <button class="icon" id="reload" title="Reload" aria-label="Reload">
        <svg viewBox="0 0 24 24" fill="none"><path d="M19.5 12a7.5 7.5 0 0 1-13.2 4.9M4.5 12a7.5 7.5 0 0 1 13.2-4.9M17.7 3.5v3.6h-3.6M6.3 20.5v-3.6h3.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>
    <div class="meta">
      <div class="top">
        <span class="name">${safeTitle}</span>
        <span class="status" id="status">未登录 · 请在下方完成登录</span>
      </div>
      <div class="url" id="url"></div>
    </div>
    <button class="plain" id="cancel">取消</button>
    <button class="primary ${isCustom ? '' : 'pending'}" id="done">保存登录并关闭</button>
  </div>
  <script>
    const isCustom = ${isCustom ? 'true' : 'false'};
    document.getElementById('back').onclick = () => window.siteLoginToolbar.action('back');
    document.getElementById('reload').onclick = () => window.siteLoginToolbar.action('reload');
    document.getElementById('cancel').onclick = () => window.siteLoginToolbar.action('cancel');
    document.getElementById('done').onclick = () => window.siteLoginToolbar.action('save');
    window.siteLoginToolbar.onState((state) => {
      if(!state) return;
      document.getElementById('url').textContent = state.url || '';
      const el = document.getElementById('status');
      const done = document.getElementById('done');
      if(state.warning) {
        el.textContent = state.warning;
        el.className = 'status warn';
        return;
      }
      if(!isCustom) {
        if(state.hasAuthCookie) {
          el.textContent = '已检测到登录 (' + state.cookieCount + ' Cookies)';
          el.className = 'status ok';
          done.className = 'primary';
        } else {
          el.textContent = '未登录 · 请在下方完成登录';
          el.className = 'status';
          done.className = 'primary pending';
        }
      } else {
        if(state.cookieCount > 0) {
          el.textContent = '请完成登录后点击“保存登录并关闭” (' + state.cookieCount + ' Cookies)';
          el.className = 'status';
          done.className = 'primary';
        } else {
          el.textContent = '未登录 · 请在下方完成登录';
          el.className = 'status';
          done.className = 'primary pending';
        }
      }
    });
  </script>
</body>
</html>`;
}

function normalizeElectronCookies(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
  .filter((c) => c && c.name && c.domain)
  .map((c) => ({
    name: String(c.name),
    value: String(c.value ?? ''),
    domain: String(c.domain),
    hostOnly: !!c.hostOnly,
    path: String(c.path || '/'),
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite ? String(c.sameSite) : undefined,
    expirationDate: Number.isFinite(Number(c.expirationDate)) ? Number(c.expirationDate) : undefined
  }));
}

function createDesktopSiteLoginManager({cacheDir, getParentWindow, iconPath}) {
  const sessionsRoot = path.join(cacheDir, 'WebSessions');
  fs.mkdirSync(sessionsRoot, {recursive: true});

  function getSiteSessionPath(siteId) {
    return path.join(sessionsRoot, safeSiteKey(siteId));
  }

  function getSiteSession(siteId) {
    const dir = getSiteSessionPath(siteId);
    fs.mkdirSync(dir, {recursive: true});
    return session.fromPath(dir, {cache: true});
  }

  async function openLoginWindow(site, options = {}) {
    const key = safeSiteKey(site.id);
    const existing = activeWindows.get(key);
    if(existing && !existing.win.isDestroyed()) {
      existing.win.show();
      existing.win.focus();
      return await existing.promise;
    }

    const ses = getSiteSession(site.id);
    const ua = getCleanChromeUserAgent();
    ses.setUserAgent(ua);
    await configureSessionProxy(ses, options.proxyUrl || '');
    await hydrateSessionCookies(ses, options.savedCookies || []);

    const parent = typeof getParentWindow === 'function' ? getParentWindow() : undefined;
    const dark = nativeTheme.shouldUseDarkColors;

    const win = new BrowserWindow({
      title: `${site.name} - yt-dlp 登录`,
      icon: iconPath,
      width: 1020,
      height: 760,
      minWidth: 520,
      minHeight: 460,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      backgroundColor: dark ? '#1f1f1f' : '#ffffff',
      autoHideMenuBar: true,
      show: false
    });
    if(process.platform !== 'darwin') {
      win.setMenu(null);
    }

    const toolbarView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'siteLoginPreload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false
      }
    });

    const siteView = new WebContentsView({
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false
      }
    });

    win.contentView.addChildView(toolbarView);
    win.contentView.addChildView(siteView);

    const layout = () => {
      if(win.isDestroyed()) return;
      const bounds = win.getContentBounds();
      const width = Math.max(0, bounds.width);
      const height = Math.max(0, bounds.height);
      toolbarView.setBounds({x: 0, y: 0, width, height: TOOLBAR_HEIGHT});
      siteView.setBounds({x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT)});
    };
    win.on('resize', layout);
    layout();

    const childPopups = new Set();
    siteView.webContents.setUserAgent(ua);
    siteView.webContents.setWindowOpenHandler(({url}) => {
      if(!/^https?:\/\//i.test(url)) return {action: 'deny'};
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 620,
          height: 680,
          parent: win,
          autoHideMenuBar: true,
          webPreferences: {
            session: ses,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true
          }
        }
      };
    });
    siteView.webContents.on('did-create-window', (popup) => {
      childPopups.add(popup);
      if(process.platform !== 'darwin') popup.setMenu(null);
      popup.webContents.setUserAgent(ua);
      popup.on('closed', () => childPopups.delete(popup));
    });

    let settled = false;
    let capturedFaviconDataUrl = '';
    let faviconCapturePromise = Promise.resolve();
    let resolvePromise;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    activeWindows.set(key, {win, promise});

    const captureFaviconUrl = async(favicons) => {
      if(!site.custom || !Array.isArray(favicons) || !favicons.length) return;
      for(const rawUrl of favicons) {
        if(typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl)) continue;
        try {
          const res = await ses.fetch(rawUrl);
          if(!res.ok) continue;
          const buf = Buffer.from(await res.arrayBuffer());
          if(buf.length < 16 || buf.length > 128 * 1024) continue;
          let mime = '';
          if(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) mime = 'image/png';
          else if(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) mime = 'image/jpeg';
          else if(buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) mime = 'image/gif';
          else if(buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') mime = 'image/webp';
          else if(buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) mime = 'image/x-icon';
          else {
            const ct = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            const head = buf.slice(0, 256).toString('utf8').trimStart().toLowerCase();
            if((ct === 'image/svg+xml' || head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) &&
              !head.includes('<!doctype html') && !head.includes('<html')) {
              mime = 'image/svg+xml';
            }
          }
          if(mime) {
            capturedFaviconDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
            return;
          }
        } catch{}
      }
    };
    if(site.custom) {
      siteView.webContents.on('page-favicon-updated', (_event, favicons) => {
        faviconCapturePromise = captureFaviconUrl(favicons);
      });
    }

    const pushToolbarState = async(warning = '') => {
      if(win.isDestroyed() || toolbarView.webContents.isDestroyed()) return;
      try {
        const raw = await ses.cookies.get({});
        const list = normalizeElectronCookies(raw);
        toolbarView.webContents.send('ytdlp-site-login-state', {
          url: siteView.webContents.isDestroyed() ? '' : siteView.webContents.getURL(),
          cookieCount: list.length,
          hasAuthCookie: hasSiteAuthCookie(site, list),
          warning
        });
      } catch{}
    };

    const pollTimer = setInterval(() => {
      void pushToolbarState();
    }, 1500);

    const finalize = async(mode = 'close') => {
      if(settled) return;
      settled = true;
      clearInterval(pollTimer);
      ipcMain.removeListener('ytdlp-site-login-action', onAction);
      activeWindows.delete(key);
      for(const popup of Array.from(childPopups)) {
        if(!popup.isDestroyed()) popup.close();
      }
      childPopups.clear();
      if(site.custom && !capturedFaviconDataUrl) {
        await Promise.race([faviconCapturePromise, new Promise((r) => setTimeout(r, 600))]).catch(() => {});
      }
      if(mode === 'cancel') {
        resolvePromise({
          saved: false,
          cancelled: true,
          explicitSave: false,
          cookies: [],
          hasAuthCookie: false,
          ...(capturedFaviconDataUrl ? {faviconDataUrl: capturedFaviconDataUrl} : {})
        });
        return;
      }
      let cookies = [];
      try {
        ses.flushStorageData();
        const raw = await ses.cookies.get({});
        cookies = normalizeElectronCookies(raw);
      } catch{}
      const authDetected = hasSiteAuthCookie(site, cookies);
      const explicitSave = mode === 'save';
      // Preset sites only save when real login auth cookies exist; custom sites require clicking "Save".
      const shouldSave = site.custom ? (explicitSave && cookies.length > 0) : authDetected;
      resolvePromise({
        saved: shouldSave,
        cancelled: !shouldSave,
        explicitSave,
        cookies: shouldSave ? cookies : [],
        hasAuthCookie: authDetected,
        ...(capturedFaviconDataUrl ? {faviconDataUrl: capturedFaviconDataUrl} : {})
      });
    };

    const onAction = (event, name) => {
      if(event.sender !== toolbarView.webContents) return;
      if(name === 'back' && !siteView.webContents.isDestroyed() && siteView.webContents.navigationHistory.canGoBack()) {
        siteView.webContents.navigationHistory.goBack();
      } else if(name === 'reload' && !siteView.webContents.isDestroyed()) {
        siteView.webContents.reload();
      } else if(name === 'cancel') {
        void finalize('cancel').then(() => {
          if(!win.isDestroyed()) win.close();
        });
      } else if(name === 'save') {
        void (async() => {
          const raw = await ses.cookies.get({}).catch(() => []);
          const list = normalizeElectronCookies(raw);
          const authDetected = hasSiteAuthCookie(site, list);
          if(!site.custom && !authDetected) {
            await pushToolbarState('尚未检测到登录状态，请先在下方完成登录（取消请点“取消”或关闭窗口）');
            return;
          }
          if(site.custom && list.length === 0) {
            await pushToolbarState('尚未获取到登录 Cookie，请先完成登录');
            return;
          }
          await finalize('save');
          if(!win.isDestroyed()) win.close();
        })();
      }
    };
    ipcMain.on('ytdlp-site-login-action', onAction);

    siteView.webContents.on('did-navigate', () => void pushToolbarState());
    siteView.webContents.on('did-navigate-in-page', () => void pushToolbarState());
    siteView.webContents.on('did-finish-load', () => void pushToolbarState());

    win.on('closed', () => {
      void finalize('close');
    });

    const toolbarDataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildToolbarHtml(site.name, !!site.custom, dark))}`;
    await toolbarView.webContents.loadURL(toolbarDataUrl).catch(() => {});
    const startUrl = options.alreadyLoggedIn && site.homeUrl ? site.homeUrl : (site.loginUrl || site.homeUrl);
    void siteView.webContents.loadURL(startUrl).catch(() => {});
    win.show();
    win.focus();
    void pushToolbarState();

    return await promise;
  }

  async function clearSiteSession(siteId) {
    const key = safeSiteKey(siteId);
    const existing = activeWindows.get(key);
    if(existing && !existing.win.isDestroyed()) {
      existing.win.close();
    }
    const dir = getSiteSessionPath(siteId);
    try {
      const ses = session.fromPath(dir, {cache: true});
      await ses.clearStorageData();
      await ses.clearCache();
    } catch{}
    try {
      fs.rmSync(dir, {recursive: true, force: true});
    } catch{}
  }

  async function clearAllSessionsCache() {
    for(const entry of activeWindows.values()) {
      if(!entry.win.isDestroyed()) entry.win.close();
    }
    activeWindows.clear();
    if(!fs.existsSync(sessionsRoot)) return;
    for(const entry of fs.readdirSync(sessionsRoot, {withFileTypes: true})) {
      if(entry.isSymbolicLink()) continue;
      const target = path.join(sessionsRoot, entry.name);
      try {
        const ses = session.fromPath(target, {cache: true});
        await ses.clearCache();
      } catch{}
      try {
        fs.rmSync(target, {recursive: true, force: true});
      } catch{}
    }
  }

  function closeAll() {
    for(const entry of activeWindows.values()) {
      if(!entry.win.isDestroyed()) entry.win.close();
    }
    activeWindows.clear();
  }

  return {
    openLoginWindow,
    clearSiteSession,
    clearAllSessionsCache,
    closeAll
  };
}

module.exports = {
  createDesktopSiteLoginManager,
  getCleanChromeUserAgent
};
