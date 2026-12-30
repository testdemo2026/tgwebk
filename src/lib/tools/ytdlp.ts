export type YtDlpMode = 'video' | 'audio' | 'custom';
export type YtDlpQuality = 'best' | '2160' | '1440' | '1080' | '720' | '480' | '360';
export type YtDlpVideoContainer = 'mp4' | 'mkv' | 'webm' | 'auto';
export type YtDlpAudioFormat = 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav' | 'best';
export type YtDlpSubtitlesMode = 'none' | 'zh-en' | 'all';
export type YtDlpCookieSource = 'auto' | 'sites' | 'manual' | 'none';
export type YtDlpTaskStatus =
  | 'queued'
  | 'fetching'
  | 'downloading'
  | 'processing'
  | 'uploading'
  | 'sending'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface YtDlpSiteAccount {
  id: string;
  name: string;
  loginUrl: string;
  homeUrl: string;
  domains: string[];
  authCookies?: string[];
  tier: 'primary' | 'more' | 'custom';
  color?: string;
  iconDataUrl?: string;
  custom: boolean;
  loggedIn: boolean;
  enabled: boolean;
  hasAuthCookie: boolean;
  cookieCount: number;
  updatedAt?: number;
}

export interface YtDlpSitesResponse {
  sites: YtDlpSiteAccount[];
  supportsInAppLogin: boolean;
  paths?: {
    loginDir: string;
    cookiesDir: string;
    cacheDir: string;
  };
}

export interface YtDlpSiteActionResult {
  ok?: boolean;
  saved?: boolean;
  alreadyExists?: boolean;
  error?: string;
  site?: YtDlpSiteAccount;
  sites?: YtDlpSiteAccount[];
}

export interface YtDlpClearCacheResult {
  ok?: boolean;
  clearedBytes?: number;
  error?: string;
}

export interface YtDlpBinaryStatus {
  ready: boolean;
  name?: string;
  version?: string;
  path?: string;
  error?: string;
}

export interface YtDlpEnvStatus {
  available: boolean;
  platform: 'desktop' | 'android' | 'web';
  bundled: boolean;
  ytdlp: YtDlpBinaryStatus;
  ffmpeg: YtDlpBinaryStatus;
  jsRuntime: YtDlpBinaryStatus;
  defaultDownloadDir: string;
  error?: string;
}

