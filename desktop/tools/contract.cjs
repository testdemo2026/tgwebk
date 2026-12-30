// Canonical yt-dlp tool bridge contract shared across Desktop (Electron),
// Android (Kotlin + youtubedl-android), and local Web dev middleware.

const YTDLP_METHODS = Object.freeze([
  'status',
  'inspect',
  'download',
  'transfer',
  'list',
  'cancel',
  'retry',
  'remove',
  'clear',
  'pickDir',
  'openFile',
  'getConfig',
  'setConfig',
  'listSites',
  'loginSite',
  'importSiteCookies',
  'logoutSite',
  'setSiteEnabled',
  'addCustomSite',
  'removeCustomSite',
  'clearCache'
]);

const YTDLP_SITE_PRESETS = Object.freeze([
  Object.freeze({
    id: 'youtube',
    name: 'YouTube',
    loginUrl: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
    homeUrl: 'https://www.youtube.com/',
    domains: Object.freeze(['youtube.com', 'youtu.be', 'music.youtube.com', 'google.com', 'googlevideo.com']),
    authCookies: Object.freeze(['SAPISID', '__Secure-3PAPISID', 'SSID', 'HSID']),
    tier: 'primary',
    color: '#ff0033'
  }),
  Object.freeze({
    id: 'bilibili',
    name: 'Bilibili',
    loginUrl: 'https://passport.bilibili.com/login',
    homeUrl: 'https://www.bilibili.com/',
    domains: Object.freeze(['bilibili.com', 'b23.tv', 'bilivideo.com', 'bilivideo.cn']),
    authCookies: Object.freeze(['SESSDATA', 'DedeUserID']),
    tier: 'primary',
    color: '#fb7299'
  }),
  Object.freeze({
    id: 'douyin',
    name: 'Douyin',
    loginUrl: 'https://www.douyin.com/',
    homeUrl: 'https://www.douyin.com/',
    domains: Object.freeze(['douyin.com', 'iesdouyin.com']),
    authCookies: Object.freeze(['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt']),
    tier: 'primary',
    color: '#111827'
  }),
  Object.freeze({
    id: 'xiaohongshu',
    name: 'Xiaohongshu',
    loginUrl: 'https://www.xiaohongshu.com/',
    homeUrl: 'https://www.xiaohongshu.com/',
    domains: Object.freeze(['xiaohongshu.com', 'xhslink.com']),
    authCookies: Object.freeze(['id_token', 'customer-sso-sid', 'web_session']),
    tier: 'primary',
    color: '#ff2442'
  }),
  Object.freeze({
    id: 'instagram',
    name: 'Instagram',
    loginUrl: 'https://www.instagram.com/accounts/login/',
    homeUrl: 'https://www.instagram.com/',
    domains: Object.freeze(['instagram.com']),
    authCookies: Object.freeze(['sessionid', 'ds_user_id']),
    tier: 'primary',
    color: '#e1306c'
  }),
  Object.freeze({
    id: 'x',
    name: 'X (Twitter)',
    loginUrl: 'https://x.com/i/flow/login',
    homeUrl: 'https://x.com/home',
    domains: Object.freeze(['x.com', 'twitter.com']),
    authCookies: Object.freeze(['auth_token']),
    tier: 'primary',
    color: '#0f1419'
  }),
  Object.freeze({
    id: 'tiktok',
    name: 'TikTok',
    loginUrl: 'https://www.tiktok.com/login',
    homeUrl: 'https://www.tiktok.com/',
    domains: Object.freeze(['tiktok.com']),
    authCookies: Object.freeze(['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt']),
    tier: 'more',
    color: '#010101'
  }),
  Object.freeze({
    id: 'facebook',
    name: 'Facebook',
    loginUrl: 'https://www.facebook.com/login/',
    homeUrl: 'https://www.facebook.com/',
    domains: Object.freeze(['facebook.com', 'fb.watch', 'fb.com']),
    authCookies: Object.freeze(['c_user', 'xs']),
    tier: 'more',
    color: '#1877f2'
  }),
  Object.freeze({
    id: 'weibo',
    name: 'Weibo',
    loginUrl: 'https://passport.weibo.com/sso/signin?url=https%3A%2F%2Fweibo.com%2F',
    homeUrl: 'https://weibo.com/',
    domains: Object.freeze(['weibo.com', 'weibo.cn']),
    authCookies: Object.freeze(['SSOLoginState', 'SCF', 'ALF']),
    tier: 'more',
    color: '#e6162d'
  }),
  Object.freeze({
    id: 'twitch',
    name: 'Twitch',
    loginUrl: 'https://www.twitch.tv/login',
    homeUrl: 'https://www.twitch.tv/',
    domains: Object.freeze(['twitch.tv']),
    authCookies: Object.freeze(['auth-token']),
    tier: 'more',
    color: '#9146ff'
  }),
  Object.freeze({
    id: 'niconico',
    name: 'Niconico',
    loginUrl: 'https://account.nicovideo.jp/login',
    homeUrl: 'https://www.nicovideo.jp/',
    domains: Object.freeze(['nicovideo.jp', 'nico.ms']),
    authCookies: Object.freeze(['user_session']),
    tier: 'more',
    color: '#252525'
  }),
  Object.freeze({
    id: 'reddit',
    name: 'Reddit',
    loginUrl: 'https://www.reddit.com/login/',
    homeUrl: 'https://www.reddit.com/',
    domains: Object.freeze(['reddit.com', 'redd.it']),
    authCookies: Object.freeze(['reddit_session']),
    tier: 'more',
    color: '#ff4500'
  }),
  Object.freeze({
    id: 'vimeo',
    name: 'Vimeo',
    loginUrl: 'https://vimeo.com/log_in',
    homeUrl: 'https://vimeo.com/',
    domains: Object.freeze(['vimeo.com']),
    authCookies: Object.freeze(['vimeo']),
    tier: 'more',
    color: '#1ab7ea'
  })
]);

