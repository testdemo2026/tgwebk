import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import createSerializedQueue from '@helpers/createSerializedQueue';
import bytesToHex from '@helpers/bytes/bytesToHex';
import {fileKind} from '@appManagers/utils/messages/exportChat';
import {isPdfDocumentName, isTextDocumentName} from '@components/documentViewer/types';
import Modes from '@config/modes';
import rootScope from '@lib/rootScope';

export type ShareOptions = {
  shareType?: number, validateDuration?: number, autoFillCode?: boolean,
  downloadType?: number, maxRestoreCount?: number, trafficLimit?: string
};

export type DriveItem = {
  thumbnail?: string,
  options?: ShareOptions,
  name: string,
  id?: string,
  parentId?: string,
  parentName?: string,
  size?: number,
  folder?: boolean,
  directLink?: boolean,
  fileType?: number,
  updated?: number,
  status?: number,
  progress?: number,
  position?: number, speed?: number, canControl?: boolean, checking?: boolean,
  url?: string,
  code?: string,
  shareStatus?: number,
  leftTime?: number,
  leftDays?: number,
  expireTime?: number,
  usedTraffic?: number,
  enableShareCode?: boolean,
  shareCode?: string,
  hasAuditReject?: boolean,
  rejectedCount?: number,
  recentOp?: 'view' | 'upload' | 'download' | 'delete' | 'share',
  recentLabel?: string,
  recentCount?: number,
  recentFiles?: DriveItem[],
  collectionId?: string,
  actedAt?: number
};

// Numeric file types are supplied by Guangya. Search results can omit them.
const typeIcons: Record<number, Icon> = {
  1: 'image', 2: 'videocamera', 3: 'note', 5: 'archive_box', 6: 'stories_caption',
  7: 'fontframe', 8: 'devices', 9: 'clouddownload', 10: 'monospace'
};
const fallbackIcons = {Image: typeIcons[1], Video: typeIcons[2], Audio: typeIcons[3], Archive: typeIcons[5]};

export function driveIcon(item: DriveItem): Icon {
  if(item.folder) return 'folder';
  if(typeIcons[item.fileType]) return typeIcons[item.fileType];
  const name = item.name;
  if(/\.(xlsx?|ods|csv|tsv)$/i.test(name)) return 'table';
  if(/\.(pptx?|odp|key)$/i.test(name)) return 'statistics_chart';
  if(/\.(txt|text|md|markdown|rtf|log|nfo)$/i.test(name)) return 'text';
  if(/\.(srt|ass|vtt|ssa|lrc)$/i.test(name)) return 'stories_caption';
  if(/\.(ttf|otf|woff2?)$/i.test(name)) return 'fontframe';
  if(/\.(exe|apk|dmg|msi|pkg)$/i.test(name)) return 'devices';
  if(/\.torrent$/i.test(name)) return 'clouddownload';
  if(!/\.(ts)$/i.test(name) && isTextDocumentName(name)) return 'monospace';
  const kind = fileKind(name);
  return kind === 'Document' || kind === 'Other' ? 'document' : fallbackIcons[kind];
}

export function previewKind(item: DriveItem) {
  if(item.folder) return;
  if(item.fileType === 1) return 'image';
  if(item.fileType === 2) return 'video';
  if(item.fileType === 3) return 'audio';
  if(isPdfDocumentName(item.name)) return 'pdf';
  if(/\.ts$/i.test(item.name)) {
    return item.fileType === 4 || item.fileType === 10 ? 'text' : 'video';
  }
  if(isTextDocumentName(item.name)) return 'text';
  const icon = driveIcon(item);
  if(icon === 'image') return 'image';
  if(icon === 'videocamera') return 'video';
  if(icon === 'note') return 'audio';
}