export interface YtDlpFormatItem {
  formatId: string;
  ext: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  tbr?: number;
  filesize?: number;
  formatNote?: string;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface YtDlpPlaylistEntry {
  id?: string;
  index: number;
  title: string;
  url: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  unavailable?: boolean;
}

export interface YtDlpSubtitleTrack {
  lang: string;
  name?: string;
  auto?: boolean;
}

export interface YtDlpInspectRequest {
  url: string;
  proxy?: string;
  cookiesText?: string;
  playlist?: boolean;
}

export interface YtDlpInspectResult {
  error?: string;
  isPlaylist: boolean;
  id?: string;
  title: string;
  uploader?: string;
  extractor?: string;
  webpageUrl: string;
  thumbnail?: string;
  thumbnailDataUrl?: string;
  duration?: number;
  playlistCount?: number;
  entries?: YtDlpPlaylistEntry[];
  formats?: YtDlpFormatItem[];
  subtitles?: YtDlpSubtitleTrack[];
}

export type YtDlpDestination =
  | {kind: 'telegram', title: string, peerId: PeerId, threadId?: number}
  | {kind: 'drive', title: string, owner: string, parentId: string};
export type YtDlpTransfer = {account: string, stream: boolean, target: YtDlpDestination, randomId: string};
export type TransferCommand = {action: 'read', offset: number, length: number, verify?: boolean} |
  {action: 'media' | 'commit' | 'complete' | 'fail', error?: string};
export type TransferResult = {error?: string, ready?: boolean, size?: number, name?: string, bytes?: Uint8Array<ArrayBuffer>, url?: string};

export interface YtDlpDownloadRequest {
  transfer?: YtDlpTransfer;
  url: string;
  title?: string;
  thumbnail?: string;
  thumbnailDataUrl?: string;
  extractor?: string;
  mode: YtDlpMode;
  quality?: YtDlpQuality;
  videoContainer?: YtDlpVideoContainer;
  audioFormat?: YtDlpAudioFormat;
  formatId?: string;
  subtitles?: YtDlpSubtitlesMode;
  embedSubtitles?: boolean;
  embedThumbnail?: boolean;
  embedMetadata?: boolean;
  downloadDir?: string;
  filenameTemplate?: string;
  proxy?: string;
  cookiesText?: string;
  playlistItems?: string;
}

export interface YtDlpTask {
  id: string;
  url: string;
  title: string;
  thumbnailDataUrl?: string;
  extractor?: string;
  status: YtDlpTaskStatus;
  progress: number;
  downloadedBytes?: number;
  uploaded?: number;
  streamed?: boolean;
  totalBytes?: number;
  speed?: number;
  eta?: number;
  stage?: string;
  outputPath?: string;
  outputName?: string;
  downloadDir: string;
  fileSize?: number;
  error?: string;
  logs?: string[];
  request: YtDlpDownloadRequest;
  createdAt: number;
  updatedAt: number;
}

export interface YtDlpConfig {
  downloadDir: string;
  mode: 'video' | 'audio';
  quality: YtDlpQuality;
  videoContainer: YtDlpVideoContainer;
  audioFormat: YtDlpAudioFormat;
  subtitles: YtDlpSubtitlesMode;
  embedSubtitles: boolean;
  embedThumbnail: boolean;
  embedMetadata: boolean;
  maxConcurrent: number;
  proxyMode: 'none' | 'custom';
  proxyUrl: string;
  cookieSource: YtDlpCookieSource;
  cookiesText: string;
  filenameTemplate: string;
}

export interface DesktopYtDlpBridge {
  transfer?: (id: string, command: TransferCommand) => Promise<TransferResult>;
  status: () => Promise<YtDlpEnvStatus>;
  inspect: (options: YtDlpInspectRequest) => Promise<YtDlpInspectResult>;
  download: (options: YtDlpDownloadRequest) => Promise<YtDlpTask | {error: string}>;
  list: () => Promise<{tasks: YtDlpTask[]}>;
  cancel: (id: string) => Promise<{ok: boolean}>;
  retry: (id: string) => Promise<YtDlpTask | {error: string}>;
  remove: (id: string) => Promise<{ok: boolean}>;
  clear: (scope?: 'completed' | 'failed' | 'all', account?: string) => Promise<{tasks: YtDlpTask[]}>;
  pickDir: (currentDir?: string) => Promise<string | null>;
  openFile: (id: string, showInFolder?: boolean) => Promise<boolean>;
  getConfig: () => Promise<YtDlpConfig>;
  setConfig: (patch: Partial<YtDlpConfig>) => Promise<YtDlpConfig>;
  listSites?: () => Promise<YtDlpSitesResponse>;
  loginSite?: (siteId: string) => Promise<YtDlpSiteActionResult>;
  importSiteCookies?: (siteId: string, cookiesText: string) => Promise<YtDlpSiteActionResult>;
  logoutSite?: (siteId: string) => Promise<YtDlpSiteActionResult>;
  setSiteEnabled?: (siteId: string, enabled: boolean) => Promise<YtDlpSiteActionResult>;
  addCustomSite?: (payload: {url: string, name?: string}) => Promise<YtDlpSiteActionResult>;
  removeCustomSite?: (siteId: string) => Promise<YtDlpSiteActionResult>;
  clearCache?: () => Promise<YtDlpClearCacheResult>;
}

export const DEFAULT_YTDLP_CONFIG: YtDlpConfig = {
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
};

const HTTP_ENDPOINT = '/__tools/ytdlp';

function getNativeBridge(): DesktopYtDlpBridge | undefined {
  return (globalThis as {desktopYtDlp?: DesktopYtDlpBridge}).desktopYtDlp;
}

async function callLocalHttp<T>(op: string, payload?: Record<string, unknown>): Promise<T> {
  const response = await fetch(HTTP_ENDPOINT, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({op, ...(payload || {})})
  });
  const text = await response.text();
  if(!response.ok) {
    throw new Error(text || `HTTP ${response.status}`);
  }
  return text ? JSON.parse(text) as T : ({} as T);
}

export function isYtDlpNative(): boolean {
  return !!getNativeBridge();
}

export function supportsYtDlpTransfer() {
  return !!getNativeBridge()?.transfer;
}

export function isAndroidPlatform(): boolean {
  return (globalThis as {__twebPlatform?: string}).__twebPlatform === 'android' ||
    document.documentElement.getAttribute('data-platform') === 'android';
}