const YTDLP_DEFAULT_CONFIG = Object.freeze({
  downloadDir: '',
  mode: 'video',
  quality: 'best',
  videoContainer: 'mp4',
  audioFormat: 'mp3',
  subtitles: 'none',
  embedSubtitles: false,
  embedThumbnail: false,
  embedMetadata: true,
  maxConcurrent: 2,
  proxyMode: 'none',
  proxyUrl: '',
  cookieSource: 'auto',
  cookiesText: '',
  filenameTemplate: ''
});

function sanitizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'audio' ? 'audio' : 'video';
  const qualities = new Set(['best', '2160', '1440', '1080', '720', '480', '360']);
  const containers = new Set(['mp4', 'mkv', 'webm', 'auto']);
  const audioFormats = new Set(['mp3', 'm4a', 'opus', 'flac', 'wav', 'best']);
  const subtitleModes = new Set(['none', 'zh-en', 'all']);
  const cookieSources = new Set(['auto', 'sites', 'manual', 'none']);
  const maxConcurrent = Math.max(1, Math.min(5, Math.floor(Number(src.maxConcurrent) || 2)));
  return {
    downloadDir: typeof src.downloadDir === 'string' ? src.downloadDir.trim() : '',
    mode,
    quality: qualities.has(src.quality) ? src.quality : 'best',
    videoContainer: containers.has(src.videoContainer) ? src.videoContainer : 'mp4',
    audioFormat: audioFormats.has(src.audioFormat) ? src.audioFormat : 'mp3',
    subtitles: subtitleModes.has(src.subtitles) ? src.subtitles : 'none',
    embedSubtitles: !!src.embedSubtitles,
    embedThumbnail: !!src.embedThumbnail,
    embedMetadata: src.embedMetadata !== false,
    maxConcurrent,
    proxyMode: src.proxyMode === 'custom' ? 'custom' : 'none',
    proxyUrl: typeof src.proxyUrl === 'string' ? src.proxyUrl.trim() : '',
    cookieSource: cookieSources.has(src.cookieSource) ? src.cookieSource : 'auto',
    cookiesText: typeof src.cookiesText === 'string' ? src.cookiesText : '',
    filenameTemplate: typeof src.filenameTemplate === 'string' ? src.filenameTemplate.trim().slice(0, 180) : ''
  };
}

const COMPOUND_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'co.jp', 'ne.jp', 'or.jp', 'ac.jp',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'com.tw', 'com.hk',
  'com.au', 'com.br', 'co.kr', 'co.in', 'com.sg', 'com.my'
]);