export type DriveTrafficPoint = {date: string, traffic: number, count: number};
export type DriveTrafficStats = {
  totalRemained: number,
  totalTraffic: number,
  totalUsed: number,
  usedLastDay: number,
  usedThisMonth: number,
  callsLastDay: number,
  purchaseRemainedTraffic: number,
  rewardRemainedTraffic: number,
  purchaseTotalTraffic: number,
  rewardTotalTraffic: number,
  statistics: DriveTrafficPoint[]
};
export type DriveTrafficRecord = {
  type?: number,
  size: number,
  startDate: number,
  endDate: number,
  source: number,
  status: number,
  description: string
};
export type DriveDirectLinkLog = {
  fileId: string,
  createTime: number,
  downloadTime: number,
  fileName: string,
  filePath: string,
  fileSize: number,
  fileSource: number,
  traffic: number,
  url: string
};
export type DriveProfile = {
  name?: string,
  avatar?: string,
  used?: number,
  total?: number,
  vip?: boolean,
  vipExpired?: boolean,
  expiry?: number,
  trashRetentionDays?: number,
  vaultUpdated?: number
};
export type DriveProxyMode = 'direct' | 'system' | 'custom';
export type DriveProxyProtocol = 'http' | 'https' | 'socks5';
export type DriveSettings = {
  autoDetectMagnet: boolean,
  autoDetectShare: boolean,
  proxyMode: DriveProxyMode,
  proxyProtocol: DriveProxyProtocol,
  proxyHost: string,
  proxyPort: number,
  proxyUsername: string,
  proxyPassword: string,
  downloadDir: string,
  useDefaultDownloadDir: boolean,
  uploadSpeedLimitEnabled: boolean,
  uploadSpeedLimitKBps: number,
  maxUploadTasks: number,
  maxDownloadTasks: number,
  downloadSpeedLimitEnabled: boolean,
  downloadSpeedLimitKBps: number,
  downloadBufferMB: number,
  preventSleepDuringTransfer: boolean
};
export const defaultDriveSettings: DriveSettings = {
  autoDetectMagnet: true,
  autoDetectShare: true,
  proxyMode: 'direct',
  proxyProtocol: 'http',
  proxyHost: '',
  proxyPort: 0,
  proxyUsername: '',
  proxyPassword: '',
  downloadDir: '',
  useDefaultDownloadDir: false,
  uploadSpeedLimitEnabled: false,
  uploadSpeedLimitKBps: 0,
  maxUploadTasks: 8,
  maxDownloadTasks: 8,
  downloadSpeedLimitEnabled: false,
  downloadSpeedLimitKBps: 0,
  downloadBufferMB: 512,
  preventSleepDuringTransfer: true
};
const validTaskCounts = new Set([1, 2, 3, 4, 5, 6, 8, 10]);
const validBufferSizes = new Set([64, 128, 256, 512, 1024]);
const validProxyModes = new Set<DriveProxyMode>(['direct', 'system', 'custom']);
const validProxyProtocols = new Set<DriveProxyProtocol>(['http', 'https', 'socks5']);
export function normalizeDriveSettings(raw?: Partial<DriveSettings>): DriveSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const maxUploadTasks = Number(src.maxUploadTasks);
  const maxDownloadTasks = Number(src.maxDownloadTasks);
  const downloadBufferMB = Number(src.downloadBufferMB);
  const speed = Number(src.downloadSpeedLimitKBps);
  const uploadSpeed = Number(src.uploadSpeedLimitKBps);
  const proxyPort = Number(src.proxyPort);
  return {
    autoDetectMagnet: typeof src.autoDetectMagnet === 'boolean' ? src.autoDetectMagnet : defaultDriveSettings.autoDetectMagnet,
    autoDetectShare: typeof src.autoDetectShare === 'boolean' ? src.autoDetectShare : defaultDriveSettings.autoDetectShare,
    proxyMode: validProxyModes.has(src.proxyMode) ? src.proxyMode : defaultDriveSettings.proxyMode,
    proxyProtocol: validProxyProtocols.has(src.proxyProtocol) ? src.proxyProtocol : defaultDriveSettings.proxyProtocol,
    proxyHost: typeof src.proxyHost === 'string' ? src.proxyHost.trim() : defaultDriveSettings.proxyHost,
    proxyPort: Number.isInteger(proxyPort) && proxyPort >= 1 && proxyPort <= 65535 ? proxyPort : 0,
    proxyUsername: typeof src.proxyUsername === 'string' ? src.proxyUsername : defaultDriveSettings.proxyUsername,
    proxyPassword: typeof src.proxyPassword === 'string' ? src.proxyPassword : defaultDriveSettings.proxyPassword,
    downloadDir: typeof src.downloadDir === 'string' ? src.downloadDir : defaultDriveSettings.downloadDir,
    useDefaultDownloadDir: typeof src.useDefaultDownloadDir === 'boolean' ? src.useDefaultDownloadDir : defaultDriveSettings.useDefaultDownloadDir,
    maxUploadTasks: validTaskCounts.has(maxUploadTasks) ? maxUploadTasks : defaultDriveSettings.maxUploadTasks,
    maxDownloadTasks: validTaskCounts.has(maxDownloadTasks) ? maxDownloadTasks : defaultDriveSettings.maxDownloadTasks,
    uploadSpeedLimitEnabled: src.uploadSpeedLimitEnabled === true,
    uploadSpeedLimitKBps: Number.isFinite(uploadSpeed) && uploadSpeed > 0 ? Math.floor(uploadSpeed) : 0,
    downloadSpeedLimitEnabled: typeof src.downloadSpeedLimitEnabled === 'boolean' ? src.downloadSpeedLimitEnabled : defaultDriveSettings.downloadSpeedLimitEnabled,
    downloadSpeedLimitKBps: Number.isFinite(speed) && speed > 0 ? Math.floor(speed) : 0,
    downloadBufferMB: validBufferSizes.has(downloadBufferMB) ? downloadBufferMB : defaultDriveSettings.downloadBufferMB,
    preventSleepDuringTransfer: typeof src.preventSleepDuringTransfer === 'boolean' ? src.preventSleepDuringTransfer : defaultDriveSettings.preventSleepDuringTransfer
  };
}
export type DriveView = 'files' | 'search' | 'trash' | 'shares' | 'tasks' | 'vault' | 'shared' | 'recent' | 'settings';
export type DriveAction = 'mkdir' | 'rename' | 'delete' | 'recycle' | 'copy' | 'move' | 'share' | 'unshare' | 'import' | 'offline' |
  'clearTrash' | 'clearInvalidShares' | 'updateShare' | 'restoreShare' | 'unlock' | 'moveIn' | 'moveOut' | 'retryTask' | 'deleteTask' |
  'setDirectLink' | 'unsetDirectLink' | 'getDirectLink' | 'deleteRecent';