export const ytdlpClient: DesktopYtDlpBridge = {
  transfer: (id, command) => getNativeBridge().transfer(id, command),
  status: () => {
    const native = getNativeBridge();
    if(native) return native.status();
    return callLocalHttp<YtDlpEnvStatus>('status');
  },
  inspect: (options) => {
    const native = getNativeBridge();
    if(native) return native.inspect(options);
    return callLocalHttp<YtDlpInspectResult>('inspect', {options});
  },
  download: (options) => {
    const native = getNativeBridge();
    if(native) return native.download(options);
    return callLocalHttp<YtDlpTask | {error: string}>('download', {options});
  },
  list: () => {
    const native = getNativeBridge();
    if(native) return native.list();
    return callLocalHttp<{tasks: YtDlpTask[]}>('list');
  },
  cancel: (id) => {
    const native = getNativeBridge();
    if(native) return native.cancel(id);
    return callLocalHttp<{ok: boolean}>('cancel', {id});
  },
  retry: (id) => {
    const native = getNativeBridge();
    if(native) return native.retry(id);
    return callLocalHttp<YtDlpTask | {error: string}>('retry', {id});
  },
  remove: (id) => {
    const native = getNativeBridge();
    if(native) return native.remove(id);
    return callLocalHttp<{ok: boolean}>('remove', {id});
  },
  clear: (scope = 'completed', account) => {
    const native = getNativeBridge();
    if(native) return native.clear(scope, account);
    return callLocalHttp<{tasks: YtDlpTask[]}>('clear', {scope});
  },
  pickDir: (currentDir) => {
    const native = getNativeBridge();
    if(native) return native.pickDir(currentDir);
    return callLocalHttp<string | null>('pickDir', {currentDir});
  },
  openFile: (id, showInFolder = false) => {
    const native = getNativeBridge();
    if(native) return native.openFile(id, showInFolder);
    return callLocalHttp<boolean>('openFile', {id, showInFolder});
  },
  getConfig: () => {
    const native = getNativeBridge();
    if(native) return native.getConfig();
    return callLocalHttp<YtDlpConfig>('getConfig');
  },
  setConfig: (patch) => {
    const native = getNativeBridge();
    if(native) return native.setConfig(patch);
    return callLocalHttp<YtDlpConfig>('setConfig', {patch});
  },
  listSites: () => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.listSites === 'function') return native.listSites();
      return Promise.resolve({sites: [], supportsInAppLogin: false});
    }
    return callLocalHttp<YtDlpSitesResponse>('listSites');
  },
  loginSite: (siteId) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.loginSite === 'function') return native.loginSite(siteId);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('loginSite', {siteId});
  },
  importSiteCookies: (siteId, cookiesText) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.importSiteCookies === 'function') return native.importSiteCookies(siteId, cookiesText);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('importSiteCookies', {siteId, cookiesText});
  },
  logoutSite: (siteId) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.logoutSite === 'function') return native.logoutSite(siteId);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('logoutSite', {siteId});
  },
  setSiteEnabled: (siteId, enabled) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.setSiteEnabled === 'function') return native.setSiteEnabled(siteId, enabled);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('setSiteEnabled', {siteId, enabled});
  },
  addCustomSite: (payload) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.addCustomSite === 'function') return native.addCustomSite(payload);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('addCustomSite', payload);
  },
  removeCustomSite: (siteId) => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.removeCustomSite === 'function') return native.removeCustomSite(siteId);
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpSiteActionResult>('removeCustomSite', {siteId});
  },
  clearCache: () => {
    const native = getNativeBridge();
    if(native) {
      if(typeof native.clearCache === 'function') return native.clearCache();
      return Promise.resolve({error: 'Unsupported'});
    }
    return callLocalHttp<YtDlpClearCacheResult>('clearCache');
  }
};

export function matchSiteForUrl(url: string, sites: YtDlpSiteAccount[]): YtDlpSiteAccount | undefined {
  let host = '';
  try {
    host = new URL(url.trim()).hostname.toLowerCase();
  } catch{
    return undefined;
  }
  if(!host) return undefined;
  let best: YtDlpSiteAccount | undefined;
  let bestLen = -1;
  for(const site of sites) {
    for(const raw of site.domains || []) {
      const d = raw.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
      if(!d) continue;
      if((host === d || host.endsWith('.' + d)) && d.length > bestLen) {
        best = site;
        bestLen = d.length;
      }
    }
  }
  return best;
}

export function isAuthLikeYtDlpError(message?: string): boolean {
  const s = (message || '').toLowerCase();
  if(!s) return false;
  return /sign in|login|logged in|cookies?|not a bot|age-?restrict|members-?only|private video|403|401|forbidden|unauthorized|fresh cookies|confirm your age|nsfw|verify/.test(s);
}
