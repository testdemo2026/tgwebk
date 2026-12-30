const {spawn, spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {
  sanitizeConfig,
  YTDLP_DEFAULT_CONFIG,
  YTDLP_SITE_PRESETS,
  extractRootDomain,
  matchSiteForUrl,
  formatNetscapeCookies,
  hasSiteAuthCookie,
  parseSiteCookiesInput
} = require('./contract.cjs');

const MAX_TASKS = 200;
const MAX_LOGS = 80;
const PROGRESS_PREFIX = 'TWEB_PROG:';
const FINAL_PREFIX = 'TWEB_FINAL:';
const SOURCE_PREFIX = 'TWEB_SOURCE:';
const ACTIVE = ['queued', 'fetching', 'downloading', 'processing', 'uploading', 'sending'];

function progressive(req) {
  return req.transfer?.stream && req.mode === 'video' && req.embedMetadata === false &&
    !req.embedThumbnail && (!req.subtitles || req.subtitles === 'none');
}

function isValidHttpUrl(input) {
  try {
    const u = new URL(String(input || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch{
    return false;
  }
}

function sanitizeFilenameTemplate(raw) {
  const value = String(raw || '').trim();
  if(!value) return '%(title).120B [%(id)s].%(ext)s';
  const cleaned = value
  .replace(/[/\\]/g, '_')
  .replace(/\.\.+/g, '.')
  .replace(/[<>:"|?*\x00-\x1f]/g, '_')
  .replace(/^[._\s]+/, '')
  .trim();
  return cleaned || '%(title).120B [%(id)s].%(ext)s';
}

function buildIsolatedEnv(binDir, dirs) {
  const base = {};
  const passthrough = [
    'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
    'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'SystemDrive'
  ];
  for(const key of passthrough) {
    if(process.env[key]) base[key] = process.env[key];
  }
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const sysPath = process.platform === 'win32' ?
    `${binDir};${path.join(sysRoot, 'System32')};${sysRoot}` :
    binDir;
  return {
    ...base,
    PATH: sysPath,
    HOME: dirs.home,
    USERPROFILE: dirs.home,
    APPDATA: dirs.appData,
    LOCALAPPDATA: dirs.localAppData,
    TEMP: dirs.temp,
    TMP: dirs.temp,
    TMPDIR: dirs.temp,
    XDG_CONFIG_HOME: dirs.config,
    XDG_CACHE_HOME: dirs.cache,
    DENO_DIR: path.join(dirs.cache, 'deno'),
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    LC_ALL: 'C.UTF-8'
  };
}

function killProcessTree(child) {
  if(!child || child.killed || !child.pid) return;
  try {
    if(process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch{}
}

function extractCleanVersion(kind, line) {
  const s = String(line || '').trim();
  if(!s) return '';
  if(kind === 'ffmpeg') {
    const m = s.match(/ffmpeg\s+version\s+([^\s]+)/i);
    return m ? m[1].replace(/-full_build.*|-essentials_build.*/i, '') : s.split(/\s+/)[0];
  }
  if(kind === 'deno') {
    const m = s.match(/^deno\s+([^\s]+)/i);
    return m ? m[1] : s.split(/\s+/)[0];
  }
  return s.split(/\s+/)[0];
}

function probeVersion(binPath, args, env, kind) {
  if(!binPath || !fs.existsSync(binPath)) {
    return {ready: false, error: 'Binary not bundled'};
  }
  try {
    const res = spawnSync(binPath, args, {
      env,
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true
    });
    if(res.error) {
      return {ready: false, path: binPath, error: res.error.message};
    }
    const line = String(res.stdout || res.stderr || '').split(/\r?\n/).find((l) => l.trim()) || '';
    if(res.status !== 0 && !line) {
      return {ready: false, path: binPath, error: `Exit ${res.status}`};
    }
    return {ready: true, path: binPath, version: extractCleanVersion(kind, line).slice(0, 60)};
  } catch(err) {
    return {ready: false, path: binPath, error: err.message};
  }
}

async function fetchJsonWithTimeout(url, headers, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {signal: controller.signal, headers});
    if(!res.ok) return null;
    return await res.json();
  } catch{
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function enrichBilibiliPlaylist(webpageUrl, entries, meta, effectiveProxy) {
  if(effectiveProxy || !Array.isArray(entries) || !entries.length) return;
  const needsTitles = entries.some((e) => !e.title || /^Item #\d+$/.test(e.title));
  if(!needsTitles) return;
  const headers = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    'referer': 'https://www.bilibili.com/'
  };

  // Case 1: UP space video list (space.bilibili.com/<mid>) — check before /video/BV because
  // space entries each point to individual /video/BV... URLs.
  const spaceMatch = webpageUrl.match(/space\.bilibili\.com\/(\d+)/i);
  if(spaceMatch) {
    const mid = spaceMatch[1];
    const neededIds = new Set(entries.map((e) => e.id).filter(Boolean));
    const byBv = new Map();
    let upperName = '';
    let totalCount = 0;
    let oid = '';
    const deadline = Date.now() + 4500;

    for(let page = 0; page < 10 && Date.now() < deadline; ++page) {
      const apiUrl = oid ?
        `https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=${mid}&ps=20&oid=${encodeURIComponent(oid)}&otype=2` :
        `https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=${mid}&ps=20`;
      const json = await fetchJsonWithTimeout(apiUrl, headers, Math.max(800, deadline - Date.now()));
      const list = json?.code === 0 && Array.isArray(json.data?.media_list) ? json.data.media_list : null;
      if(!list || !list.length) break;
      if(!totalCount && Number(json.data?.total_count) > 0) totalCount = Number(json.data.total_count);
      for(const item of list) {
        if(!upperName && item?.upper?.name) upperName = String(item.upper.name).trim();
        if(item?.bv_id) {
          byBv.set(String(item.bv_id), {
            title: item.title ? String(item.title).trim() : '',
            duration: Number(item.duration) || undefined,
            uploader: item.upper?.name ? String(item.upper.name).trim() : undefined
          });
          neededIds.delete(String(item.bv_id));
        }
      }
      const lastId = list[list.length - 1]?.id;
      if(!json.data?.has_more || !lastId || neededIds.size === 0) break;
      oid = String(lastId);
    }

    for(const entry of entries) {
      const hit = entry.id ? byBv.get(entry.id) : undefined;
      if(hit) {
        if(hit.title) entry.title = hit.title;
        if(hit.duration) entry.duration = hit.duration;
        if(!entry.uploader && hit.uploader) entry.uploader = hit.uploader;
      } else if(entry.id && /^Item #\d+$/.test(entry.title)) {
        entry.title = entry.id;
      }
    }
    if(upperName) {
      if(!meta.uploader) meta.uploader = upperName;
      if(!meta.title || /^https?:\/\//i.test(meta.title)) meta.title = upperName;
    }
    if(totalCount > (meta.playlistCount || 0)) {
      meta.playlistCount = totalCount;
    }
    return;
  }

  // Case 2: Multi-P video (/video/BV... or /video/av...)
  const bvMatch = webpageUrl.match(/\/video\/(BV[0-9A-Za-z]+)/i) || entries[0]?.url?.match(/\/video\/(BV[0-9A-Za-z]+)\?p=/i);
  const avMatch = !bvMatch && (webpageUrl.match(/\/video\/av(\d+)/i) || entries[0]?.url?.match(/\/video\/av(\d+)\?p=/i));
  if(bvMatch || avMatch) {
    const query = bvMatch ? `bvid=${encodeURIComponent(bvMatch[1])}` : `aid=${encodeURIComponent(avMatch[1])}`;
    const json = await fetchJsonWithTimeout(`https://api.bilibili.com/x/player/pagelist?${query}`, headers, 4000);
    const pages = json?.code === 0 && Array.isArray(json.data) ? json.data : null;
    if(pages?.length) {
      const byPage = new Map();
      for(const p of pages) {
        if(p && Number(p.page) > 0) byPage.set(Number(p.page), p);
      }
      for(const entry of entries) {
        const pMatch = entry.url?.match(/[?&]p=(\d+)/i);
        const pageNum = pMatch ? Number(pMatch[1]) : entry.index;
        const pInfo = byPage.get(pageNum);
        if(pInfo) {
          if(pInfo.part) entry.title = String(pInfo.part).trim();
          if(Number(pInfo.duration) > 0) entry.duration = Number(pInfo.duration);
        }
      }
      if(pages.length > (meta.playlistCount || 0)) {
        meta.playlistCount = pages.length;
      }
    }
  }
}

async function fetchThumbnailDataUrl(url, proxyUrl, referer) {
  if(!isValidHttpUrl(url)) return undefined;
  // When a custom proxy is set we skip direct fetch to avoid bypassing user proxy choice.
  if(proxyUrl) return undefined;
  const candidates = url.startsWith('http://') ? [url.replace(/^http:\/\//i, 'https://'), url] : [url];
  for(const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const headers = {'user-agent': 'Mozilla/5.0'};
      if(referer) headers.referer = referer;
      const res = await fetch(candidate, {
        signal: controller.signal,
        headers
      });
      if(!res.ok) continue;
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if(!type.startsWith('image/')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if(!buf.length || buf.length > 2 * 1024 * 1024) continue;
      return `data:${type};base64,${buf.toString('base64')}`;
    } catch{} finally {
      clearTimeout(timer);
    }
  }
  return undefined;
}

const MAX_FAVICON_BYTES = 128 * 1024;
const FAVICON_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

function detectFaviconMime(buf, rawContentType) {
  if(!buf || buf.length < 16 || buf.length > MAX_FAVICON_BYTES) return '';
  if(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if(buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if(buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if(buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) return 'image/x-icon';
  const ct = String(rawContentType || '').split(';')[0].trim().toLowerCase();
  const head = buf.slice(0, 256).toString('utf8').trimStart().toLowerCase();
  if((ct === 'image/svg+xml' || head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) &&
    !head.includes('<!doctype html') && !head.includes('<html')) {
    return 'image/svg+xml';
  }
  return '';
}

function extractHtmlIconCandidates(html, baseUrl) {
  const links = [];
  const tagRe = /<link\b[^>]*>/gi;
  let match;
  while((match = tagRe.exec(html))) {
    const tag = match[0];
    const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || tag.match(/\brel\s*=\s*([^\s>]+)/i))?.[1] || '';
    if(!/\b(icon|apple-touch-icon|shortcut)\b/i.test(rel)) continue;
    const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || tag.match(/\bhref\s*=\s*([^\s>]+)/i))?.[1] || '';
    if(!href || href.startsWith('data:')) continue;
    const sizes = (tag.match(/\bsizes\s*=\s*["']([^"']+)["']/i))?.[1] || '';
    try {
      const abs = new URL(href, baseUrl).href;
      if(!isValidHttpUrl(abs)) continue;
      let score = 0;
      if(/apple-touch-icon/i.test(rel)) score += 30;
      if(/\.svg(\?|$)/i.test(abs)) score += 35;
      if(/\.png(\?|$)/i.test(abs)) score += 25;
      const sz = parseInt(sizes, 10) || 0;
      if(sz >= 64 && sz <= 256) score += 45 + Math.min(sz, 192) / 10;
      else if(sz >= 32) score += 20;
      links.push({url: abs, score});
    } catch{}
  }
  links.sort((a, b) => b.score - a.score);
  return links.map((l) => l.url);
}

async function fetchSiteFaviconDataUrl(homeUrl, loginUrl, proxyUrl) {
  if(proxyUrl) return undefined;
  const pageUrl = isValidHttpUrl(homeUrl) ? homeUrl : (isValidHttpUrl(loginUrl) ? loginUrl : '');
  if(!pageUrl) return undefined;
  const deadline = Date.now() + 4500;
  const fetchWithBudget = async(url, accept) => {
    const remaining = deadline - Date.now();
    if(remaining < 300) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(2500, remaining));
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {'user-agent': FAVICON_UA, 'accept': accept}
      });
      if(!res.ok) return null;
      return res;
    } catch{
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const candidates = [];
  const pageRes = await fetchWithBudget(pageUrl, 'text/html,*/*');
  if(pageRes) {
    try {
      const html = (await pageRes.text()).slice(0, 256 * 1024);
      for(const u of extractHtmlIconCandidates(html, pageRes.url || pageUrl)) {
        candidates.push(u);
      }
    } catch{}
  }
  try {
    const origin = new URL(pageUrl).origin;
    candidates.push(`${origin}/apple-touch-icon.png`);
    candidates.push(`${origin}/favicon.ico`);
  } catch{}

  for(const candidate of Array.from(new Set(candidates)).slice(0, 6)) {
    const res = await fetchWithBudget(candidate, 'image/*,*/*');
    if(!res) continue;
    try {
      const buf = Buffer.from(await res.arrayBuffer());
      const mime = detectFaviconMime(buf, res.headers.get('content-type'));
      if(mime) {
        return `data:${mime};base64,${buf.toString('base64')}`;
      }
    } catch{}
  }
  return undefined;
}

function normalizeFormats(rawFormats) {
  if(!Array.isArray(rawFormats)) return [];
  const items = [];
  for(const f of rawFormats) {
    if(!f || !f.format_id) continue;
    const vcodec = f.vcodec && f.vcodec !== 'none' ? String(f.vcodec) : '';
    const acodec = f.acodec && f.acodec !== 'none' ? String(f.acodec) : '';
    if(!vcodec && !acodec) continue;
    if(f.ext === 'mhtml' || f.format_note === 'storyboard') continue;
    items.push({
      formatId: String(f.format_id),
      ext: String(f.ext || ''),
      resolution: f.resolution ? String(f.resolution) : (f.width && f.height ? `${f.width}x${f.height}` : undefined),
      width: Number(f.width) || undefined,
      height: Number(f.height) || undefined,
      fps: Number(f.fps) || undefined,
      vcodec: vcodec || undefined,
      acodec: acodec || undefined,
      tbr: Number(f.tbr) || undefined,
      filesize: Number(f.filesize || f.filesize_approx) || undefined,
      formatNote: f.format_note ? String(f.format_note) : undefined,
      hasVideo: !!vcodec,
      hasAudio: !!acodec
    });
  }
  items.sort((a, b) => {
    if(a.hasVideo !== b.hasVideo) return a.hasVideo ? -1 : 1;
    if((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
    if(a.hasAudio !== b.hasAudio) return a.hasAudio ? -1 : 1;
    return (b.tbr || 0) - (a.tbr || 0);
  });
  return items.slice(0, 80);
}

function normalizeSubtitles(rawSubs, rawAuto) {
  const seen = new Set();
  const list = [];
  const addMap = (map, auto) => {
    if(!map || typeof map !== 'object') return;
    for(const [lang, entries] of Object.entries(map)) {
      const key = `${lang}:${auto ? 1 : 0}`;
      if(seen.has(key)) continue;
      seen.add(key);
      const first = Array.isArray(entries) ? entries[0] : undefined;
      list.push({lang, name: first?.name ? String(first.name) : undefined, auto});
    }
  };
  addMap(rawSubs, false);
  addMap(rawAuto, true);
  return list.slice(0, 60);
}

function createYtDlpService(options = {}) {
  const platform = options.platform || 'desktop';
  const binDir = options.binDir || path.join(__dirname, 'bin');
  const dataDir = options.dataDir || path.resolve(__dirname, '../release/dev-data/Data/Tools/YtDlp');
  const cacheDir = options.cacheDir || path.resolve(__dirname, '../release/dev-data/Cache/YtDlp');
  const loginDir = options.loginDir || path.resolve(__dirname, '../release/dev-data/Login/YtDlp');
  const defaultDownloadDir = options.defaultDownloadDir || path.resolve(__dirname, '../release/dev-data/Downloads');
  const pickDirectory = options.pickDirectory;
  const openLocalPath = options.openLocalPath;
  const showLocalInFolder = options.showLocalInFolder;
  const loginSiteHandler = options.loginSiteHandler;
  const clearSiteSessionHandler = options.clearSiteSessionHandler;
  const clearWebSessionsCacheHandler = options.clearWebSessionsCacheHandler;
  const fetchSiteFavicon = typeof options.fetchSiteFavicon === 'function' ? options.fetchSiteFavicon : fetchSiteFaviconDataUrl;

  const cookiesRootDir = path.join(loginDir, 'Cookies');
  const siteCookiesDir = path.join(cookiesRootDir, 'sites');
  const manualCookiesFile = path.join(cookiesRootDir, 'manual.txt');
  const accountsFile = path.join(loginDir, 'accounts.json');

  const isolatedDirs = {
    home: path.join(dataDir, 'Home'),
    appData: path.join(dataDir, 'Roaming'),
    localAppData: path.join(dataDir, 'Local'),
    config: path.join(dataDir, 'Config'),
    cache: cacheDir,
    ytdlpCache: path.join(cacheDir, 'yt-dlp'),
    denoCache: path.join(cacheDir, 'deno'),
    temp: path.join(cacheDir, 'Temp')
  };
  for(const dir of [
    dataDir, cacheDir, loginDir, cookiesRootDir, siteCookiesDir, defaultDownloadDir,
    ...Object.values(isolatedDirs)
  ]) {
    fs.mkdirSync(dir, {recursive: true});
  }

  const exe = process.platform === 'win32' ? '.exe' : '';
  const ytdlpBin = path.join(binDir, `yt-dlp${exe}`);
  const ffmpegBin = path.join(binDir, `ffmpeg${exe}`);
  const denoBin = path.join(binDir, `deno${exe}`);
  const childEnv = buildIsolatedEnv(binDir, isolatedDirs);

  const configFile = path.join(dataDir, 'config.json');
  const historyFile = path.join(dataDir, 'tasks.json');

  function safeSiteFilename(siteId) {
    return String(siteId || '').replace(/[^a-z0-9_-]/gi, '_').slice(0, 64);
  }

  function writeAtomicText(filePath, text) {
    fs.mkdirSync(path.dirname(filePath), {recursive: true});
    const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    fs.writeFileSync(tmp, text, {encoding: 'utf8', mode: 0o600});
    fs.renameSync(tmp, filePath);
  }

  function readManualCookies() {
    try {
      if(fs.existsSync(manualCookiesFile)) {
        return fs.readFileSync(manualCookiesFile, 'utf8');
      }
    } catch{}
    return '';
  }

  function writeManualCookies(text) {
    const trimmed = String(text || '').trim();
    if(!trimmed) {
      try {
        fs.rmSync(manualCookiesFile, {force: true});
      } catch{}
      return;
    }
    writeAtomicText(manualCookiesFile, trimmed + '\n');
  }

  let config = {...YTDLP_DEFAULT_CONFIG};
  try {
    if(fs.existsSync(configFile)) {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      const sanitized = sanitizeConfig(parsed);
      // One-time migration: move legacy cookiesText from config.json into Login/YtDlp/Cookies/manual.txt
      if(sanitized.cookiesText && sanitized.cookiesText.trim() && !fs.existsSync(manualCookiesFile)) {
        writeManualCookies(sanitized.cookiesText);
      }
      config = {...sanitized, cookiesText: ''};
      if(parsed && typeof parsed.cookiesText === 'string' && parsed.cookiesText.trim()) {
        try {
          fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
        } catch{}
      }
    }
  } catch{}

  let accountsState = {sites: {}, customSites: []};
  try {
    if(fs.existsSync(accountsFile)) {
      const parsed = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
      if(parsed && typeof parsed === 'object') {
        accountsState = {
          sites: parsed.sites && typeof parsed.sites === 'object' ? parsed.sites : {},
          customSites: Array.isArray(parsed.customSites) ? parsed.customSites : []
        };
      }
    }
  } catch{}

  function saveAccountsState() {
    try {
      writeAtomicText(accountsFile, JSON.stringify(accountsState, null, 2));
    } catch{}
  }

  function siteNetscapePath(siteId) {
    return path.join(siteCookiesDir, `${safeSiteFilename(siteId)}.txt`);
  }

  function siteJsonPath(siteId) {
    return path.join(siteCookiesDir, `${safeSiteFilename(siteId)}.json`);
  }

  function readSiteSavedCookiesJson(siteId) {
    try {
      const file = siteJsonPath(siteId);
      if(fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if(Array.isArray(parsed)) return parsed;
      }
    } catch{}
    return [];
  }

  function buildSiteList() {
    const defs = [
      ...YTDLP_SITE_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        loginUrl: p.loginUrl,
        homeUrl: p.homeUrl,
        domains: [...p.domains],
        authCookies: [...p.authCookies],
        tier: p.tier,
        color: p.color,
        custom: false
      })),
      ...accountsState.customSites
      .filter((c) => c && c.id && c.loginUrl && Array.isArray(c.domains) && c.domains.length)
      .map((c) => ({
        id: String(c.id),
        name: String(c.name || c.domains[0]),
        loginUrl: String(c.loginUrl),
        homeUrl: String(c.homeUrl || c.loginUrl),
        domains: c.domains.map((d) => String(d)),
        authCookies: Array.isArray(c.authCookies) ? c.authCookies.map((a) => String(a)) : [],
        tier: 'custom',
        color: String(c.color || '#3390ec'),
        iconDataUrl: typeof c.iconDataUrl === 'string' && c.iconDataUrl.startsWith('data:image/') ? c.iconDataUrl : undefined,
        custom: true
      }))
    ];

    return defs.map((def) => {
      const st = accountsState.sites[def.id] || {};
      const cookieFile = siteNetscapePath(def.id);
      const hasFile = fs.existsSync(cookieFile) && (fs.statSync(cookieFile, {throwIfNoEntry: false})?.size || 0) > 0;
      let loggedIn = !!hasFile;
      let authValid = !!st.hasAuthCookie;
      // For preset sites, verify persisted cookies actually contain a real login auth cookie
      // (auto-clears any false guest-only cookies saved by earlier versions).
      // Explicit user cookie imports (`manualImport`) are always trusted.
      if(loggedIn && !def.custom && !st.manualImport) {
        const savedJson = readSiteSavedCookiesJson(def.id);
        if(savedJson.length > 0) {
          authValid = hasSiteAuthCookie(def, savedJson);
          if(!authValid) loggedIn = false;
        } else if(!st.hasAuthCookie) {
          loggedIn = false;
        }
      }
      return {
        ...def,
        loggedIn,
        enabled: st.enabled !== false,
        hasAuthCookie: loggedIn ? authValid : false,
        cookieCount: loggedIn ? (Number(st.cookieCount) || 0) : 0,
        updatedAt: loggedIn && Number(st.updatedAt) ? Number(st.updatedAt) : undefined
      };
    });
  }

  function listSitesPayload() {
    return {
      sites: buildSiteList(),
      supportsInAppLogin: typeof loginSiteHandler === 'function',
      paths: {
        loginDir,
        cookiesDir: cookiesRootDir,
        cacheDir
      }
    };
  }

  async function loginSite(siteId) {
    const id = String(siteId || '').trim();
    const site = buildSiteList().find((s) => s.id === id);
    if(!site) return {error: 'Unknown site'};
    if(typeof loginSiteHandler !== 'function') {
      return {error: 'In-app login is not supported in this runtime'};
    }
    const effectiveProxy = config.proxyMode === 'custom' ? config.proxyUrl.trim() : '';
    const savedCookies = readSiteSavedCookiesJson(site.id);
    const result = await loginSiteHandler(site, {
      proxyUrl: effectiveProxy,
      savedCookies,
      alreadyLoggedIn: site.loggedIn
    });
    if(result?.error) return {error: result.error};
    const cookies = Array.isArray(result?.cookies) ? result.cookies : [];
    const authDetected = hasSiteAuthCookie(site, cookies);
    const shouldSave = !!result?.saved && cookies.length > 0 && (site.custom ? true : authDetected);
    if(site.custom && typeof result?.faviconDataUrl === 'string' && result.faviconDataUrl.startsWith('data:image/')) {
      const customEntry = accountsState.customSites.find((c) => c.id === site.id);
      if(customEntry) {
        customEntry.iconDataUrl = result.faviconDataUrl;
        saveAccountsState();
      }
    }
    if(shouldSave) {
      const netscape = formatNetscapeCookies(cookies);
      writeAtomicText(siteNetscapePath(site.id), netscape);
      writeAtomicText(siteJsonPath(site.id), JSON.stringify(cookies));
      accountsState.sites[site.id] = {
        enabled: true,
        loggedIn: true,
        hasAuthCookie: authDetected,
        manualImport: false,
        cookieCount: cookies.length,
        updatedAt: Date.now()
      };
      saveAccountsState();
    } else if(!site.loggedIn && typeof clearSiteSessionHandler === 'function') {
      // Discard temporary guest cookies when user closed without logging in.
      await clearSiteSessionHandler(site.id).catch(() => {});
    }
    const sites = buildSiteList();
    return {
      ok: true,
      saved: shouldSave,
      cancelled: !shouldSave,
      site: sites.find((s) => s.id === site.id),
      sites
    };
  }

  async function importSiteCookies(siteId, cookiesText) {
    const id = String(siteId || '').trim();
    const site = buildSiteList().find((s) => s.id === id);
    if(!site) return {error: 'Unknown site'};
    const cookies = parseSiteCookiesInput(cookiesText, site);
    if(!cookies.length) {
      return {error: 'No valid cookies found'};
    }
    if(typeof clearSiteSessionHandler === 'function') {
      await clearSiteSessionHandler(site.id).catch(() => {});
    }
    const authDetected = hasSiteAuthCookie(site, cookies);
    const netscape = formatNetscapeCookies(cookies);
    writeAtomicText(siteNetscapePath(site.id), netscape);
    writeAtomicText(siteJsonPath(site.id), JSON.stringify(cookies));
    accountsState.sites[site.id] = {
      enabled: true,
      loggedIn: true,
      hasAuthCookie: authDetected,
      manualImport: true,
      cookieCount: cookies.length,
      updatedAt: Date.now()
    };
    saveAccountsState();
    const sites = buildSiteList();
    return {
      ok: true,
      saved: true,
      site: sites.find((s) => s.id === site.id),
      sites
    };
  }

  async function logoutSite(siteId) {
    const id = String(siteId || '').trim();
    const site = buildSiteList().find((s) => s.id === id);
    if(!site) return {error: 'Unknown site'};
    try {
      fs.rmSync(siteNetscapePath(site.id), {force: true});
      fs.rmSync(siteJsonPath(site.id), {force: true});
    } catch{}
    if(typeof clearSiteSessionHandler === 'function') {
      await clearSiteSessionHandler(site.id).catch(() => {});
    }
    accountsState.sites[site.id] = {
      enabled: accountsState.sites[site.id]?.enabled !== false,
      loggedIn: false,
      hasAuthCookie: false,
      cookieCount: 0,
      updatedAt: 0
    };
    saveAccountsState();
    return {ok: true, sites: buildSiteList()};
  }

  function setSiteEnabled(siteId, enabled) {
    const id = String(siteId || '').trim();
    const site = buildSiteList().find((s) => s.id === id);
    if(!site) return {error: 'Unknown site'};
    accountsState.sites[site.id] = {
      ...(accountsState.sites[site.id] || {}),
      enabled: !!enabled
    };
    saveAccountsState();
    return {ok: true, sites: buildSiteList()};
  }

  async function addCustomSite(payload = {}) {
    let rawUrl = String(payload.url || '').trim();
    if(!rawUrl) return {error: 'Invalid URL'};
    if(!/^https?:\/\//i.test(rawUrl)) {
      rawUrl = 'https://' + rawUrl;
    }
    if(!isValidHttpUrl(rawUrl)) return {error: 'Invalid URL'};
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const rootDomain = extractRootDomain(host);
    if(!rootDomain) return {error: 'Invalid URL'};

    const existing = buildSiteList().find((s) => s.domains.some((d) => d.toLowerCase() === rootDomain));
    if(existing) {
      return {ok: true, alreadyExists: true, site: existing, sites: buildSiteList()};
    }

    const slug = rootDomain.replace(/[^a-z0-9-]/g, '-').slice(0, 48);
    const id = `custom-${slug}`;
    const displayName = String(payload.name || '').trim().slice(0, 48) || rootDomain;
    const domains = Array.from(new Set([rootDomain, host].filter(Boolean)));
    const homeUrl = `${parsed.protocol}//${parsed.host}/`;
    const effectiveProxy = config.proxyMode === 'custom' ? config.proxyUrl.trim() : '';
    const iconDataUrl = await fetchSiteFavicon(homeUrl, parsed.href, effectiveProxy).catch(() => undefined);
    const entry = {
      id,
      name: displayName,
      loginUrl: parsed.href,
      homeUrl,
      domains,
      authCookies: [],
      color: '#3390ec',
      ...(typeof iconDataUrl === 'string' && iconDataUrl.startsWith('data:image/') ? {iconDataUrl} : {})
    };
    accountsState.customSites.push(entry);
    accountsState.sites[id] = {enabled: true, loggedIn: false, hasAuthCookie: false, cookieCount: 0};
    saveAccountsState();
    const sites = buildSiteList();
    return {ok: true, site: sites.find((s) => s.id === id), sites};
  }

  async function removeCustomSite(siteId) {
    const id = String(siteId || '').trim();
    const idx = accountsState.customSites.findIndex((c) => c.id === id);
    if(idx < 0) return {error: 'Custom site not found'};
    await logoutSite(id);
    accountsState.customSites.splice(idx, 1);
    delete accountsState.sites[id];
    saveAccountsState();
    return {ok: true, sites: buildSiteList()};
  }

  function measureDirectorySize(dir) {
    let total = 0;
    try {
      const info = fs.lstatSync(dir, {throwIfNoEntry: false});
      if(!info || info.isSymbolicLink() || !info.isDirectory()) return 0;
      for(const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if(entry.isSymbolicLink()) continue;
        const child = path.join(dir, entry.name);
        if(entry.isDirectory()) total += measureDirectorySize(child);
        else if(entry.isFile()) total += fs.statSync(child, {throwIfNoEntry: false})?.size || 0;
      }
    } catch{}
    return total;
  }

  async function clearCache() {
    const beforeBytes = measureDirectorySize(cacheDir);
    if(typeof clearWebSessionsCacheHandler === 'function') {
      await clearWebSessionsCacheHandler().catch(() => {});
    }
    const activeCookieFiles = new Set(
      Array.from(activeChildren.values()).map((entry) => entry.cookiesFile).filter(Boolean)
    );
    for(const sub of ['yt-dlp', 'deno', 'Temp', 'Cookies', 'WebSessions']) {
      const target = path.join(cacheDir, sub);
      if(!fs.existsSync(target)) continue;
      if(sub === 'Temp') {
        for(const entry of fs.readdirSync(target, {withFileTypes: true})) {
          const child = path.join(target, entry.name);
          if(activeCookieFiles.has(child)) continue;
          try {
            fs.rmSync(child, {recursive: true, force: true});
          } catch{}
        }
      } else {
        try {
          fs.rmSync(target, {recursive: true, force: true});
        } catch{}
      }
    }
    for(const dir of [isolatedDirs.ytdlpCache, isolatedDirs.denoCache, isolatedDirs.temp]) {
      fs.mkdirSync(dir, {recursive: true});
    }
    const afterBytes = measureDirectorySize(cacheDir);
    return {ok: true, clearedBytes: Math.max(0, beforeBytes - afterBytes)};
  }

  let tasks = [];
  try {
    if(fs.existsSync(historyFile)) {
      const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      if(Array.isArray(saved)) {
        tasks = saved.slice(0, MAX_TASKS).map((item) => {
          const active = ACTIVE.includes(item.status);
          return {
            ...item,
            status: active ? 'cancelled' : item.status,
            error: item.status === 'sending' ? 'Unconfirmed' : item.error,
            speed: 0,
            eta: undefined,
            stage: active ? '' : item.stage
          };
        });
      }
    }
  } catch{}

  const activeChildren = new Map();
  const previews = new Map();
  function workDir(task) {
    if(!/^[a-f0-9-]{36}$/.test(task.id)) throw new Error('Invalid');
    return path.resolve(cacheDir, 'Transfers', task.id);
  }
  function release(task, attempts = 3) {
    if(!task.request?.transfer) return;
    previews.delete(task.id);
    if(!activeChildren.has(task.id)) {
      // Antivirus software and video preview handles can briefly hold a Windows file.
      const dir = workDir(task);
      try {
        fs.rmSync(dir, {recursive: true, force: true});
      } catch{
        if(attempts) setTimeout(() => {
          if(!ACTIVE.includes(task.status)) release(task, attempts - 1);
        }, 250).unref();
      }
      delete task.outputPath;
    }
  }
  function validOutput(task, file) {
    return file && path.dirname(path.resolve(file)) === workDir(task) &&
      fs.lstatSync(file, {throwIfNoEntry: false})?.isFile();
  }
  function media(url, range, signal) {
    if(!url.startsWith('/_guangya/media/ytdlp-')) return;
    const task = tasks.find(t => previews.get(t.id) === url && t.status === 'uploading');
    if(!task || !validOutput(task, task.outputPath)) return new Response(null, {status: 404});
    return require('../drive/media.cjs').localVideo(task.outputPath, task.fileSize, range, signal);
  }

  // Only the task's private staging directory is readable. Never accept a path from IPC.
  async function transfer(id, {action, offset, length, error, verify} = {}) {
    const task = tasks.find(t => t.id === id);
    if(!task?.request?.transfer || !ACTIVE.includes(task.status)) return {error: 'Inactive'};
    const ready = task.status === 'uploading';
    if(action === 'read') {
      if(!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length <= 0 || length > 5 * 1024 * 1024) return {error: 'Invalid'};
      const prefix = activeChildren.get(id)?.prefix;
      const file = ready ? task.outputPath : prefix?.file;
      const size = ready ? task.fileSize : prefix?.size;
      const name = ready ? task.outputName : prefix?.name;
      const result = {ready, size, name};
      if(!verify) {
        task.uploaded = offset;
        if(ready) task.progress = Math.min(99, Math.floor(offset / size * 100));
      }
      // Estimates, incomplete parts and the committing tail never leave the device.
      if(!ready && (!prefix || offset + length >= size || offset + length > task.downloadedBytes)) return result;
      if(!validOutput(task, file)) return ready ? {error: 'Storage'} : result;
      if(offset >= size) return result;
      const handle = await fs.promises.open(file, 'r').catch(() => null);
      if(!handle) return ready ? {error: 'Storage'} : result;
      try {
        const count = Math.min(size - offset, length);
        const {bytesRead, buffer} = await handle.read(Buffer.alloc(count), 0, count, offset);
        if(bytesRead !== count) return ready ? {error: 'Storage'} : result;
        if(!ready) task.streamed = true;
        return {...result, bytes: buffer};
      } finally {
        await handle.close();
      }
    }
    if(action === 'media' && ready) {
      const url = '/_guangya/media/ytdlp-' + randomUUID();
      previews.set(id, url);
      return {url};
    }
    if(action === 'commit' && ready) {
      task.status = 'sending';
      task.progress = 99;
      task.uploaded = task.fileSize;
    } else if(action === 'complete' && task.status === 'sending') {
      task.status = 'completed';
      task.progress = 100;
      task.uploaded = task.fileSize;
      release(task);
    } else if(action === 'fail') {
      const entry = activeChildren.get(id);
      if(entry) {
        entry.failed = true;
        killProcessTree(entry.child);
      }
      task.status = 'failed';
      task.error = String(error || 'Failed').slice(0, 200);
      previews.delete(id);
    } else return {error: 'Inactive'};
    task.updatedAt = Date.now();
    saveTasks();
    return {};
  }
  let cachedStatus = null;

  function saveConfig() {
    try {
      fs.mkdirSync(dataDir, {recursive: true});
      fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    } catch{}
  }

  function saveTasks() {
    try {
      fs.mkdirSync(dataDir, {recursive: true});
      fs.writeFileSync(historyFile, JSON.stringify(tasks.slice(0, MAX_TASKS)));
    } catch{}
  }

  function getStatus(force = false) {
    if(!force && cachedStatus && cachedStatus.available) {
      return {...cachedStatus, defaultDownloadDir};
    }
    const ytdlp = probeVersion(ytdlpBin, ['--version'], childEnv, 'ytdlp');
    const ffmpeg = probeVersion(ffmpegBin, ['-version'], childEnv, 'ffmpeg');
    const jsRuntime = {...probeVersion(denoBin, ['--version'], childEnv, 'deno'), name: 'deno'};
    const available = !!(ytdlp.ready && ffmpeg.ready && jsRuntime.ready);
    cachedStatus = {
      available,
      platform,
      bundled: true,
      ytdlp,
      ffmpeg,
      jsRuntime,
      defaultDownloadDir
    };
    return cachedStatus;
  }

  function buildBaseArgs(proxyOverride, cookiesFile) {
    const args = [
      '--ignore-config',
      '--no-config-locations',
      '--cache-dir', path.join(cacheDir, 'yt-dlp'),
      '--ffmpeg-location', binDir,
      '--no-js-runtimes',
      '--js-runtimes', `deno:${denoBin}`,
      '--no-color',
      '--encoding', 'utf-8'
    ];
    const effectiveProxy = typeof proxyOverride === 'string' && proxyOverride.trim() ?
      proxyOverride.trim() :
      (config.proxyMode === 'custom' ? config.proxyUrl.trim() : '');
    // Always pass --proxy (empty string forces direct connection, ignoring host system proxy)
    args.push('--proxy', effectiveProxy);
    if(cookiesFile) {
      args.push('--cookies', cookiesFile);
    }
    return args;
  }

  function writeTempCookies(text) {
    const trimmed = String(text || '').trim();
    if(!trimmed) return '';
    fs.mkdirSync(isolatedDirs.temp, {recursive: true});
    const file = path.join(isolatedDirs.temp, `cookies-${randomUUID()}.txt`);
    fs.writeFileSync(file, trimmed + '\n', {encoding: 'utf8', mode: 0o600});
    return file;
  }

  function resolveCookiesForUrl(url, explicitCookiesText) {
    if(typeof explicitCookiesText === 'string' && explicitCookiesText.trim()) {
      return writeTempCookies(explicitCookiesText);
    }
    const source = config.cookieSource || 'auto';
    if(source === 'none') return '';

    if(source === 'sites' || source === 'auto') {
      const enabledLoggedSites = buildSiteList().filter((s) => s.loggedIn && s.enabled);
      const matched = matchSiteForUrl(url, enabledLoggedSites);
      if(matched) {
        try {
          const content = fs.readFileSync(siteNetscapePath(matched.id), 'utf8').trim();
          if(content) return writeTempCookies(content);
        } catch{}
      }
      if(source === 'sites') return '';
    }

    if(source === 'manual' || source === 'auto') {
      const manual = readManualCookies().trim();
      if(manual) return writeTempCookies(manual);
    }
    return '';
  }

  function cleanupTempCookies(file) {
    if(!file) return;
    try {
      fs.unlinkSync(file);
    } catch{}
  }

  async function inspect(req = {}) {
    const url = String(req.url || '').trim();
    if(!isValidHttpUrl(url)) return {error: 'Invalid URL'};
    const st = getStatus();
    if(!st.ytdlp.ready) return {error: 'Built-in yt-dlp binary is missing'};

    const cookiesFile = resolveCookiesForUrl(url, req.cookiesText);
    const wantPlaylist = req.playlist !== false;
    const args = [
      ...buildBaseArgs(req.proxy, cookiesFile),
      '--dump-single-json',
      ...(wantPlaylist ? ['--yes-playlist', '--flat-playlist', '--playlist-end', '200'] : ['--no-playlist']),
      '--skip-download',
      '--no-warnings',
      '--',
      url
    ];

    try {
      const output = await new Promise((resolve, reject) => {
        const child = spawn(ytdlpBin, args, {env: childEnv, windowsHide: true});
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          killProcessTree(child);
          reject(new Error('Inspect timed out'));
        }, 45000);
        child.stdout.on('data', (chunk) => {
          stdout += chunk.toString('utf8');
          if(stdout.length > 25 * 1024 * 1024) {
            killProcessTree(child);
            reject(new Error('Metadata response too large'));
          }
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8');
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if(code === 0 && stdout.trim()) {
            resolve(stdout.trim());
          } else {
            reject(new Error(stderr.trim().split(/\r?\n/).pop() || `yt-dlp exited with code ${code}`));
          }
        });
      });

      const info = JSON.parse(output);
      // Channel URLs (e.g. youtube.com/@channel) may return nested playlist tabs (Videos/Shorts/Live).
      let rawEntries = Array.isArray(info.entries) ? info.entries : [];
      if(rawEntries.length > 0 && rawEntries[0]?._type === 'playlist' && Array.isArray(rawEntries[0].entries)) {
        rawEntries = rawEntries.flatMap((tab) => Array.isArray(tab?.entries) ? tab.entries : []);
      }
      const isPlaylist = wantPlaylist && (info._type === 'playlist' || rawEntries.length > 0);
      const thumbUrl = info.thumbnail || (Array.isArray(info.thumbnails) ? info.thumbnails[info.thumbnails.length - 1]?.url : undefined);
      const effectiveProxy = typeof req.proxy === 'string' && req.proxy.trim() ?
        req.proxy.trim() :
        (config.proxyMode === 'custom' ? config.proxyUrl.trim() : '');
      const thumbnailDataUrl = await fetchThumbnailDataUrl(thumbUrl, effectiveProxy, info.webpage_url || url);

      if(isPlaylist) {
        const parentExtractor = String(info.extractor_key || info.extractor || '').toLowerCase();
        const entries = rawEntries.slice(0, 200).map((e, idx) => {
          const eid = e?.id ? String(e.id) : '';
          const title = String(e?.title || `Item #${idx + 1}`);
          const ieKey = String(e?.ie_key || parentExtractor).toLowerCase();
          let entryUrl = String(e?.webpage_url || e?.url || '').trim();
          if(!isValidHttpUrl(entryUrl)) {
            if(eid && ieKey.includes('youtube')) {
              entryUrl = `https://www.youtube.com/watch?v=${eid}`;
            } else {
              entryUrl = String(info.webpage_url || url);
            }
          }
          const unavailable = title === '[Deleted video]' || title === '[Private video]' || title === '[Unavailable video]';
          return {
            id: eid || undefined,
            index: idx + 1,
            title,
            url: entryUrl,
            uploader: e?.uploader || e?.channel ? String(e.uploader || e.channel) : undefined,
            duration: Number(e?.duration) || undefined,
            thumbnail: e?.thumbnail ? String(e.thumbnail) : undefined,
            unavailable: unavailable || undefined
          };
        });
        const playlistMeta = {
          title: String(info.title || url),
          uploader: info.uploader || info.channel ? String(info.uploader || info.channel) : undefined,
          playlistCount: Number(info.playlist_count) || entries.length
        };
        if(parentExtractor.includes('bilibili')) {
          await enrichBilibiliPlaylist(String(info.webpage_url || url), entries, playlistMeta, effectiveProxy);
        }
        return {
          isPlaylist: true,
          id: info.id ? String(info.id) : undefined,
          title: playlistMeta.title,
          uploader: playlistMeta.uploader,
          extractor: info.extractor_key || info.extractor ? String(info.extractor_key || info.extractor) : undefined,
          webpageUrl: String(info.webpage_url || url),
          thumbnail: thumbUrl,
          thumbnailDataUrl,
          playlistCount: playlistMeta.playlistCount,
          entries
        };
      }

      return {
        isPlaylist: false,
        id: info.id ? String(info.id) : undefined,
        title: String(info.title || url),
        uploader: info.uploader || info.channel ? String(info.uploader || info.channel) : undefined,
        extractor: info.extractor_key || info.extractor ? String(info.extractor_key || info.extractor) : undefined,
        webpageUrl: String(info.webpage_url || url),
        thumbnail: thumbUrl,
        thumbnailDataUrl,
        duration: Number(info.duration) || undefined,
        formats: normalizeFormats(info.formats),
        subtitles: normalizeSubtitles(info.subtitles, info.automatic_captions)
      };
    } catch(err) {
      return {error: err.message || 'Inspect failed'};
    } finally {
      cleanupTempCookies(cookiesFile);
    }
  }

  function buildDownloadArgs(task, cookiesFile) {
    const req = task.request;
    const args = [
      ...buildBaseArgs(req.proxy, cookiesFile),
      '--newline',
      '--progress',
      '--progress-template', `download:${PROGRESS_PREFIX}%(progress)j`,
      '--print', `after_move:${FINAL_PREFIX}%(filepath)s`,
      '--windows-filenames',
      '--continue'
    ];
    const safePlaylistItems = typeof req.playlistItems === 'string' ?
      req.playlistItems.replace(/[^0-9,:-]/g, '') : '';
    if(safePlaylistItems) {
      args.push('--yes-playlist', '--playlist-items', safePlaylistItems);
    } else {
      args.push('--no-playlist');
    }

    const outDir = req.transfer ? workDir(task) : task.downloadDir || defaultDownloadDir;
    fs.mkdirSync(outDir, {recursive: true});
    const template = sanitizeFilenameTemplate(req.filenameTemplate || config.filenameTemplate);
    args.push('-P', outDir, '-o', template);

    if(req.mode === 'audio') {
      args.push('-f', 'bestaudio/best', '-x');
      if(req.audioFormat && req.audioFormat !== 'best') {
        args.push('--audio-format', req.audioFormat);
      }
      args.push('--audio-quality', '0');
    } else if(req.mode === 'custom' && req.formatId) {
      const safeId = String(req.formatId).replace(/[^a-zA-Z0-9._+-]/g, '');
      if(safeId) {
        args.push('-f', `${safeId}+bestaudio/${safeId}/best`);
      } else {
        args.push('-f', 'bestvideo+bestaudio/best');
      }
      if(req.videoContainer && req.videoContainer !== 'auto') {
        args.push('--merge-output-format', req.videoContainer);
      }
    } else {
      const h = Number(req.quality);
      const limit = h > 0 ? '[height<=' + h + ']' : '';
      let format = 'bestvideo' + limit + '+bestaudio/best' + limit + (limit ? '/best' : '');
      if(progressive(req)) {
        args.push('--print', 'before_dl:' + SOURCE_PREFIX + '%(protocol)s', '--no-simulate');
        format = 'best[protocol^=http]' + limit + '/' + format;
      }
      args.push('-f', format);
      if(req.videoContainer && req.videoContainer !== 'auto') {
        args.push('--merge-output-format', req.videoContainer);
      }
    }

    if(req.subtitles && req.subtitles !== 'none') {
      args.push('--write-subs', '--write-auto-subs');
      args.push('--sub-langs', req.subtitles === 'all' ? 'all' : 'zh.*,en.*');
      if(req.embedSubtitles) args.push('--embed-subs');
    }
    if(req.embedMetadata !== false) args.push('--embed-metadata');
    if(req.embedThumbnail) args.push('--embed-thumbnail');

    args.push('--', req.url);
    return args;
  }

  function appendLog(task, line) {
    if(!line) return;
    task.logs ||= [];
    task.logs.push(line.slice(0, 400));
    if(task.logs.length > MAX_LOGS) {
      task.logs.splice(0, task.logs.length - MAX_LOGS);
    }
  }

  function pumpQueue() {
    const limit = Math.max(1, Math.min(5, config.maxConcurrent || 2));
    while(activeChildren.size < limit) {
      const next = [...tasks].reverse().find((t) => t.status === 'queued');
      if(!next) break;
      startTask(next);
    }
  }

  function startTask(task) {
    const st = getStatus();
    if(!st.ytdlp.ready) {
      task.status = 'failed';
      task.error = 'Built-in yt-dlp binary is missing';
      task.updatedAt = Date.now();
      saveTasks();
      return;
    }

    task.status = 'fetching';
    task.progress = 0;
    task.speed = 0;
    task.eta = undefined;
    task.error = undefined;
    task.stage = '';
    task.updatedAt = Date.now();
    saveTasks();

    const cookiesFile = resolveCookiesForUrl(task.request.url, task.request.cookiesText);
    const args = buildDownloadArgs(task, cookiesFile);
    const child = spawn(ytdlpBin, args, {env: childEnv, windowsHide: true});
    activeChildren.set(task.id, {child, cancelled: false, cookiesFile});

    let lastDestination = '';
    const handleLine = (raw) => {
      const line = raw.trim();
      const entry = activeChildren.get(task.id);
      if(!line || !entry || entry.cancelled || entry.failed) return;
      if(line.startsWith(SOURCE_PREFIX)) {
        entry.direct = progressive(task.request) && /^https?$/.test(line.slice(SOURCE_PREFIX.length));
        return;
      }
      if(line.startsWith(PROGRESS_PREFIX)) {
        try {
          const p = JSON.parse(line.slice(PROGRESS_PREFIX.length));
          const downloaded = Number(p.downloaded_bytes) || 0;
          const total = Number(p.total_bytes || p.total_bytes_estimate) || 0;
          if(entry.direct && Number.isSafeInteger(p.total_bytes) && p.total_bytes > 0 &&
            p.tmpfilename && p.tmpfilename === p.filename + '.part') {
            entry.prefix = {file: p.tmpfilename, name: path.basename(p.filename), size: p.total_bytes};
            task.outputName = entry.prefix.name;
          }
          task.status = 'downloading';
          task.stage = '';
          task.downloadedBytes = downloaded;
          if(total > 0) {
            task.totalBytes = total;
            task.progress = Math.max(0, Math.min(99, Math.round((downloaded / total) * 1000) / 10));
          }
          task.speed = Number(p.speed) || 0;
          task.eta = Number.isFinite(Number(p.eta)) ? Number(p.eta) : undefined;
          task.updatedAt = Date.now();
        } catch{}
        return;
      }
      if(line.startsWith(FINAL_PREFIX)) {
        const finalPath = line.slice(FINAL_PREFIX.length).trim();
        if(finalPath) {
          task.outputPath = finalPath;
          task.outputName = path.basename(finalPath);
          const stat = fs.statSync(finalPath, {throwIfNoEntry: false});
          if(stat?.isFile()) task.fileSize = stat.size;
        }
        return;
      }
      appendLog(task, line);
      const destMatch = line.match(/^\[download\] Destination:\s+(.+)$/);
      if(destMatch) {
        lastDestination = destMatch[1].trim();
        task.outputName = path.basename(lastDestination);
      }
      const alreadyMatch = line.match(/^\[download\]\s+(.+?)\s+has already been downloaded$/);
      if(alreadyMatch) {
        lastDestination = alreadyMatch[1].trim();
        if(!task.request.transfer) task.outputPath = lastDestination;
        task.outputName = path.basename(lastDestination);
      }
      const mergeMatch = line.match(/^\[Merger\] Merging formats into "(.+)"$/);
      if(mergeMatch) {
        lastDestination = mergeMatch[1].trim();
        task.status = 'processing';
        task.stage = 'Merging';
        task.progress = 99;
      } else if(/^\[(ExtractAudio|Fixup|EmbedSubtitle|Metadata|EmbedThumbnail|VideoRemuxer)\]/.test(line)) {
        task.status = 'processing';
        task.stage = line.slice(1, line.indexOf(']'));
        task.progress = 99;
      }
      task.updatedAt = Date.now();
    };

    const rlOut = readline.createInterface({input: child.stdout, crlfDelay: Infinity});
    const rlErr = readline.createInterface({input: child.stderr, crlfDelay: Infinity});
    rlOut.on('line', handleLine);
    rlErr.on('line', handleLine);

    child.on('error', (err) => {
      const entry = activeChildren.get(task.id);
      activeChildren.delete(task.id);
      cleanupTempCookies(cookiesFile);
      if(!entry?.cancelled) {
        task.status = 'failed';
        task.error = err.message;
        task.updatedAt = Date.now();
        saveTasks();
      }
      pumpQueue();
    });

    child.on('close', (code) => {
      const entry = activeChildren.get(task.id);
      if(!entry) return;
      activeChildren.delete(task.id);
      cleanupTempCookies(cookiesFile);
      task.speed = 0;
      task.eta = undefined;
      if(entry?.cancelled) {
        task.status = 'cancelled';
        task.stage = '';
        release(task);
      } else if(entry.failed) {
        task.status = 'failed';
      } else if(code === 0) {
        // For transfers only the after_move marker identifies the finished media.
        if(!task.request.transfer && !task.outputPath && lastDestination && fs.existsSync(lastDestination)) {
          task.outputPath = lastDestination;
          task.outputName = path.basename(lastDestination);
        }
        if(task.outputPath) {
          const stat = fs.statSync(task.outputPath, {throwIfNoEntry: false});
          if(stat?.isFile()) task.fileSize = stat.size;
        }
        if(task.request.transfer && (!validOutput(task, task.outputPath) || !task.fileSize)) {
          task.status = 'failed';
          task.error = 'Storage';
        } else {
          task.status = task.request.transfer ? 'uploading' : 'completed';
          task.progress = task.request.transfer ? Math.floor((task.uploaded || 0) / task.fileSize * 100) : 100;
        }
        task.stage = '';
      } else {
        task.status = 'failed';
        const errLine = [...(task.logs || [])].reverse().find((l) => /ERROR:/i.test(l)) ||
          (task.logs || []).slice(-1)[0] ||
          `yt-dlp exited with code ${code}`;
        task.error = errLine.replace(/^ERROR:\s*/i, '');
      }
      task.updatedAt = Date.now();
      saveTasks();
      pumpQueue();
    });
  }

  function enqueue(req = {}) {
    if(req.transfer && platform !== 'desktop') return {error: 'Unsupported'};
    const url = String(req.url || '').trim();
    if(!isValidHttpUrl(url)) return {error: 'Invalid URL'};
    if(tasks.length >= MAX_TASKS) {
      const index = tasks.findLastIndex(t => !ACTIVE.includes(t.status));
      if(index < 0) return {error: 'Queue full'};
      release(tasks.splice(index, 1)[0]);
    }
    const now = Date.now();
    const dir = typeof req.downloadDir === 'string' && req.downloadDir.trim() ?
      req.downloadDir.trim() :
      (config.downloadDir || defaultDownloadDir);
    const task = {
      id: randomUUID(),
      url,
      title: String(req.title || url),
      thumbnailDataUrl: typeof req.thumbnailDataUrl === 'string' && req.thumbnailDataUrl.startsWith('data:image/') ?
        req.thumbnailDataUrl : undefined,
      extractor: req.extractor ? String(req.extractor) : undefined,
      status: 'queued',
      progress: 0,
      downloadDir: dir,
      logs: [],
      request: {
        ...req,
        url,
        mode: req.mode === 'audio' || req.mode === 'custom' ? req.mode : 'video'
      },
      createdAt: now,
      updatedAt: now
    };
    tasks.unshift(task);
    saveTasks();
    pumpQueue();
    return task;
  }

  function cancel(id) {
    const task = tasks.find((t) => t.id === id);
    if(!task || !ACTIVE.includes(task.status) || task.status === 'sending') return {ok: false};
    const running = activeChildren.get(id);
    if(running) {
      running.cancelled = true;
      killProcessTree(running.child);
    }
    task.status = 'cancelled';
    release(task);
    task.speed = 0;
    task.eta = undefined;
    task.stage = '';
    task.updatedAt = Date.now();
    saveTasks();
    pumpQueue();
    return {ok: true};
  }

  function retry(id) {
    const task = tasks.find((t) => t.id === id);
    if(!task) return {error: 'Not found'};
    if(activeChildren.has(id) || ACTIVE.includes(task.status) || task.status === 'completed') return {error: 'Inactive'};
    const cached = task.request.transfer && validOutput(task, task.outputPath) && fs.statSync(task.outputPath).size === task.fileSize;
    task.status = cached ? 'uploading' : 'queued';
    task.uploaded = 0;
    delete task.streamed;
    if(!cached) {
      delete task.outputPath;
      delete task.fileSize;
    }
    task.progress = 0;
    task.error = undefined;
    task.logs = [];
    task.stage = '';
    task.updatedAt = Date.now();
    saveTasks();
    pumpQueue();
    return task;
  }

  function remove(id) {
    if(activeChildren.has(id)) cancel(id);
    const idx = tasks.findIndex((t) => t.id === id);
    if(idx >= 0) {
      if(tasks[idx].status === 'sending') return {ok: false};
      release(tasks[idx]);
      tasks.splice(idx, 1);
      saveTasks();
      return {ok: true};
    }
    return {ok: false};
  }

  function clear(scope = 'completed', account) {
    tasks = tasks.filter((t) => {
      if(account && t.request?.transfer && t.request.transfer.account !== account) return true;
      if(activeChildren.has(t.id) || ACTIVE.includes(t.status)) return true;
      const remove = scope === 'all' || (scope === 'failed' ? ['failed', 'cancelled'].includes(t.status) : t.status === 'completed');
      if(remove) release(t);
      return !remove;
    });
    saveTasks();
    return {tasks};
  }

  async function openFile(id, showInFolder = false) {
    const task = tasks.find((t) => t.id === id);
    if(!task) return false;
    const target = task.outputPath && fs.existsSync(task.outputPath) ?
      task.outputPath :
      (task.downloadDir && fs.existsSync(task.downloadDir) ? task.downloadDir : '');
    if(!target) return false;
    if(showInFolder && showLocalInFolder) {
      showLocalInFolder(target);
      return true;
    }
    if(openLocalPath) {
      return !!(await openLocalPath(target));
    }
    return false;
  }

  async function pickDir(currentDir) {
    if(!pickDirectory) return null;
    const chosen = await pickDirectory(currentDir || config.downloadDir || defaultDownloadDir);
    return chosen || null;
  }

  function getConfig() {
    return {...config, cookiesText: readManualCookies()};
  }

  function setConfig(patch = {}) {
    const obj = patch && typeof patch === 'object' ? patch : {};
    if(Object.prototype.hasOwnProperty.call(obj, 'cookiesText')) {
      writeManualCookies(obj.cookiesText);
    }
    const merged = sanitizeConfig({...config, ...obj});
    config = {...merged, cookiesText: ''};
    saveConfig();
    pumpQueue();
    return getConfig();
  }

  async function dispatch(op, payload = {}) {
    switch(op) {
      case 'status': return getStatus(true);
      case 'inspect': return await inspect(payload.options || payload);
      case 'download': return enqueue(payload.options || payload);
      case 'transfer': return platform === 'desktop' ? transfer(payload.id, payload.command) : {error: 'Unsupported'};
      case 'list': return {tasks};
      case 'cancel': return cancel(payload.id);
      case 'retry': return retry(payload.id);
      case 'remove': return remove(payload.id);
      case 'clear': return clear(payload.scope, payload.account);
      case 'pickDir': return await pickDir(payload.currentDir);
      case 'openFile': return await openFile(payload.id, !!payload.showInFolder);
      case 'getConfig': return getConfig();
      case 'setConfig': return setConfig(payload.patch || payload);
      case 'listSites': return listSitesPayload();
      case 'loginSite': return await loginSite(payload.siteId);
      case 'importSiteCookies': return await importSiteCookies(payload.siteId, payload.cookiesText);
      case 'logoutSite': return await logoutSite(payload.siteId);
      case 'setSiteEnabled': return setSiteEnabled(payload.siteId, !!payload.enabled);
      case 'addCustomSite': return await addCustomSite(payload);
      case 'removeCustomSite': return await removeCustomSite(payload.siteId);
      case 'clearCache': return await clearCache();
      default: return {error: 'Unsupported operation'};
    }
  }

  function shutdown() {
    for(const entry of activeChildren.values()) {
      entry.cancelled = true;
      killProcessTree(entry.child);
      cleanupTempCookies(entry.cookiesFile);
    }
    activeChildren.clear();
  }

  return {dispatch, shutdown, getStatus, clearCache, resolveCookiesForUrl, media};
}

// Localhost-only HTTP middleware for Vite dev server & server.js
function middleware() {
  const service = createYtDlpService({platform: 'web'});
  return async(req, res, next) => {
    if(req.url !== '/__tools/ytdlp' || req.method !== 'POST') return next();
    const host = String(req.headers.host || '').split(':')[0];
    if(!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
      res.statusCode = 403;
      res.end('Localhost only');
      return;
    }
    try {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if(total > 2 * 1024 * 1024) {
          res.statusCode = 413;
          res.end('Payload too large');
          return;
        }
        chunks.push(chunk);
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const result = await service.dispatch(body.op, body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    } catch(err) {
      res.statusCode = 500;
      res.end(JSON.stringify({error: err.message || 'Failed'}));
    }
  };
}

module.exports = {createYtDlpService, middleware};