type Args = {
  control?: 'pause' | 'resume' | 'cancel',
  op: 'controlDownloads' | 'downloads' | 'clearDownloads' | 'chooseDownloadDir' | 'setTransferConfig' | 'setPowerSave' |
    DriveView | DriveAction | 'status' | 'send' | 'login' | 'logout' | 'profile' | 'upload' | 'download' | 'qrStart' | 'qrPoll' |
    'preview' | 'detail' | 'taskStatus' | 'cloudTask' | 'resolve' | 'torrent' | 'summary' | 'shareSize' | 'lock' |
    'trafficStats' | 'trafficHistory' | 'directLinkLogs' | 'directLinkLimits' | 'setDirectLinkLimits',
  password?: string, vault?: string, ref?: string, kind?: ReturnType<typeof previewKind>, raw?: boolean, deleteFile?: boolean,
  shortLink?: boolean,
  dir?: string, active?: boolean, config?: Partial<DriveSettings>,
  bizType?: number, groupBy?: number, startDate?: string, endDate?: string, dailyLimit?: number, dailyIpLimit?: number,
  category?: number, fileTypes?: number[], orderBy?: number, sortType?: number, confirm?: boolean, ids?: string[], options?: ShareOptions,
  cursor?: string, completed?: boolean,
  parentId?: string, id?: string, phone?: string, code?: string, name?: string, url?: string,
  page?: number, pageSize?: number, offset?: number, size?: number, gcid?: string
};
export type DriveResult = DriveProfile & {
  unlocked?: {root: string, ref: string}, folderId?: string, root?: string, ref?: string, taskId?: string, status?: number, progress?: number,
  size?: number, count?: number, created?: number, updated?: number, duration?: number, width?: number, height?: number, hash?: string,
  vaultUpdated?: number, hidden?: number, skipped?: number, providerCode?: number,
  cursor?: string, interval?: number,
  total?: number,
  path?: DriveItem[],
  traffic?: DriveTrafficStats,
  records?: DriveTrafficRecord[],
  logs?: DriveDirectLinkLog[],
  dailyLimit?: number,
  dailyIpLimit?: number,
  dir?: string,
  error?: string, signedIn?: boolean, items?: DriveItem[], url?: string, code?: string, done?: boolean
};
type Invoke = (key: string, args: Args, bytes?: Uint8Array) => Promise<DriveResult>;
const uploadHistory = new WeakMap<object, DriveItem[]>();
const sessions = new WeakMap<object, string>();