function extractRootDomain(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if(!host) return '';
  if(/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return host;
  const parts = host.split('.').filter(Boolean);
  if(parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if(COMPOUND_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function hostMatchesDomain(hostname, domain) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  const d = String(domain || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if(!h || !d) return false;
  return h === d || h.endsWith('.' + d);
}

function matchSiteForUrl(url, sites) {
  let host = '';
  try {
    host = new URL(String(url || '').trim()).hostname.toLowerCase();
  } catch{
    return null;
  }
  if(!host || !Array.isArray(sites)) return null;
  // Prefer the most specific matching domain (longest domain string wins).
  let best = null;
  let bestLen = -1;
  for(const site of sites) {
    const domains = Array.isArray(site?.domains) ? site.domains : [];
    for(const d of domains) {
      if(hostMatchesDomain(host, d) && d.length > bestLen) {
        best = site;
        bestLen = d.length;
      }
    }
  }
  return best;
}

function formatNetscapeCookies(cookies) {
  const lines = [
    '# Netscape HTTP Cookie File',
    '# Generated by tgwebk yt-dlp',
    ''
  ];
  const seen = new Set();
  for(const c of Array.isArray(cookies) ? cookies : []) {
    if(!c || !c.name || !c.domain) continue;
    const rawDomain = String(c.domain).trim().replace(/[\r\n\t]/g, '');
    const name = String(c.name).replace(/[\r\n\t]/g, '');
    const value = String(c.value ?? '').replace(/[\r\n\t]/g, '');
    if(!rawDomain || !name) continue;
    const includeSub = rawDomain.startsWith('.') || c.hostOnly === false;
    const domain = includeSub ? (rawDomain.startsWith('.') ? rawDomain : `.${rawDomain}`) : rawDomain;
    const pathStr = String(c.path || '/').replace(/[\r\n\t]/g, '') || '/';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const exp = Number.isFinite(Number(c.expirationDate)) && Number(c.expirationDate) > 0 ?
      String(Math.floor(Number(c.expirationDate))) : '0';
    const key = `${domain}\t${pathStr}\t${name}`;
    if(seen.has(key)) continue;
    seen.add(key);
    lines.push(`${domain}\t${includeSub ? 'TRUE' : 'FALSE'}\t${pathStr}\t${secure}\t${exp}\t${name}\t${value}`);
  }
  return lines.join('\n') + '\n';
}

function hasSiteAuthCookie(site, cookies) {
  if(!Array.isArray(cookies) || !cookies.length) return false;
  const authNames = Array.isArray(site?.authCookies) ? site.authCookies : [];
  if(!authNames.length) return cookies.length > 0;
  const authSet = new Set(authNames.map((n) => String(n).toLowerCase()));
  const siteId = String(site?.id || '').toLowerCase();
  const domains = Array.isArray(site?.domains) ? site.domains : [];
  const nowSec = Math.floor(Date.now() / 1000);

  for(const c of cookies) {
    if(!c || !c.name) continue;
    const name = String(c.name).trim();
    const val = String(c.value ?? '').trim();
    if(!name || !val || val === 'deleted' || val === '""' || val === 'null' || val === 'undefined') continue;
    if(Number.isFinite(Number(c.expirationDate)) && Number(c.expirationDate) > 0 && Number(c.expirationDate) < nowSec) {
      continue;
    }
    if(!authSet.has(name.toLowerCase())) continue;
    if(domains.length && c.domain && !domains.some((d) => hostMatchesDomain(c.domain, d))) continue;
    // Xiaohongshu issues guest web_session cookies prefixed with "03"; logged-in sessions start with "04".
    if(siteId === 'xiaohongshu' && name.toLowerCase() === 'web_session' && !val.startsWith('04')) {
      continue;
    }
    // Niconico sets short placeholder user_session values when logged out.
    if(siteId === 'niconico' && name.toLowerCase() === 'user_session' && val.length < 12) {
      continue;
    }
    return true;
  }
  return false;
}

function parseSiteCookiesInput(rawText, site) {
  const text = String(rawText || '').trim();
  if(!text) return [];
  const defaultDomainRaw = (Array.isArray(site?.domains) && site.domains[0]) ? String(site.domains[0]).trim().replace(/^\.+/, '') : '';
  const defaultDomain = defaultDomainRaw ? `.${defaultDomainRaw}` : '';
  const defaultExp = Math.floor(Date.now() / 1000) + 180 * 24 * 3600;
  const deduped = new Map();

  const pushCookie = (item) => {
    if(!item) return;
    const name = String(item.name || '').trim().replace(/[\r\n\t]/g, '');
    const value = String(item.value ?? '').trim().replace(/[\r\n\t]/g, '');
    let domain = String(item.domain || defaultDomain || '').trim().replace(/[\r\n\t]/g, '');
    if(!name || !domain) return;
    const hostOnly = typeof item.hostOnly === 'boolean' ? item.hostOnly : !domain.startsWith('.');
    if(!hostOnly && !domain.startsWith('.')) domain = `.${domain}`;
    const pathStr = String(item.path || '/').trim().replace(/[\r\n\t]/g, '') || '/';
    const secure = typeof item.secure === 'boolean' ? item.secure : true;
    const httpOnly = !!item.httpOnly;
    const rawExp = Number(item.expirationDate ?? item.expiry ?? item.expires);
    const expirationDate = Number.isFinite(rawExp) && rawExp > 0 ?
      Math.floor(rawExp > 1e12 ? rawExp / 1000 : rawExp) :
      defaultExp;
    const sameSite = typeof item.sameSite === 'string' && ['no_restriction', 'lax', 'strict'].includes(item.sameSite.toLowerCase()) ?
      item.sameSite.toLowerCase() :
      undefined;
    const key = `${domain.toLowerCase()}|${pathStr}|${name}`;
    deduped.set(key, {
      name,
      value,
      domain,
      hostOnly,
      path: pathStr,
      secure,
      httpOnly,
      sameSite,
      expirationDate
    });
  };

  // 1. JSON array or {cookies: [...]} (Cookie-Editor / EditThisCookie / DevTools export)
  if(text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cookies) ? parsed.cookies : null);
      if(list) {
        for(const item of list) pushCookie(item);
        if(deduped.size > 0) return Array.from(deduped.values());
      }
    } catch{}
  }

  // 2. Netscape cookies.txt lines (7 tab-separated columns, supporting #HttpOnly_ prefix)
  const lines = text.split(/\r?\n/);
  let foundNetscape = false;
  for(const rawLine of lines) {
    let line = rawLine.trim();
    if(!line) continue;
    let httpOnly = false;
    if(line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if(line.startsWith('#')) {
      continue;
    }
    const cols = line.split('\t');
    if(cols.length >= 7) {
      foundNetscape = true;
      const domain = cols[0].trim();
      const includeSub = cols[1].trim().toUpperCase() === 'TRUE';
      const pathStr = cols[2].trim() || '/';
      const secure = cols[3].trim().toUpperCase() === 'TRUE';
      const exp = Number(cols[4].trim());
      const name = cols[5].trim();
      const value = cols.slice(6).join('\t').trim();
      pushCookie({
        name,
        value,
        domain: includeSub && !domain.startsWith('.') ? `.${domain}` : domain,
        hostOnly: !includeSub,
        path: pathStr,
        secure,
        httpOnly,
        expirationDate: Number.isFinite(exp) && exp > 0 ? exp : defaultExp
      });
    }
  }
  if(foundNetscape && deduped.size > 0) {
    return Array.from(deduped.values());
  }

  // 3. HTTP Cookie header / key=value pairs (e.g. "Cookie: a=1; b=2" or multi-line "a=1")
  if(defaultDomain) {
    const cleaned = text
    .replace(/^\s*cookie\s*:\s*/i, '')
    .replace(/\r?\n/g, '; ');
    for(const part of cleaned.split(';')) {
      const seg = part.trim();
      if(!seg) continue;
      const eq = seg.indexOf('=');
      if(eq <= 0) continue;
      const name = seg.slice(0, eq).trim();
      const value = seg.slice(eq + 1).trim();
      if(!name || /\s/.test(name)) continue;
      // Skip common Set-Cookie attributes if user pasted a Set-Cookie header
      if(/^(path|domain|expires|max-age|samesite|secure|httponly|priority|partitioned)$/i.test(name)) continue;
      pushCookie({
        name,
        value,
        domain: defaultDomain,
        hostOnly: false,
        path: '/',
        secure: true,
        httpOnly: false,
        expirationDate: defaultExp
      });
    }
  }

  return Array.from(deduped.values());
}

module.exports = {
  YTDLP_METHODS,
  YTDLP_SITE_PRESETS,
  YTDLP_DEFAULT_CONFIG,
  sanitizeConfig,
  extractRootDomain,
  hostMatchesDomain,
  matchSiteForUrl,
  formatNetscapeCookies,
  hasSiteAuthCookie,
  parseSiteCookiesInput
};