// Only a random lookup ID is kept here. The desktop main process encrypts the
// provider session separately. A Telegram account can change its slot on logout.
export function desktopKey(user: PeerId) {
  const name = 'guangya.' + (Modes.test ? 'test.' : '') + user;
  try {
    const saved = localStorage.getItem(name);
    if(saved && /^[\da-f-]{36}$/.test(saved)) return saved;
    const id = crypto.randomUUID();
    localStorage.setItem(name, id);
    return id;
  } catch{
    throw new Error('Storage');
  }
}

async function local(key: string, args: Args, bytes?: Uint8Array<ArrayBuffer>): Promise<DriveResult> {
  if(!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) throw new Error('Unsupported');
  const response = await fetch('/_guangya', {
    method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: {
      'x-drive-session': key,
      'x-drive-action': bytes ? encodeURIComponent(JSON.stringify(args)) : 'json'
    },
    body: bytes || JSON.stringify(args)
  });
  if(!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Unsupported');
  return response.json();
}

export function driveClient(active: () => boolean) {
  const session = getAccountSession();
  const user = rootScope.myId;
  const desktop = (window as Window & {guangya?: Invoke}).guangya;
  if(!sessions.has(session)) sessions.set(session, crypto.randomUUID?.());
  const invoke = desktop || local;

  function check() {
    if(!active() || isSessionLeaving(session) || user !== rootScope.myId) throw new Error('Expired');
  }

  const queue = createSerializedQueue();
  let vault: string;
  let unlocked: DriveResult['unlocked'];
  function enter() {
    if(!unlocked) return;
    vault = unlocked.ref;
    return unlocked.root;
  }
  function leave() {
    vault = undefined;
  }
  const lock = () => {
    if(!unlocked) return;
    const ref = unlocked.ref;
    unlocked = undefined;
    vault = undefined;
    return invoke(key, {op: 'lock', ref}).catch(() => {});
  };
  let key: string;
  function call(args: Args, bytes?: Uint8Array<ArrayBuffer>) {
    const before = vault;
    return queue.enqueue(async() => {
      if(before !== vault) throw new Error('Locked');
      return execute(args, bytes);
    });
  }

  async function execute(args: Args, bytes?: Uint8Array<ArrayBuffer>) {
    check();
    key ||= desktop && user ? desktopKey(user) : sessions.get(session);
    if(!key) throw new Error('Unsupported');
    const before = vault;
    const request = vault && args.op !== 'logout' ? {...args, vault} : args;
    let result = await invoke(key, request, bytes);
    // Another window may be reading the same account while the folder picker opens.
    for(let attempt = 0; args.op === 'files' && result.error === 'Busy' && attempt < 12; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      check();
      if(before !== vault) throw new Error('Locked');
      result = await invoke(key, request, bytes);
    }
    if(args.op === 'status') unlocked = result.unlocked;
    if(args.op === 'logout' || result.error === 'Expired' || result.error === 'Locked') unlocked = undefined;
    if(args.op === 'unlock' && result.ref) {
      unlocked = {ref: result.ref, root: result.root};
      vault = result.ref;
      if(!active() || isSessionLeaving(session) || user !== rootScope.myId) lock();
    }
    check();
    if(before && before !== vault) throw new Error('Locked');
    if(result.error) throw Object.assign(new Error(result.error), {providerCode: result.providerCode});
    return result;
  }

  // Guangya GCID is SHA-1 over the ordered binary SHA-1 digests of the file blocks.
  async function upload(file: File, parentId: string, progress: (checking: boolean, percent: number, position: number) => void, gate?: (length: number) => Promise<void>) {
    const initialVault = vault;
    const checkUpload = () => {
      check();
      if(initialVault !== vault) throw new Error('Locked');
    };
    const {size, name} = file;
    const partSize = 5 * 1024 * 1024;
    if(!size || size > partSize * 10000) throw new Error('Invalid');
    let gcid: string;
    if(size >= 1024 * 1024) {
      const block = size <= 0x8000000 ? 262144 : size <= 0x10000000 ? 524288 : size <= 0x20000000 ? 1048576 : 2097152;
      const hashes = new Uint8Array(Math.ceil(size / block) * 20);
      for(let i = 0; i < size; i += block) {
        await gate?.(0);
        checkUpload();
        const bytes = await file.slice(i, i + block).arrayBuffer();
        hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)), i / block * 20);
        progress(true, Math.floor((i + bytes.byteLength) / size * 100), i + bytes.byteLength);
      }
      gcid = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-1', hashes)), '', true);
    }
    for(let offset = 0; offset < size; offset += partSize) {
      await gate?.(Math.min(partSize, size - offset));
      checkUpload();
      progress(false, Math.floor(offset / size * 100), offset);
      const bytes = new Uint8Array(await file.slice(offset, offset + partSize).arrayBuffer());
      checkUpload();
      const result = await call({op: 'upload', name, parentId, size, gcid, offset}, bytes);
      if(result.done) return;
    }
    throw new Error('Pending');
  }

  const uploadStorageKey = () => user ? 'guangya.uploads.' + (Modes.test ? 'test.' : '') + user : undefined;
  const loadUploadHistory = (): DriveItem[] => {
    const cached = uploadHistory.get(session);
    if(cached) return cached;
    const storageKey = uploadStorageKey();
    if(storageKey) {
      try {
        const raw = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if(Array.isArray(raw)) {
          const rows: DriveItem[] = raw.slice(0, 500).map((entry) => ({
            name: String(entry.name || ''),
            size: Number(entry.size || 0),
            status: entry.status === 2 ? 2 : 3,
            progress: entry.status === 2 ? 100 : Number(entry.progress || 0),
            ...(entry.updated > 0 && {updated: Number(entry.updated)})
          })).filter((entry) => entry.name);
          uploadHistory.set(session, rows);
          return rows;
        }
      } catch{}
    }
    return [];
  };
  const persistUploadHistory = (rows: DriveItem[]) => {
    const sliced = rows.slice(0, 500);
    uploadHistory.set(session, sliced);
    const storageKey = uploadStorageKey();
    if(storageKey) {
      try {
        if(sliced.length) localStorage.setItem(storageKey, JSON.stringify(sliced));
        else localStorage.removeItem(storageKey);
      } catch{}
    }
  };

  const settingsStorageKey = () => 'guangya.settings.' + (Modes.test ? 'test.' : '') + (user || 'web');
  const loadSettings = (): DriveSettings => {
    try {
      const raw = JSON.parse(localStorage.getItem(settingsStorageKey()) || '{}');
      return normalizeDriveSettings(raw);
    } catch{
      return {...defaultDriveSettings};
    }
  };
  const saveSettings = (next: DriveSettings) => {
    const normalized = normalizeDriveSettings(next);
    try {
      localStorage.setItem(settingsStorageKey(), JSON.stringify(normalized));
    } catch{}
    return normalized;
  };

  const searchHistoryKey = () => 'guangya.searchHistory.' + (Modes.test ? 'test.' : '') + (user || 'web');
  const loadSearchHistory = (): string[] => {
    try {
      const raw = JSON.parse(localStorage.getItem(searchHistoryKey()) || '[]');
      if(Array.isArray(raw)) {
        return raw.filter((entry): entry is string => typeof entry === 'string' && !!entry.trim()).slice(0, 20);
      }
    } catch{}
    return [];
  };
  const saveSearchHistory = (entries: string[]) => {
    const cleaned = entries.map((entry) => entry.trim()).filter(Boolean).slice(0, 20);
    try {
      if(cleaned.length) localStorage.setItem(searchHistoryKey(), JSON.stringify(cleaned));
      else localStorage.removeItem(searchHistoryKey());
    } catch{}
    return cleaned;
  };

  return {
    call, upload, lock, enter, leave, isUnlocked: () => !!unlocked, persistent: !!desktop && !!user,
    uploadHistory: loadUploadHistory,
    saveUploadHistory: persistUploadHistory,
    loadSettings,
    saveSettings,
    searchHistory: loadSearchHistory,
    saveSearchHistory
  };
}
