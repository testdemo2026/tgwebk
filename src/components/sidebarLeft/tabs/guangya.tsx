import FileIcon, {TransferFileIcon} from '@components/sidebarLeft/tabs/driveFileIcon';
import {DriveFolders, folderPage} from '@components/telegramTransfers';
import toHHMMSS from '@helpers/string/toHHMMSS';
import {downloads as telegramDownloads, loadDownloads} from '@lib/files/activeDownloads';
import {batch as solidBatch, createMemo, createEffect, createSignal, For, Index, onCleanup, onMount, Show} from 'solid-js';
import {bindDriveMedia, DriveInfo, DrivePreview, fetchDrivePdf, fetchDriveText} from '@components/sidebarLeft/tabs/guangyaPreview';
import {TrafficPanel} from '@components/sidebarLeft/tabs/guangyaTraffic';
import {DriveSettingsView, type DriveSettingsTab} from '@components/sidebarLeft/tabs/guangyaSettings';
import openDocumentViewer from '@components/documentViewer';
import Section from '@components/section';
import Row from '@components/rowTsx';
import {IconTsx} from '@components/iconTsx';
import RippleElement from '@components/rippleElement';
import {InputFieldTsx} from '@components/inputFieldTsx';
import PasswordInputField from '@components/passwordInputField';
import {DownloadButton} from '@components/downloadControls';
import icon from '@components/sidebarLeft/tabs/guangya.png';
import defaultAvatar from '@components/sidebarLeft/tabs/guangyaDefaultAvatar.png';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
import appNavigationController from '@components/appNavigationController';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import formatBytes from '@helpers/formatBytes';
import lastItem from '@helpers/array/lastItem';
import {copyTextToClipboard} from '@helpers/clipboard';
import rootScope from '@lib/rootScope';
import {driveSettingsFor} from '@lib/files/driveSettings';
import {desktopDirectory, desktopDownloads} from '@lib/files/downloadPreferences';
import {driveClient, driveIcon, previewKind, type DriveResult, type DriveSettings, type ShareOptions, type DriveAction, type DriveItem, type DriveProfile, type DriveView} from '@lib/files/guangya';
import {I18n, i18n, type LangPackKey} from '@lib/langPack';

function formatDriveBytes(bytes: number) {
  if(bytes >= 1024 && bytes < 1024 * 1024) {
    return i18n('FileSize.KB', [(bytes / 1024).toFixed(1)]);
  }
  return formatBytes(bytes);
}

function formatIsoDate(seconds: number) {
  const date = new Date(seconds > 1e12 ? seconds : seconds * 1000);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function spacePercent(used: number, total: number) {
  if(total <= 0 || used <= 0) return '0%';
  const pct = used / total * 100;
  if(pct < 1) return '<1%';
  return `${Math.min(100, Math.round(pct))}%`;
}

function VipBadge(props: {expired?: boolean}) {
  return (
    <svg class={driveStyles.vipDiamond} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill={props.expired ? '#B5BCC4' : '#F6C25A'}
        d="M11.5 2.56c.33-.06.67-.06 1 0l6.35 1.08a2.93 2.93 0 0 1 2.1 1.52l1.55 2.93a2.94 2.94 0 0 1-.38 3.3l-7.9 9.08a2.94 2.94 0 0 1-4.44 0l-7.9-9.08a2.94 2.94 0 0 1-.38-3.3l1.55-2.93a2.94 2.94 0 0 1 2.1-1.52Z"
      />
      <path
        fill={props.expired ? '#6D7680' : '#B84A0A'}
        d="M8.3 7.9h2.25l1.45 5.45 1.45-5.45h2.25l-2.6 8.3h-2.2l-2.6-8.3Z"
      />
    </svg>
  );
}

const views = {
  vault: 'Drive.Vault', shared: 'Drive.Shared', files: 'Drive.Files', shares: 'Drive.Shares',
  tasks: 'Drive.Transfers', trash: 'Drive.Trash', search: 'Search', recent: 'Drive.Latest',
  settings: 'Drive.AccountSettings'
} as const;
type SearchTypeKey = 'all' | 'folder' | 'video' | 'audio' | 'document' | 'image' | 'archive' | 'installer' | 'other';
const searchTypeDefs: readonly {key: SearchTypeKey, label: LangPackKey}[] = [
  {key: 'all', label: 'Drive.Everything'},
  {key: 'folder', label: 'Drive.Folder'},
  {key: 'video', label: 'Downloads.Video'},
  {key: 'audio', label: 'Downloads.Audio'},
  {key: 'document', label: 'Downloads.Document'},
  {key: 'image', label: 'Downloads.Image'},
  {key: 'archive', label: 'Downloads.Archive'},
  {key: 'installer', label: 'Drive.Installers'},
  {key: 'other', label: 'Drive.Other'}
];
function classifySearchType(item: DriveItem): Exclude<SearchTypeKey, 'all'> {
  if(item.folder) return 'folder';
  switch(item.fileType) {
    case 2: return 'video';
    case 3: return 'audio';
    case 4: return 'document';
    case 1: return 'image';
    case 5: return 'archive';
    case 8: return 'installer';
  }
  if(/\.(apk|exe|msi|dmg|pkg|deb|rpm|appimage)$/i.test(item.name || '')) return 'installer';
  switch(driveIcon(item)) {
    case 'videocamera': return 'video';
    case 'note': return 'audio';
    case 'image': return 'image';
    case 'archive_box': return 'archive';
    case 'text':
    case 'table':
    case 'statistics_chart':
    case 'document':
    case 'stories_caption':
      return 'document';
    default: return 'other';
  }
}
function HighlightText(props: {text: string, keyword: string}) {
  const parts = createMemo(() => {
    const text = props.text || '';
    const raw = (props.keyword || '').trim();
    if(!raw || !text) return [{text, match: false}];
    const tokens = [...new Set(raw.split(/\s+/).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if(!tokens.length) return [{text, match: false}];
    const re = new RegExp(`(${tokens.join('|')})`, 'gi');
    const result: {text: string, match: boolean}[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while((m = re.exec(text)) !== null) {
      if(m.index > last) result.push({text: text.slice(last, m.index), match: false});
      result.push({text: m[0], match: true});
      last = m.index + m[0].length;
      if(!m[0].length) re.lastIndex++;
    }
    if(last < text.length) result.push({text: text.slice(last), match: false});
    return result.length ? result : [{text, match: false}];
  });
  return (
    <For each={parts()}>{(part) => (
      part.match ? <mark class={driveStyles.searchMark}>{part.text}</mark> : part.text
    )}</For>
  );
}
type DriveIcon = Icon | 'copy_to' | 'move_to' | 'batch_share' | 'direct_link' | 'share_traffic' | 'export_csv' | 'eye' | 'broom' | 'open_folder' | 'more_h' | 'play_outline' | 'pause_outline' | 'settings_hex' | 'power';
const glyphs: Partial<Record<DriveIcon, string>> = {
  down_up: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 16V8l-2 2m6-2v8l2-2',
  settings_hex: 'M12 3 4.5 7.3v9.4L12 21l7.5-4.3V7.3L12 3Zm0 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  power: 'M12 3v8M7.05 6.05a8 8 0 1 0 9.9 0',
  forward: 'M3 21Q3 8 13 8V3l9 9-9 9v-5Q7 16 3 21Z',
  batch_share: 'M4 11v7q0 2 2 2h12q2 0 2-2v-4M13 13q0-6 7-7m-3-3 3 3-3 3',
  direct_link: 'M8 18H6.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.7 8.5a4 4 0 0 1 .3 7.98H16M13 13l-2 5 4-3.5h-2.5l1.5-4.5',
  share_traffic: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19ZM12 8v7.5m-3.2-3.2L12 15.5l3.2-3.2',
  export_csv: 'M12 3v11m-4-4 4 4 4-4M4 16v3q0 2 2 2h12q2 0 2-2v-3',
  eye: 'M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  broom: 'M12 3v7M6 10h12l1.5 9q0 2-2 2h-11q-2 0-2-2L6 10Zm3 5v5m3-5v5m3-5v5',
  play_outline: 'M7 5.6q0-1.2 1.1-.6l10.2 6.4q.9.6 0 1.2L8.1 19q-1.1.6-1.1-.6V5.6Z',
  pause_outline: 'M8.5 5.5v13M15.5 5.5v13',
  open_folder: 'M3 7q0-2 2-2h5l2 2h7q2 0 2 2v1M3 10h16q2 0 1.7 2l-1.2 6q-.3 2-2 2H5q-2 0-2-2v-8Z',
  more_h: 'M6 12a1 1 0 1 0 0 .01M12 12a1 1 0 1 0 0 .01M18 12a1 1 0 1 0 0 .01',
  copy_to: 'M8 8V6q0-2 2-2h9q2 0 2 2v9q0 2-2 2h-2M5 8h9q2 0 2 2v9q0 2-2 2H5q-2 0-2-2v-9q0-2 2-2Zm2.5 6.5h4.5m-1.8-2 2 2-2 2',
  move_to: 'M10 4h8q2 0 2 2v12q0 2-2 2h-8M3 12h11m-3-3 3 3-3 3',
  apps: 'M5 3h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM16 3h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2V5q0-2 2-2ZM5 14h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM16 14h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2v-3q0-2 2-2Z',
  delete: 'M2 6h20M9 3q3-3 6 0M4 6l2 14q0 2 2 2h8q2 0 2-2l2-14M9 15l3-5 3 5M10 17h4',
  filter: 'M3 5q0-1 1-1h16q2 0 1 2l-7 7v7l-4-1v-6L3 6Z',
  sort_name: 'M3 6h12M3 12h10M3 18h9M18 5v14l-3-3m3 3 3-3',
  rightpanel: 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3ZM9 5v14m6-14v14',
  list: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  upload: 'M12 14V3L7 8m5-5 5 5M3 15v3q0 2 2 2h14q2 0 2-2v-3',
  folder_add: 'M10 20H4q-2 0-2-2V5q0-2 2-2h6l3 3h7q2 0 2 2v5M17 13v9m-4.5-4.5h9',
  cloud: 'M9 20a6 6 0 0 1-3-11 7 7 0 0 1 13 1 5 5 0 0 1-3 10M12 20V10l-3 3m3-3 3 3',
  rotate_right: 'M20 10a9 9 0 1 0 0 6M20 4v6h-6'
};
const navigation = {files: 'folder', tasks: 'down_up', shares: 'forward', trash: 'delete'} as const;
const modes = {
  columns: ['rightpanel', 'Drive.Columns'], list: ['list', 'Drive.List'], grid: ['apps', 'Drive.Grid']
} as const;
type Extra = 'blank' | 'account' | 'clear' | 'filter' | 'sort' | 'batchMore' | 'directLink';
const recentOps = {
  view: 'Drive.RecentViewed',
  upload: 'Drive.RecentUploaded',
  download: 'Drive.RecentDownloaded',
  delete: 'Drive.RecentDeleted',
  share: 'Drive.RecentShared'
} as const;
const filters = [2, 3, 1, 4, 5, 9, -1];
const mobileFilters = [2, 1, 3, 4, 5, 9, -1];
const taskStatus = [
  'Downloads.Queued', 'Drive.Running', 'Downloads.Completed', 'Downloads.Failed', 'Chat.Service.Call.Cancelled', 'Drive.Partial'
] as const;
const labels = {
  moveIn: 'Drive.MoveIn', moveOut: 'Drive.MoveOut',
  updateShare: 'Drive.UpdateShare', restoreShare: 'Drive.RestoreShare', clearTrash: 'Drive.ClearTrash',
  clearInvalidShares: 'Drive.ClearInvalidShares', unlock: 'Drive.Unlock',
  mkdir: 'Drive.New', rename: 'Drive.Rename', batchRename: 'Drive.BatchRename', delete: 'Drive.Remove', purge: 'Drive.DeleteForever', recycle: 'Drive.Restore',
  copy: 'Copy', move: 'Drive.Move', share: 'Drive.Share', batchShare: 'Drive.BatchShare', unshare: 'Drive.Unshare',
  import: 'Drive.Import', offline: 'Drive.Offline', retryTask: 'Drive.RetryTask', deleteTask: 'Drive.DeleteTask',
  deleteRecent: 'Drive.ClearRecent'
} as const;
const fields = {
  share: 'Drive.Name', updateShare: 'Drive.Name', mkdir: 'Drive.Name', rename: 'Drive.Name', import: 'Drive.ImportUrl', offline: 'Drive.Url'
} as const;
const errors = ['Locked', 'VaultError', 'Expired', 'Invalid', 'Unsupported', 'Busy', 'LoginFailed', 'Captcha', 'Pending', 'QrExpired', 'Rejected', 'InvalidList', 'Storage'];
type Action = Exclude<DriveAction, 'setDirectLink' | 'unsetDirectLink' | 'getDirectLink' | 'collectFolder' | 'uncollectFolder'> | 'purge' | 'batchShare' | 'batchRename';
const batchRenameModes = ['Drive.BatchRenameAffix', 'Drive.BatchRenameReplace', 'Drive.BatchRenameNumber'] as const;
const categories: Record<number, LangPackKey> = {
  0: 'Drive.Everything',
  [-1]: 'Drive.Other',
  8: 'Drive.Installers',
  1: 'Downloads.Image',
  2: 'Downloads.Video',
  3: 'Downloads.Audio',
  4: 'Downloads.Document',
  5: 'Downloads.Archive',
  9: 'Drive.Torrents'
};
const sortLabels: Record<string, readonly (readonly [number, LangPackKey])[]> = {
  files: [[0, 'Drive.SortName'], [1, 'Drive.SortSize'], [2, 'Drive.Created'], [3, 'Drive.Updated'], [4, 'Drive.Type']],
  trash: [[10, 'Drive.FileName'], [11, 'Drive.Retention'], [12, 'Drive.Removed'], [13, 'Drive.Size'], [14, 'Drive.Type']],
  shares: [[2, 'Drive.FileName'], [3, 'Drive.TrafficStatus'], [1, 'Drive.ShareTime'], [4, 'Drive.Status']]
};
const mobileFileSortLabels: readonly (readonly [number, LangPackKey])[] = [
  [0, 'Drive.SortName'], [2, 'Drive.Created'], [3, 'Drive.Updated'], [4, 'Drive.Type'], [1, 'Drive.SortSize']
];
type Location = {
  filters?: number[], ref?: string, category?: number, orderBy?: number, sortType?: number,
  view: DriveView, path: DriveItem[], query?: string, page: number, cursors?: string[], completed?: boolean
};
const root = (view: DriveView = 'files'): Location => ({
  view, path: [], page: 0,
  ...view === 'files' && {orderBy: 3, sortType: 1},
  ...view === 'shares' && {orderBy: 1, sortType: 1},
  ...view === 'trash' && {orderBy: 12, sortType: 1}
});

function checkAndroidPlatform() {
  return (globalThis as {__twebPlatform?: string}).__twebPlatform === 'android' ||
    (typeof document !== 'undefined' && document.documentElement.getAttribute('data-platform') === 'android');
}

function checkMobileViewport(win: Window) {
  return checkAndroidPlatform() || (win?.innerWidth > 0 && win.innerWidth <= 760);
}

const fabUploadTiles: readonly {key: string, label: LangPackKey, icon: DriveIcon, accept?: string}[] = [
  {key: 'video', label: 'Downloads.Video', icon: 'videocamera', accept: 'video/*'},
  {key: 'image', label: 'Downloads.Image', icon: 'image', accept: 'image/*'},
  {key: 'audio', label: 'Downloads.Audio', icon: 'note', accept: 'audio/*'},
  {key: 'doc', label: 'Downloads.Document', icon: 'document', accept: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json,.log'},
  {key: 'app', label: 'Drive.Installers', icon: 'devices', accept: '.apk,.exe,.msi,.dmg,.zip'},
  {key: 'archive', label: 'Downloads.Archive', icon: 'archive_box', accept: '.zip,.rar,.7z,.tar,.gz'},
  {key: 'all', label: 'Drive.FileTitle', icon: 'folder'},
  {key: 'mkdir', label: 'Drive.New', icon: 'folder_add'}
];

const homeCategoryTiles: readonly {category: number, label: LangPackKey, icon: DriveIcon}[] = [
  {category: 2, label: 'Downloads.Video', icon: 'videocamera'},
  {category: 1, label: 'Downloads.Image', icon: 'image'},
  {category: 3, label: 'Downloads.Audio', icon: 'note'},
  {category: 4, label: 'Downloads.Document', icon: 'document'},
  {category: 8, label: 'Drive.Installers', icon: 'devices'}
];

export default function Guangya(props: {onClose?: () => void} = {}) {
  let active = true;
  let drive: HTMLDivElement;
  const getDoc = () => drive?.ownerDocument || document;
  const getWin = () => drive?.ownerDocument?.defaultView || window;
  const [mobile, setMobile] = createSignal(checkMobileViewport(typeof window !== 'undefined' ? window : undefined));
  const [mobileTab, setMobileTab] = createSignal<'home' | 'files' | 'tasks' | 'me'>('home');
  const [fabOpen, setFabOpen] = createSignal(false);
  const [mobileSearchActive, setMobileSearchActive] = createSignal(false);
  const [mobileShareFilter, setMobileShareFilter] = createSignal<'all' | 'valid' | 'expired'>('all');
  const [mobileSettingsPage, setMobileSettingsPage] = createSignal<DriveSettingsTab>();
  const [selectMode, setSelectMode] = createSignal(false);
  const [mobileListScrolled, setMobileListScrolled] = createSignal(false);
  const [pullDistance, setPullDistance] = createSignal(0);
  const [pullRefreshing, setPullRefreshing] = createSignal(false);
  let typedUploadInput: HTMLInputElement;
  const isZhUI = () => (I18n.getLastRequestedNormalizedLangCode() || '').startsWith('zh') ||
    document.documentElement.lang?.startsWith('zh');
  const uiText = (zh: string, en: string) => isZhUI() ? zh : en;
  onMount(() => {
    const win = getWin();
    const sync = () => setMobile(checkMobileViewport(win));
    sync();
    win.addEventListener('resize', sync);
    win.addEventListener('tweb-device-form-change', sync);
    onCleanup(() => {
      win.removeEventListener('resize', sync);
      win.removeEventListener('tweb-device-form-change', sync);
    });
  });
  const createWindowResizeObserver = (callback: ResizeObserverCallback) => {
    const RO = getWin().ResizeObserver || ResizeObserver;
    return new RO(callback);
  };
  let list: HTMLDivElement;
  let viewer: InstanceType<typeof hotReloadGuard.AppMediaViewerExternal>;
  let docViewer: ReturnType<typeof openDocumentViewer>;
  const [query, setQuery] = createSignal('');
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [suggestItems, setSuggestItems] = createSignal<DriveItem[]>([]);
  const [suggestTotal, setSuggestTotal] = createSignal<number>();
  const [suggestLoading, setSuggestLoading] = createSignal(false);
  const [suggestIndex, setSuggestIndex] = createSignal(-1);
  const [searchTotal, setSearchTotal] = createSignal<number>();
  const [searchType, setSearchType] = createSignal<SearchTypeKey>('all');
  const [searchSort, setSearchSort] = createSignal<{by: number, desc: boolean}>({by: 3, desc: true});
  let searchWrap: HTMLDivElement;
  let searchInput: HTMLInputElement;
  let searchTimer: number;
  let searchSeq = 0;
  let searchComposing = false;
  let searchReturnLocation: Location = root();
  const [anchor, setAnchor] = createSignal<{x: number, y: number, above: number, right?: number}>();
  const [extra, setExtra] = createSignal<Extra>();
  const [preview, setPreview] = createSignal(false);
  const [picker, setPicker] = createSignal<DriveItem[]>();
  const [pickPath, setPickPath] = createSignal<DriveItem[]>([]);
  const [pickPage, setPickPage] = createSignal(0);
  const [pickNext, setPickNext] = createSignal(false);
  let input: HTMLInputElement;
  const client = driveClient(() => active);
  const [searchHistory, setSearchHistory] = createSignal<string[]>(client.searchHistory());
  const [busy, setBusy] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [signedIn, setSignedIn] = createSignal(false);
  const [phone, setPhone] = createSignal('');
  const [sent, setSent] = createSignal(false);
  const [scanning, setScanning] = createSignal(false);
  const [qr, setQr] = createSignal<HTMLElement>();
  const [cursor, setCursor] = createSignal<string>();
  let timer: number;
  const [code, setCode] = createSignal('');
  const [profile, setProfile] = createSignal<DriveProfile>();
  const [avatarFailed, setAvatarFailed] = createSignal(false);
  createEffect(() => {
    profile()?.avatar;
    setAvatarFailed(false);
  });
  const user = rootScope.myId;
  const [driveSettings, setDriveSettings] = createSignal<DriveSettings>(client.loadSettings());
  onCleanup(driveSettingsFor(user).subscribe(setDriveSettings));
  const [defaultDownloadDir, setDefaultDownloadDir] = createSignal<string>('');
  let lastDetectedClipboard = '';
  let powerSaveActive = false;
  const [location, setLocation] = createSignal(root());
  const [items, setItems] = createSignal<DriveItem[]>([]);
  const [selected, setSelected] = createSignal<DriveItem>();
  const [action, setAction] = createSignal<Action>();
  const [value, setValue] = createSignal('');
  const [message, setMessage] = createSignal<LangPackKey>();
  const [providerCode, setProviderCode] = createSignal<number>();
  const [hasNext, setHasNext] = createSignal(false);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [loadedPage, setLoadedPage] = createSignal(0);
  const [skipped, setSkipped] = createSignal(0);
  const [progress, setProgress] = createSignal<number>();
  const [link, setLink] = createSignal<string>();
  const [info, setInfo] = createSignal<DriveResult>();
  const [options, setOptions] = createSignal<ShareOptions>({});
  const [renameMode, setRenameMode] = createSignal(0);
  const [renameFirst, setRenameFirst] = createSignal('');
  const [renameSecond, setRenameSecond] = createSignal('');
  const [batch, setBatch] = createSignal<DriveItem[]>();
  const [taskId, setTaskId] = createSignal<string>();
  const [transfer, setTransfer] = createSignal<'upload' | 'download' | 'cloud'>('cloud');
  const [shareSection, setShareSection] = createSignal<'record' | 'directTraffic' | 'shareTraffic'>('record');
  const {uploadHistory: uploads, saveUploadHistory: setUploads, linkedUploads} = client;
  const uploadRows = createMemo(() => [...linkedUploads(), ...uploads()]);
  const [localDownloads, setDownloads] = createSignal<DriveItem[]>([]);
  const downloads = createMemo(() => [...client.linkedDownloads(), ...localDownloads()]);
  const activeCount = createMemo(() => uploadRows().filter(row => row.status === 1).length +
    downloads().filter(row => row.status === 1).length);
  const [taskTotal, setTaskTotal] = createSignal<number>();
  const [otherCount, setOtherCount] = createSignal<number>();
  const [done, setDone] = createSignal(false);
  const localRows = () => transfer() === 'upload' ? uploadRows() : downloads();
  const localTransfer = () => view() === 'tasks' && transfer() !== 'cloud';
  const finished = (entry: DriveItem) => entry.status === 2;
  const transferRows = () => localTransfer() ? localRows().filter((entry) => finished(entry) === done()) : items();
  const [vaultUpdated, setVaultUpdated] = createSignal<number>();
  const [advancedLinks, setAdvancedLinks] = createSignal(false);
  const [vaultRoot, setVaultRoot] = createSignal<string>();
  const [mode, setMode] = createSignal<keyof typeof modes>('list');
  const [categoryModes, setCategoryModes] = createSignal<Record<number, 'list' | 'grid'>>({1: 'grid', 2: 'grid', 3: 'grid'});
  const [draft, setDraft] = createSignal<number[]>([]);
  const [quickAccess, setQuickAccess] = createSignal<DriveItem[]>([]);
  const [quickAccessLoaded, setQuickAccessLoaded] = createSignal(false);
  const [quickAccessMax, setQuickAccessMax] = createSignal<number>();
  const [quickAccessExpanded, setQuickAccessExpanded] = createSignal(false);
  const [clipboard, setClipboard] = createSignal<{items: DriveItem[], op: 'copy' | 'move'}>();
  const [parents, setParents] = createSignal<DriveItem[][]>([]);
  const [recentBatch, setRecentBatch] = createSignal<DriveItem>();
  const [contextMenu, setContextMenu] = createSignal(false);
  const [hoverMenu, setHoverMenu] = createSignal<{
    key: string,
    item?: DriveItem,
    rect?: {left: number, right: number, top: number, bottom: number},
    up?: boolean,
    end?: boolean
  }>();
  let hoverCloseTimer: number;
  const clearHoverTimer = () => {
    window.clearTimeout(hoverCloseTimer);
    hoverCloseTimer = undefined;
  };
  const closeHoverMenu = () => {
    clearHoverTimer();
    setHoverMenu(undefined);
  };
  const openHover = (key: string, trigger?: HTMLElement | null, item?: DriveItem) => {
    if(busy() || layer() || unlocking() || editing()) return;
    clearHoverTimer();
    let up = false;
    let end = false;
    let rect: {left: number, right: number, top: number, bottom: number};
    if(trigger) {
      const triggerRect = trigger.getBoundingClientRect();
      if(drive) {
        const driveRect = drive.getBoundingClientRect();
        rect = {
          left: triggerRect.left - driveRect.left,
          right: triggerRect.right - driveRect.left,
          top: triggerRect.top - driveRect.top,
          bottom: triggerRect.bottom - driveRect.top
        };
        if(driveRect.width > 0 && driveRect.right - triggerRect.left < 180) {
          end = true;
        }
      }
      if(list && list.contains(trigger)) {
        const listRect = list.getBoundingClientRect();
        if(listRect.height > 0 && listRect.bottom - triggerRect.bottom < 220 && triggerRect.top - listRect.top > 180) {
          up = true;
        }
      }
    }
    setHoverMenu({key, item, rect, up, end});
  };
  const scheduleCloseHover = (key: string) => {
    clearHoverTimer();
    hoverCloseTimer = window.setTimeout(() => {
      if(hoverMenu()?.key === key) setHoverMenu(undefined);
    }, 150);
  };
  onCleanup(clearHoverTimer);
  createEffect(() => {
    if(!hoverMenu()) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if(!target?.closest(`.${driveStyles.hoverMenu}, [data-hover-menu]`)) closeHoverMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if(event.key === 'Escape') closeHoverMenu();
    };
    const doc = getDoc();
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
    });
  });
  let directoryInput: HTMLInputElement;
  let btInput: HTMLInputElement;
  let rangeStart: DriveItem;
  const view = () => location().view;
  const isRecent = () => view() === 'recent';
  const isSearch = () => view() === 'search';
  const isTrash = () => view() === 'trash';
  const trashRetentionDays = () => profile()?.trashRetentionDays || (profile()?.vip ? 100 : 10);
  const trashRemainText = (item: DriveItem, plain = false): any => {
    let days: number | undefined;
    if(item.leftDays != null && item.leftDays >= 0) {
      days = Math.ceil(item.leftDays);
    } else if(item.leftTime != null && item.leftTime > 0) {
      days = Math.max(1, Math.ceil(item.leftTime / 86400));
    } else if(item.expireTime > 0) {
      days = Math.max(0, Math.ceil((item.expireTime - Date.now() / 1000) / 86400));
    } else if(item.updated > 0) {
      const ts = item.updated > 1e12 ? item.updated / 1000 : item.updated;
      days = Math.max(0, Math.ceil((ts + trashRetentionDays() * 86400 - Date.now() / 1000) / 86400));
    }
    return days == null ? '–' : plain ? I18n.formatReactive('Drive.TrashDaysLeft', [String(days)]) : i18n('Drive.TrashDaysLeft', [String(days)]);
  };
  const isCategory = () => !!location().category;
  const inRecentBatch = () => isRecent() && !!recentBatch();
  const isRecentGroup = (item: DriveItem) => !!item.recentFiles?.length && item.recentCount > 1;
  const recentActionLabel = (item: DriveItem) => item.recentLabel || i18n(recentOps[item.recentOp] || 'Drive.RecentViewed');
  const searchTypeCounts = createMemo(() => {
    const counts: Record<SearchTypeKey, number> = {
      all: 0, folder: 0, video: 0, audio: 0, document: 0, image: 0, archive: 0, installer: 0, other: 0
    };
    if(!isSearch()) return counts;
    const rows = items();
    counts.all = rows.length;
    for(const item of rows) {
      counts[classifySearchType(item)]++;
    }
    return counts;
  });
  const sortedSearchItems = createMemo(() => {
    if(!isSearch()) return items();
    I18n.langApplyVersion();
    const filter = searchType();
    const filtered = filter === 'all' ? items() : items().filter((item) => classifySearchType(item) === filter);
    const {by, desc} = searchSort();
    const dir = desc ? -1 : 1;
    const locale = I18n.getLastRequestedNormalizedLangCode() || undefined;
    return [...filtered].sort((a, b) => {
      if(by === 0) {
        if(!!a.folder !== !!b.folder) return a.folder ? -1 : 1;
        return a.name.localeCompare(b.name, locale, {numeric: true, sensitivity: 'base'}) * dir;
      }
      if(by === 1) {
        return ((a.folder ? -1 : (a.size || 0)) - (b.folder ? -1 : (b.size || 0))) * dir;
      }
      return ((a.updated || 0) - (b.updated || 0)) * dir;
    });
  });
  const searchResultCount = () => {
    const filter = searchType();
    if(filter !== 'all') return searchTypeCounts()[filter];
    return searchTotal() ?? items().length;
  };
  const visible = () => {
    const base = inRecentBatch() ? recentBatch().recentFiles : isSearch() ? sortedSearchItems() : items();
    if(mobile() && view() === 'shares' && shareSection() === 'record') {
      const f = mobileShareFilter();
      if(f === 'valid') return base.filter((entry) => (entry.shareStatus ?? 1) === 1);
      if(f === 'expired') return base.filter((entry) => (entry.shareStatus ?? 1) !== 1);
    }
    return base;
  };
  const atRoot = () => view() === 'files' && !folder() && !location().category;
  const quickAccessIds = createMemo(() => new Set(quickAccess().map((entry) => entry.id).filter(Boolean)));
  const canQuickAccess = (item?: DriveItem) => !!(item?.id && item.folder && !vaultRoot());
  const isPinned = (item?: DriveItem) => !!(canQuickAccess(item) && (quickAccessLoaded() ? quickAccessIds().has(item.id) : item.collected));
  const availableModes = () => isCategory() ? (['list', 'grid'] as const) : (Object.keys(modes) as (keyof typeof modes)[]);
  const activeMode = (): keyof typeof modes => isCategory() ? (categoryModes()[location().category] || 'list') : mode();
  const chooseMode = (key: keyof typeof modes) => {
    if(isCategory() && key !== 'columns') setCategoryModes((prev) => ({...prev, [location().category]: key}));
    else setMode(key);
  };
  const layout = () => !isRecent() && !isSearch() && (regular() || view() === 'shared') ? activeMode() : 'list';
  const categoryKindLabel = (item: DriveItem) => {
    const ext = !item.folder && /\.([a-z0-9]{1,8})$/i.exec(item.name || '')?.[1]?.toLowerCase();
    return ext || typeLabel(item);
  };
  const editing = () => action() === 'mkdir' || (!mobile() && action() === 'rename');
  function forget(files: DriveItem[]) {
    const remove = new Set(files.map((file) => file.id));
    const keep = (entry: DriveItem) => !remove.has(entry.id);
    setQuickAccess((prev) => prev.filter(keep));
    if(clipboard()?.items.some((file) => remove.has(file.id))) setClipboard(undefined);
  }
  let password: HTMLInputElement;
  let reloadFilesOnDismiss = false;
  let torrent: HTMLInputElement;
  let destination: Location;
  const expandEntries = (entries: DriveItem[]) => entries.flatMap((entry) => entry?.recentFiles?.length ? entry.recentFiles : entry ? [entry] : []);
  const chosen = () => expandEntries(batch()?.length ? batch() : selected() ? [selected()] : []);
  const ids = () => chosen().map((item) => item.id);
  const multiple = () => chosen().length > 1;
  const batchRenamePlan = createMemo(() => {
    const kind = renameMode();
    const first = renameFirst();
    const second = renameSecond();
    return chosen().map((item, index) => {
      const dot = item.folder ? -1 : item.name.lastIndexOf('.');
      const stem = dot > 0 ? item.name.slice(0, dot) : item.name;
      const ext = dot > 0 ? item.name.slice(dot) : '';
      let next = item.name;
      if(kind === 0) {
        next = `${first}${stem}${second}${ext}`;
      } else if(kind === 1) {
        next = first ? `${stem.split(first).join(second)}${ext}` : item.name;
      } else if(kind === 2) {
        const base = first.trim();
        next = base ? `${base}_${index + 1}${ext}` : item.name;
      }
      return {item, next: next.trim()};
    });
  });
  const batchRenameReady = () => {
    const plan = batchRenamePlan();
    return plan.length > 0 && plan.every(({next}) => !!next) && plan.some(({item, next}) => next !== item.name);
  };
  type PickerSource = {items: DriveItem[], op: 'move' | 'copy'} | {
    op: 'destination', save: (path: DriveItem[]) => Promise<void>
  };
  const [source, setSource] = createSignal<PickerSource>();
  const [newFolder, setNewFolder] = createSignal<string>();
  const folder = () => lastItem(location().path);
  const parentId = () => folder()?.id || vaultRoot() || '';
  const regular = () => view() === 'files' || view() === 'search' || view() === 'vault' || view() === 'recent';
  const home = () => root(vaultRoot() ? 'vault' : 'files');
  const sortKeys = () => {
    if(isRecent()) return undefined;
    if(isSearch()) return mobile() ? mobileFileSortLabels : sortLabels.files;
    const key = view() === 'vault' || view() === 'shared' ? 'files' : view();
    if(mobile() && key === 'files') return mobileFileSortLabels;
    return sortLabels[key];
  };
  const visual = (item: DriveItem) => ['image', 'video'].includes(previewKind(item));
  const previewableSiblings = () => visible().filter((entry) => previewKind(entry) && !visual(entry) && !['text', 'pdf', 'audio'].includes(previewKind(entry)));
  const currentPathText = () => [I18n.formatReactive(views[location().view]), ...location().path.map((part) => part.name)].join(' / ');

  function viewFile(item: DriveItem) {
    const kind = previewKind(item);
    if(visual(item) || kind === 'audio') {
      const match = kind === 'audio' ?
        (entry: DriveItem) => previewKind(entry) === 'audio' :
        visual;
      const siblings = visible().includes(item) ? visible().filter(match) : [item];
      const ref = location().ref;
      viewer = new hotReloadGuard.AppMediaViewerExternal();
      viewer.open(siblings.map((entry) => ({
        name: entry.name,
        video: previewKind(entry) === 'video',
        audio: previewKind(entry) === 'audio',
        thumbnail: entry.thumbnail,
        download: () => downloadFiles([entry], ref),
        bind: (element, signal, fail) => bindDriveMedia(entry, client, ref, element, signal, lock, fail)
      })), siblings.indexOf(item));
      return;
    }
    if(kind === 'text' || kind === 'pdf') {
      const ref = location().ref;
      const canModify = regular() && !vaultRoot();
      docViewer = openDocumentViewer({
        name: item.name,
        kind,
        size: item.size,
        date: item.updated,
        dateLabel: 'DocumentViewer.Updated',
        location: currentPathText(),
        forwardTitle: 'Drive.Share',
        targetDocument: getDoc(),
        load: (signal) => kind === 'pdf' ?
          fetchDrivePdf(item, client, ref, signal, lock) :
          fetchDriveText(item, client, ref, signal, lock),
        onDownload: () => download(item),
        onForward: canModify ? (close) => {
          close();
          setBatch([item]);
          setSelected(item);
          start('share');
        } : undefined,
        onDelete: canModify ? (close) => {
          close();
          setBatch([item]);
          setSelected(item);
          start('delete');
        } : undefined
      });
      return;
    }
    setPreview(true);
    setSelected(item);
  }

  function leaveVault() {
    client.leave();
    setVaultRoot(undefined);
    setClipboard(undefined);
    setParents([]);
    clearSelection();
    setItems([]);
    setLocation(root());
  }

  function enterVault() {
    const id = client.enter();
    if(!id) return start('unlock');
    setClipboard(undefined);
    setVaultRoot(id);
    setItems([]);
    setLocation(root('vault'));
    return navigate(home());
  }

  function lock() {
    void viewer?.closeWhenIdle();
    docViewer?.close();
    setSkipped(0);
    setHasNext(false);
    setLoadingMore(false);
    setLoadedPage(0);
    setParents([]);
    setRecentBatch(undefined);
    setClipboard(undefined);
    setVaultRoot(undefined);
    setSource(undefined);
    setItems([]);
    clearSelection();
    setLocation(root());
    setMessage('Drive.Locked');
    return client.lock();
  }
  const requiresPassword = (op: Action) => op === 'unlock' || op === 'moveIn';

  onCleanup(() => {
    active = false;
    if(uploadControls.size) {
      client.saveUploadHistory(uploads().map(row => row.canControl ? {...row, canControl: false, status: 3, speed: 0} : row));
    }
    if(!viewer?.isDetachedWindow || vaultRoot()) {
      void viewer?.closeWhenIdle();
    }
    docViewer?.close();
    client.leave();
    window.clearTimeout(timer);
    window.clearTimeout(searchTimer);
  });

  function recordSearchHistory(term: string) {
    const trimmed = term.trim();
    if(!trimmed) return;
    const next = client.saveSearchHistory([trimmed, ...searchHistory().filter((entry) => entry !== trimmed)]);
    setSearchHistory(next);
  }

  function clearSearchHistory() {
    setSearchHistory(client.saveSearchHistory([]));
  }

  function closeSearchDropdown() {
    setSearchOpen(false);
    setMobileSearchActive(false);
    setSuggestIndex(-1);
  }

  function scheduleLiveSearch(raw: string) {
    window.clearTimeout(searchTimer);
    setSuggestIndex(-1);
    const trimmed = raw.trim();
    if(!trimmed) {
      ++searchSeq;
      setSuggestItems([]);
      setSuggestTotal(undefined);
      setSuggestLoading(false);
      return;
    }
    setSuggestLoading(true);
    const seq = ++searchSeq;
    searchTimer = window.setTimeout(() => {
      void client.call({op: 'search', name: trimmed, page: 0, pageSize: 10}).then((res) => {
        if(!active || seq !== searchSeq) return;
        const rows = res.items || [];
        setSuggestItems(rows);
        setSuggestTotal(typeof res.total === 'number' ? res.total : rows.length);
        setSuggestLoading(false);
      }).catch(() => {
        if(!active || seq !== searchSeq) return;
        setSuggestItems([]);
        setSuggestTotal(undefined);
        setSuggestLoading(false);
      });
    }, 220);
  }

  let searchReturnTab: 'home' | 'files' | 'tasks' | 'me' = 'files';
  function openMobileSearch() {
    searchReturnTab = mobileTab();
    if(view() !== 'search') {
      searchReturnLocation = location();
    }
    clearSelection();
    setFabOpen(false);
    setMobileSearchActive(true);
    setSearchOpen(true);
  }

  function scheduleMobileLiveSearch(raw: string) {
    window.clearTimeout(searchTimer);
    const trimmed = raw.trim();
    if(!trimmed) {
      ++searchSeq;
      if(view() === 'search') {
        const back = searchReturnLocation.view === 'search' ? root() : searchReturnLocation;
        setSearchType('all');
        setSearchTotal(undefined);
        void navigate(back);
      }
      return;
    }
    const seq = ++searchSeq;
    searchTimer = window.setTimeout(() => {
      if(!active || seq !== searchSeq) return;
      recordSearchHistory(trimmed);
      if(view() !== 'search') {
        searchReturnLocation = location();
      }
      setSearchType('all');
      setSearchTotal(undefined);
      setMobileTab('files');
      void navigate({...root('search'), query: trimmed});
    }, 260);
  }

  function exitMobileSearch() {
    window.clearTimeout(searchTimer);
    ++searchSeq;
    closeSearchDropdown();
    searchInput?.blur();
    setSearchType('all');
    setSearchTotal(undefined);
    setQuery('');
    setMobileTab(searchReturnTab);
    if(view() === 'search') {
      const back = searchReturnLocation.view === 'search' ? root() : searchReturnLocation;
      if(searchReturnTab === 'files' && back.view !== 'tasks') {
        void navigate(back);
      } else {
        setLocation(back);
      }
    }
  }

  let vaultReturnTab: 'files' | 'me' = 'files';
  function openHomeCategory(category: number) {
    setMobileTab('files');
    void navigate({...root('files'), category});
  }

  function openMobileTab(tab: 'home' | 'files' | 'tasks' | 'me') {
    setFabOpen(false);
    closeSearchDropdown();
    clearSelection();
    setMobileListScrolled(false);
    setPullDistance(0);
    if(tab === 'home') {
      setMobileTab('home');
      if(vaultRoot()) leaveVault();
      if(!quickAccessLoaded()) void loadQuickAccess();
      return;
    }
    if(tab === 'me') {
      setMobileTab('me');
      return;
    }
    if(tab === 'tasks') {
      setMobileTab('tasks');
      if(view() !== 'tasks') {
        void switchView('tasks');
      }
      if(activeCount()) {
        setDone(false);
        setTransfer(uploadRows().some((row) => row.status === 1) ? 'upload' : 'download');
      }
      return;
    }
    setMobileTab('files');
    if(vaultRoot()) leaveVault();
    if(view() !== 'files' || location().category || location().path.length > 0) {
      void navigate(root('files'));
    }
  }

  const isMobileFullscreenSubpage = () =>
    mobileSearchActive() ||
    isSearch() ||
    unlocking() ||
    (mobile() && (action() === 'offline' || action() === 'batchRename')) ||
    (mobileTab() === 'files' && (view() === 'shares' || view() === 'trash' || view() === 'settings' || isCategory()));

  function handleMobileBack() {
    if(fabOpen()) {
      setFabOpen(false);
      return true;
    }
    if(mobileSearchActive() || isSearch()) {
      exitMobileSearch();
      return true;
    }
    if(searchOpen()) {
      closeSearchDropdown();
      searchInput?.blur();
      return true;
    }
    if(unlocking()) {
      dismiss();
      if(vaultReturnTab === 'me') {
        vaultReturnTab = 'files';
        setMobileTab('me');
      }
      return true;
    }
    if(layer() || editing()) {
      dismiss();
      return true;
    }
    if(batch()?.length || selectMode()) {
      clearSelection();
      return true;
    }
    if(mobileTab() === 'me') {
      setMobileTab('home');
      return true;
    }
    if(mobileTab() === 'files') {
      if(view() === 'settings' && mobileSettingsPage()) {
        setMobileSettingsPage(undefined);
        return true;
      }
      if(view() === 'settings') {
        setMobileTab('me');
        setLocation(root('files'));
        return true;
      }
      if(inRecentBatch()) {
        setRecentBatch(undefined);
        return true;
      }
      if(location().path.length > 0) {
        void navigate({...location(), path: location().path.slice(0, -1), page: 0});
        return true;
      }
      if(vaultRoot()) {
        leaveVault();
        return true;
      }
      if(location().category) {
        setMobileTab('home');
        void navigate(root('files'));
        return true;
      }
      if(view() === 'shares' || view() === 'trash' || view() === 'recent') {
        setMobileTab('me');
        return true;
      }
    }
    if(mobileTab() !== 'home') {
      setMobileTab('home');
      return true;
    }
    if(props.onClose) {
      props.onClose();
      return true;
    }
    return false;
  }

  createEffect(() => {
    if(!mobile()) return;
    const doc = getDoc();
    const onAndroidBack = (event: Event) => {
      if(handleMobileBack()) event.preventDefault();
    };
    doc.addEventListener('tweb-android-back', onAndroidBack);
    onCleanup(() => doc.removeEventListener('tweb-android-back', onAndroidBack));
  });

  function submitSearch(raw = query()) {
    const trimmed = raw.trim();
    if(!trimmed) return;
    window.clearTimeout(searchTimer);
    ++searchSeq;
    closeSearchDropdown();
    searchInput?.blur();
    recordSearchHistory(trimmed);
    if(view() !== 'search') {
      searchReturnLocation = location();
    }
    setSearchType('all');
    setSearchTotal(undefined);
    setQuery(trimmed);
    setMobileTab('files');
    navigate({...root('search'), query: trimmed});
  }

  function exitSearch() {
    closeSearchDropdown();
    setSearchType('all');
    setSearchTotal(undefined);
    setQuery('');
    const back = searchReturnLocation.view === 'search' ? root() : searchReturnLocation;
    navigate(back);
  }

  function openSuggestItem(item: DriveItem) {
    const trimmed = query().trim();
    if(trimmed) recordSearchHistory(trimmed);
    closeSearchDropdown();
    searchInput?.blur();
    if(item.folder) open(item);
    else if(previewKind(item)) viewFile(item);
    else void openFileLocation(item);
  }

  createEffect(() => {
    if(!searchOpen()) return;
    const doc = getDoc();
    const onPointerDown = (event: PointerEvent) => {
      if(searchWrap && !searchWrap.contains(event.target as Node)) closeSearchDropdown();
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    onCleanup(() => doc.removeEventListener('pointerdown', onPointerDown, true));
  });

  function stopScan() {
    window.clearTimeout(timer);
    setScanning(false);
    setQr(undefined);
    setMessage(undefined);
  }

  function schedulePoll(seconds: number) {
    timer = window.setTimeout(() => {
      if(!active || !scanning()) return;
      void run(async() => {
        try {
          const result = await client.call({op: 'qrPoll'});
          if(!result.signedIn) {
            schedulePoll(result.interval);
            return;
          }
        } catch(error) {
          setQr(undefined);
          throw error;
        }
        stopScan();
        setSignedIn(true);
        if(client.persistent) {
          void import('@lib/files/transferRunner').then(({restoreTransfers}) => restoreTransfers());
          void import('@lib/files/telegramExportRunner').then(({restoreExports}) => restoreExports(true));
        }
        await refresh();
      });
    }, seconds * 1000);
  }

  function startScan() {
    return run(async() => {
      stopScan();
      setScanning(true);
      setSent(false);
      setCode('');
      const [{url, interval}, {default: QRCodeStyling}] = await Promise.all([
        client.call({op: 'qrStart'}), import('qr-code-styling' as any)
      ]);
      if(!active) return;
      const host = getDoc().createElement('div');
      host.className = driveStyles.qr;
      new QRCodeStyling({data: url, type: 'svg', width: 224, height: 224, margin: 16}).append(host);
      setQr(host);
      schedulePoll(interval);
    });
  }

  function clearSelection() {
    reloadFilesOnDismiss = false;
    closeHoverMenu();
    setAnchor(undefined);
    setExtra(undefined);
    setPreview(false);
    setInfo(undefined);
    setSelected(undefined);
    setAction(undefined);
    setBatch(undefined);
    setSelectMode(false);
    setOptions({});
    setCode('');
    setLink(undefined);
    setValue('');
  }

  function reset() {
    setSkipped(0);
    setHasNext(false);
    setLoadingMore(false);
    setLoadedPage(0);
    stopScan();
    clearSelection();
    uploadControls.forEach(entry => entry.cancelled = true);
    setUploads([]);
    setDownloads([]);
    if(client.persistent) void import('@lib/files/telegramExportRunner').then(({resetExports}) => resetExports(user));
    setQuickAccess([]);
    setQuickAccessLoaded(false);
    setQuickAccessMax(undefined);
    setQuickAccessExpanded(false);
    setPhone('');
    setParents([]);
    setRecentBatch(undefined);
    setClipboard(undefined);
    setVaultRoot(undefined);
    setTaskId(undefined);
    setShareSection('record');
    closeSearchDropdown();
    setSuggestItems([]);
    setSuggestTotal(undefined);
    setSearchTotal(undefined);
    setSearchType('all');
    void client.lock();
    setSource(undefined);
    setSent(false);
    setProfile(undefined);
    setSignedIn(false);
    setVaultUpdated(undefined);
    setItems([]);
    setLocation(root());
  }

  async function run(task: () => Promise<void>) {
    if(busy()) return;
    setBusy(true);
    setProviderCode(undefined);
    setMessage(undefined);
    try {
      await task();
    } catch(error) {
      if(!active) return;
      const reason = error instanceof Error ? error.message : '';
      if(error instanceof Error && 'providerCode' in error && typeof error.providerCode === 'number') {
        setProviderCode(error.providerCode);
      }
      if(reason === 'Expired') reset();
      if(reason === 'Locked') void lock();
      setMessage(errors.includes(reason) ? 'Drive.' + reason as LangPackKey : 'Drive.Failed');
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  }

  async function load(next: Location, link?: {url: string, code: string}) {
    const previous = location();
    const earlier = visible();
    if(next.view === 'search') {
      if(previous.view !== 'search') searchReturnLocation = previous;
      if(previous.view !== 'search' || previous.query !== next.query) {
        setSearchType('all');
        setSearchTotal(undefined);
        setItems([]);
        setLocation(next);
      }
    }
    const {items: rows, cursor, ref, vaultUpdated, total, hidden = 0, skipped = 0} = await client.call({
      fileTypes: next.filters?.flatMap((id) => id === -1 ? [0, 6, 7, 8, 10] : [id]),
      ...link, ref: next.ref, orderBy: next.orderBy, sortType: next.sortType, category: next.category,
      cursor: next.cursors?.[next.page - 1], completed: next.completed,
      op: next.view, page: next.page, parentId: lastItem(next.path)?.id || '', name: next.query
    });
    clearSelection();
    if(next.view !== 'recent') setRecentBatch(undefined);
    else if(recentBatch()) {
      const updatedBatch = rows.find((entry) => entry.id === recentBatch().id && entry.recentFiles?.length);
      setRecentBatch(updatedBatch);
    }
    if(list) list.scrollTop = 0;
    setQuery(next.query || '');
    setCursor(cursor);
    setLoadedPage(next.page || 0);
    setLoadingMore(false);
    setSkipped(skipped);
    setHasNext(rows.length + skipped + hidden === 50);
    const depth = next.path.length;
    if(!depth) setParents([]);
    else if(depth === previous.path.length + 1) setParents((columns) => [...columns, earlier]);
    else setParents((columns) => columns.slice(0, depth));
    solidBatch(() => {
      if(vaultUpdated) setVaultUpdated(vaultUpdated);
      rangeStart = undefined;
      setLocation(ref ? {...next, ref} : next);
      setItems(rows);
      if(next.view === 'search') {
        setSearchTotal(typeof total === 'number' ? total : rows.length);
      } else {
        setSearchTotal(undefined);
      }
      if(next.view === 'tasks') {
        setTaskTotal(typeof total === 'number' ? total : rows.length);
        setOtherCount(undefined);
      } else {
        setTaskTotal(undefined);
      }
    });
    if(next.view === 'tasks') {
      try {
        const other = await client.call({op: 'tasks', completed: !next.completed});
        setOtherCount(typeof other.total === 'number' ? other.total : other.items.length);
      } catch(error) {
        if(error instanceof Error && error.message === 'Expired') throw error;
      }
    }
    if(layout() === 'columns' && list) list.scrollIntoView?.({inline: 'nearest', block: 'nearest'});
  }

  const canLoadMore = () => !inRecentBatch() && !localTransfer() && !busy() && !loadingMore() &&
    (view() === 'tasks' || isRecent() ? !!cursor() : hasNext());

  async function loadMore() {
    if(!canLoadMore()) return;
    const current = location();
    const nextPage = loadedPage() + 1;
    const reqCursor = view() === 'tasks' || isRecent() ? cursor() : undefined;
    setLoadingMore(true);
    try {
      const {items: rows, cursor: nextCursor, hidden = 0, skipped: moreSkipped = 0} = await client.call({
        fileTypes: current.filters?.flatMap((id) => id === -1 ? [0, 6, 7, 8, 10] : [id]),
        ref: current.ref, orderBy: current.orderBy, sortType: current.sortType, category: current.category,
        cursor: reqCursor, completed: current.completed,
        op: current.view, page: nextPage, parentId: lastItem(current.path)?.id || '', name: current.query
      });
      if(!active || location() !== current) return;
      setLoadedPage(nextPage);
      setCursor(nextCursor);
      setSkipped((prev) => prev + moreSkipped);
      setHasNext(rows.length + moreSkipped + hidden === 50);
      setItems((prev) => {
        const seen = new Set(prev.map((entry) => entry.id).filter(Boolean));
        const unique = rows.filter((entry) => !entry.id || !seen.has(entry.id));
        return unique.length ? [...prev, ...unique] : prev;
      });
    } catch(error) {
      if(!active) return;
      const reason = error instanceof Error ? error.message : '';
      if(reason === 'Expired') reset();
      if(reason === 'Locked') void lock();
    } finally {
      setLoadingMore(false);
    }
  }

  const onListScroll = (event: Event) => {
    if(hoverMenu()?.item) closeHoverMenu();
    const el = event.currentTarget as HTMLElement;
    if(mobile() && atRoot()) {
      if(!mobileListScrolled() && el.scrollTop > 36) setMobileListScrolled(true);
      else if(mobileListScrolled() && el.scrollTop <= 8) setMobileListScrolled(false);
    }
    if(el.scrollHeight - el.scrollTop - el.clientHeight < 280) {
      void loadMore();
    }
  };

  function bindPullToRefresh(el: HTMLDivElement) {
    list = el;
    if(!mobile()) return;
    let startY = 0;
    let startX = 0;
    let tracking = false;
    let pulling = false;
    const onStart = (event: TouchEvent) => {
      if(!mobile() || pullRefreshing() || busy() || event.touches.length !== 1) return;
      if(el.scrollTop > 1) return;
      startY = event.touches[0].clientY;
      startX = event.touches[0].clientX;
      tracking = true;
      pulling = false;
    };
    const onMove = (event: TouchEvent) => {
      if(!tracking || event.touches.length !== 1) return;
      const dy = event.touches[0].clientY - startY;
      const dx = Math.abs(event.touches[0].clientX - startX);
      if(!pulling) {
        if(el.scrollTop > 1 || dy <= 6 || dx > dy) {
          tracking = false;
          if(pullDistance()) setPullDistance(0);
          return;
        }
        pulling = true;
      }
      if(dy <= 0) {
        setPullDistance(0);
        return;
      }
      if(event.cancelable) event.preventDefault();
      setPullDistance(Math.min(92, Math.round(dy * 0.48)));
    };
    const onEnd = () => {
      if(!tracking && !pulling) return;
      const trigger = pullDistance() >= 54;
      tracking = false;
      pulling = false;
      if(trigger && !pullRefreshing()) {
        setPullRefreshing(true);
        setPullDistance(54);
        void run(refresh).finally(() => {
          setPullRefreshing(false);
          setPullDistance(0);
        });
      } else {
        setPullDistance(0);
      }
    };
    el.addEventListener('touchstart', onStart, {passive: true});
    el.addEventListener('touchmove', onMove, {passive: false});
    el.addEventListener('touchend', onEnd, {passive: true});
    el.addEventListener('touchcancel', onEnd, {passive: true});
    onCleanup(() => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    });
  }

  function MobilePullIndicator() {
    const visiblePull = () => pullRefreshing() || pullDistance() > 4;
    const progress = () => Math.min(1, pullDistance() / 54);
    const dashOffset = () => pullRefreshing() ? 15 : Math.round(52 - progress() * 38);
    const rotate = () => Math.round(progress() * 240);
    return (
      <Show when={visiblePull()}>
        <div
          class={driveStyles.mobilePullIndicator}
          classList={{
            [driveStyles.mobilePullSpinning]: pullRefreshing(),
            [driveStyles.mobilePullDragging]: !pullRefreshing() && pullDistance() > 0
          }}
          style={{
            transform: `translate(-50%, ${pullRefreshing() ? 14 : Math.max(-36, pullDistance() - 40)}px) scale(${pullRefreshing() ? 1 : (0.68 + 0.32 * progress()).toFixed(2)})`,
            opacity: pullRefreshing() ? 1 : Math.min(1, progress() * 1.25)
          }}
          aria-hidden="true"
        >
          <svg
            viewBox="0 0 24 24"
            class={driveStyles.mobilePullSvg}
            style={pullRefreshing() ? undefined : {transform: `rotate(${rotate()}deg)`}}
          >
            <circle
              cx="12"
              cy="12"
              r="8.5"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-dasharray="53.4"
              stroke-dashoffset={dashOffset()}
            />
          </svg>
        </div>
      </Show>
    );
  }

  const syncCollected = (rows: DriveItem[], ids: Set<string>) =>
    rows.some((entry) => entry.folder && !!entry.collected !== ids.has(entry.id)) ?
      rows.map((entry) => entry.folder && !!entry.collected !== ids.has(entry.id) ? {...entry, collected: ids.has(entry.id)} : entry) :
      rows;

  async function loadQuickAccess() {
    if(vaultRoot()) return;
    try {
      const result = await client.call({op: 'quickAccess'});
      if(!active) return;
      if(Array.isArray(result.items)) {
        const rows = result.items
        .filter((entry) => entry.id && entry.folder !== false)
        .map((entry) => ({...entry, folder: true, collected: true}));
        const ids = new Set(rows.map((entry) => entry.id));
        solidBatch(() => {
          setQuickAccess(rows);
          setQuickAccessLoaded(true);
          setQuickAccessMax(result.maxCount);
          setItems((prev) => syncCollected(prev, ids));
          setParents((cols) => cols.map((col) => syncCollected(col, ids)));
        });
      }
    } catch(error) {
      if(error instanceof Error && error.message === 'Expired') throw error;
    }
  }

  async function refresh() {
    if(view() !== 'settings') await load(location());
    if(vaultRoot()) return;
    try {
      const prof = await client.call({op: 'profile'});
      setProfile(prof);
      if(prof.vaultUpdated) setVaultUpdated(prof.vaultUpdated);
    } catch(error) {
      if(error instanceof Error && error.message === 'Expired') throw error;
      setProfile(undefined);
    }
    await loadQuickAccess();
  }

  function updateDriveSettings(patch: Partial<DriveSettings>) {
    const next = client.saveSettings(patch);
    if(client.persistent && signedIn()) {
      void client.call({op: 'setTransferConfig', config: next}).catch(() => {});
    }
  }

  function chooseDownloadDir() {
    if(client.persistent) void run(async() => {await desktopDirectory(user, true);});
  }

  function openSettings() {
    clearSelection();
    setMobileSettingsPage(undefined);
    if(vaultRoot()) leaveVault();
    setLocation(root('settings'));
  }

  function detectClipboardText(raw: string) {
    if(!signedIn() || busy() || layer() || unlocking() || editing() || vaultRoot() || view() === 'settings') return false;
    const text = raw?.trim();
    if(!text || text === lastDetectedClipboard) return false;
    const currentSettings = driveSettings();
    if(currentSettings.autoDetectShare && /https:\/\/(?:www\.)?guangyapan\.com\/s\/[\w-]+/i.test(text)) {
      lastDetectedClipboard = text;
      start('import');
      setValue(text);
      const extracted = /(?:提取码|密码)\s*[:：]?\s*([a-z0-9]{4})(?![a-z0-9])/i.exec(text)?.[1];
      if(extracted) setCode(extracted);
      return true;
    }
    if(currentSettings.autoDetectMagnet) {
      const magnet = /(magnet:\?xt=urn:btih:[a-z0-9]{16,}[^\s"'<>]*)/i.exec(text)?.[1];
      if(magnet) {
        lastDetectedClipboard = text;
        start('offline');
        setValue(magnet);
        return true;
      }
    }
    return false;
  }

  createEffect(() => {
    const {autoDetectMagnet, autoDetectShare} = driveSettings();
    if(!signedIn() || (!autoDetectMagnet && !autoDetectShare)) return;
    const win = getWin();
    const onFocus = () => {
      const clipboard = win.navigator?.clipboard || navigator.clipboard;
      if(!clipboard?.readText) return;
      void clipboard.readText().then((text) => {
        if(active) detectClipboardText(text);
      }).catch(() => {});
    };
    win.addEventListener('focus', onFocus);
    onCleanup(() => win.removeEventListener('focus', onFocus));
  });

  createEffect(() => {
    const want = client.persistent && signedIn() && driveSettings().preventSleepDuringTransfer && activeCount() > 0;
    if(want === powerSaveActive) return;
    powerSaveActive = want;
    void client.call({op: 'setPowerSave', active: want}).catch(() => {});
  });

  function initialize() {
    if(desktopDownloads) {
      desktopDownloads.paths().then((paths) => {
        if(active && paths?.destination) setDefaultDownloadDir(paths.destination);
      }).catch(() => {});
    }
    return run(async() => {
      if(client.persistent) await client.call({op: 'setTransferConfig', config: client.loadSettings()});
      const status = await client.call({op: 'status'});
      setReady(true);
      setSignedIn(status.signedIn);
      if(status.signedIn) await refresh();
    });
  }
  onMount(initialize);

  const logout = () => run(async() => {
    await client.call({op: 'logout'});
    if(client.persistent) void import('@lib/files/transferRunner').then(({restoreTransfers}) => restoreTransfers());
    reset();
    setReady(true);
  });

  function authenticate() {
    return run(async() => {
      if(!sent()) {
        const number = phone().trim();
        await client.call({op: 'send', phone: /^1\d{10}$/.test(number) ? '+86 ' + number : number});
        setSent(true);
      } else {
        await client.call({op: 'login', code: code()});
        setCode('');
        setSent(false);
        setSignedIn(true);
        if(client.persistent) {
          void import('@lib/files/transferRunner').then(({restoreTransfers}) => restoreTransfers());
          void import('@lib/files/telegramExportRunner').then(({restoreExports}) => restoreExports(true));
        }
        await refresh();
      }
    });
  }

  const navigate = (next: Location) => run(async() => {
    setMobileListScrolled(false);
    setPullDistance(0);
    if(vaultRoot() && next.view !== 'vault') leaveVault();
    await load(next);
  });
  function switchView(view: DriveView, completed = false) {
    setSkipped(0);
    setHasNext(false);
    setLoadingMore(false);
    setLoadedPage(0);
    const next = {...root(view), completed};
    setParents([]);
    if(vaultRoot()) leaveVault();
    if(view === 'tasks') {
      setTransfer('cloud');
      setMobileTab('tasks');
    } else if(view === 'files' || view === 'recent' || view === 'search') {
      setMobileTab('files');
    }
    if(view === 'shares') setShareSection('record');
    clearSelection();
    setItems([]);
    setCursor(undefined);
    setLocation(next);
    setLink(undefined);
    return navigate(next);
  }
  const open = (item: DriveItem) => navigate({
    ...(view() === 'search' || view() === 'recent' ? root() : location()), filters: undefined, page: 0, path: [...location().path, item]
  });

  function start(op: Action, advanced = false) {
    closeHoverMenu();
    setAdvancedLinks(advanced);
    setPreview(false);
    setExtra(undefined);
    setAnchor(undefined);
    setInfo(undefined);
    const edit = op === 'updateShare';
    setCode(edit && selected().code !== '-' ? selected().code || '' : '');
    setOptions(edit ? selected().options || {} : {});
    if(op === 'mkdir') {
      setBatch(undefined);
      list.scrollTop = 0;
    }
    if(op === 'batchRename') {
      setRenameMode(0);
      setRenameFirst('');
      setRenameSecond('');
    }
    setValue(op === 'mkdir' ? I18n.format('Drive.New', true) : op === 'rename' || op === 'share' || edit ? selected().name : '');
    setMessage(undefined);
    setAction(op);
  }

  async function loadPicker(path: DriveItem[], page = 0) {
    const pending = source();
    const op = pending.op === 'destination' ? 'files' : home().view;
    const result = await client.call({op, parentId: lastItem(path)?.id || '', page});
    setPickPage(page);
    const listing = folderPage(result, pending.op === 'destination' ? [] : pending.items);
    setPickNext(listing.next);
    setPickPath(path);
    setPicker(listing.folders);
  }

  function pick(op: 'move' | 'copy') {
    closeHoverMenu();
    return openPicker({op, items: chosen()}, []);
  }

  function openPicker(pending: PickerSource, path: DriveItem[]) {
    setSource(pending);
    setNewFolder(undefined);
    setExtra(undefined);
    setAnchor(undefined);
    setPicker(undefined);
    setPickPath([]);
    setPickNext(false);
    setPickPage(0);
    return run(async() => {
      try {
        await loadPicker(path);
      } catch(error) {
        if(!path.length || !source()) throw error;
        await loadPicker([]);
        setMessage('Drive.ChooseAgain');
      }
    });
  }

  function createPickerFolder() {
    const name = newFolder()?.trim();
    if(!name || /[\\/]/.test(name)) return setMessage('Drive.Invalid');
    void run(async() => {
      const path = pickPath();
      const {folderId} = await client.call({op: 'mkdir', name, parentId: lastItem(path)?.id || ''});
      setNewFolder(undefined);
      await loadPicker(folderId ? [...path, {id: folderId, name}] : path);
    });
  }

  function finishPick() {
    return run(async() => {
      const pending = source();
      if(pending.op === 'destination') {
        await pending.save(pickPath());
        setSource(undefined);
        return;
      }
      const {op, items} = pending;
      const result = await client.call({op, ids: items.map((item) => item.id), parentId: lastItem(pickPath())?.id || vaultRoot() || ''});
      setTaskId(result.taskId);
      setSource(undefined);
      clearSelection();
      setMessage('Drive.Submitted');
      await load(location());
    });
  }

  function submit() {
    return run(async() => {
      const op = action();
      const text = value().trim();
      if(requiresPassword(op)) {
        const secret = password?.value;
        if(password) password.value = '';
        try {
          const result = client.isUnlocked() ? {root: client.enter()} : await client.call({op: 'unlock', password: secret});
          if(!active || action() !== op) return void client.lock();
          setClipboard(undefined);
          if('vaultUpdated' in result && result.vaultUpdated) setVaultUpdated(result.vaultUpdated);
          setVaultRoot(result.root);
          if(op === 'moveIn') {
            await client.call({op, ids: ids(), confirm: true});
            forget(chosen());
            setMessage('Drive.Submitted');
          }
          await load(home());
        } catch(error) {
          const unlocked = !!vaultRoot();
          if(unlocked) await lock();
          if(!unlocked && error instanceof Error && error.message === 'Rejected') throw new Error('VaultError');
          throw error;
        }
        return;
      }
      if(op === 'offline') {
        const links = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        while(links.length) {
          const result = await client.call({op, url: links[0], parentId: parentId()});
          setTaskId(result.taskId);
          links.shift();
          setValue(links.join('\n'));
        }
        clearSelection();
        if(vaultRoot()) leaveVault();
        setTransfer('cloud');
        await load(root('tasks'));
        return;
      }
      if(op === 'batchShare') {
        const targets = chosen();
        const lines: string[] = [];
        for(const item of targets) {
          const result = await client.call({
            op: 'share', ids: [item.id], name: item.name, code: code(), options: options()
          });
          if(result.url) {
            lines.push(`${item.name}: ${[result.url, result.code].filter(Boolean).join(' ')}`);
          }
        }
        clearSelection();
        if(lines.length) {
          setLink(lines.join('\n'));
          return;
        }
        setMessage('Drive.Submitted');
        return;
      }
      if(op === 'batchRename') {
        const plan = batchRenamePlan().filter(({item, next}) => next && next !== item.name);
        if(!plan.length) return;
        for(const {item, next} of plan) {
          await client.call({op: 'rename', id: item.id, name: next});
        }
        clearSelection();
        setMessage('Drive.Submitted');
        await load(location());
        if(!vaultRoot() && plan.some(({item}) => item.folder)) await loadQuickAccess();
        return;
      }
      if(op === 'deleteRecent') {
        const list = batch()?.length ? batch() : selected() ? [selected()] : [];
        const targets = Array.from(new Set(list.map((entry) => entry.collectionId || entry.id).filter(Boolean)));
        if(!targets.length) return;
        await client.call({op: 'deleteRecent', ids: targets});
        clearSelection();
        setMessage('Drive.RecentCleared');
        await load(location());
        return;
      }
      if(op === 'clearInvalidShares') {
        await client.call({op: 'clearInvalidShares'});
        clearSelection();
        setMessage('Drive.InvalidSharesCleared');
        await load(location());
        return;
      }
      const wireOp: DriveAction = op === 'purge' ? 'delete' : op;
      const result = await client.call({
        op: wireOp, id: selected()?.id, ids: selected() ? ids() : undefined, name: text, url: text, code: code(),
        options: options(), confirm: op === 'clearTrash' || op === 'moveOut', ref: location().ref,
        parentId: op === 'restoreShare' ? lastItem(destination.path)?.id || '' : parentId()
      });
      setTaskId(result.taskId);
      const touchedFolders = (op === 'delete' || op === 'rename') &&
        chosen().some((entry) => entry.folder);
      if(op === 'delete') forget(chosen());
      clearSelection();
      if(op === 'share' || op === 'updateShare' && result.url) {
        setLink([result.url, result.code].filter(Boolean).join(' '));
        return;
      }
      setMessage('Drive.Submitted');
      await load(op === 'restoreShare' ? destination :
        op === 'clearTrash' ? root('trash') : location());
      if(touchedFolders && !vaultRoot()) await loadQuickAccess();
    });
  }

  const [exportNotice, setExportNotice] = createSignal('');
  function exportToTelegram(entries: DriveItem[]) {
    const files = expandEntries(entries);
    if(layer()) dismiss();
    void run(async() => {
      const current = () => active && user === rootScope.myId;
      setMessage('Loading');
      const {default: start, exportLabels} = await import('@components/driveToTelegram');
      if(!current()) return;
      try {
        const summary = await start(getDoc(), files, current);
        if(!current()) return;
        setExportNotice(summary);
        setMessage(summary ? 'Drive.ExportTelegram' : undefined);
      } catch(error) {
        if(!current()) return;
        const reason = (error as Error)?.message;
        if(!exportLabels[reason] || reason === 'Expired') throw error;
        setExportNotice(exportLabels[reason]);
        setMessage('Drive.ExportTelegram');
      }
    });
  }

  async function downloadFiles(files: DriveItem[], ref = location().ref) {
    const targets = expandEntries(files);
    if(!targets.length) return false;
    let submitted = false;
    await run(async() => {
      const seen = new Set<string>();
      const folderView = view() === 'vault' ? 'vault' : 'files';
      const dir = desktopDownloads?.folder ? await desktopDirectory(user) : undefined;
      if(!active || desktopDownloads?.folder && !dir) return;
      for(const item of targets) {
        if(seen.has(item.id)) continue;
        seen.add(item.id);
        if(item.folder) {
          for(let page = 0; ; ++page) {
            const {items, skipped = 0, hidden = 0} = await client.call({
              op: folderView, parentId: item.id, page
            });
            targets.push(...items);
            if(items.length + skipped + hidden < 50) break;
          }
          continue;
        }
        const {url} = await client.call({op: 'download', name: item.name, ref, id: item.id, ...(dir && {dir})});
        if(url) {
          const linkEl = getDoc().createElement('a');
          linkEl.href = url;
          linkEl.target = '_blank';
          linkEl.rel = 'noopener noreferrer';
          linkEl.download = item.name;
          linkEl.click();
        }
        submitted = true;
        if(client.persistent && !ref && folderView === 'files') void refreshDownloads();
      }
      if(anchor()) clearSelection();
      setMessage('Drive.Submitted');
    });
    return submitted;
  }

  async function download(item = selected()) {
    await downloadFiles(item ? [item] : []);
  }

  const canToggleDirectLink = (item?: DriveItem) => !!item && !vaultRoot() && !!item.folder && !item.parentId && atRoot();
  const canGetDirectLink = (item?: DriveItem) => !!item && !vaultRoot() && !item.folder && !!item.directLink;

  function toggleDirectLink(item: DriveItem) {
    const enable = !item.directLink;
    return run(async() => {
      await client.call({op: enable ? 'setDirectLink' : 'unsetDirectLink', id: item.id});
      clearSelection();
      setMessage(enable ? 'Drive.DirectLinkEnabled' : 'Drive.DirectLinkDisabled');
      await load(location());
    });
  }

  function copyDirectLink(item: DriveItem, shortLink: boolean) {
    return run(async() => {
      const {url} = await client.call({op: 'getDirectLink', id: item.id, shortLink});
      clearSelection();
      try {
        await copyTextToClipboard(url, undefined, {rethrow: true, appWindow: getWin()});
        setMessage('Drive.Copied');
      } catch{
        setLink(url);
      }
    });
  }

  function toggleQuickAccess(item: DriveItem) {
    if(!canQuickAccess(item)) return;
    const pinned = isPinned(item);
    if(!pinned) {
      const max = quickAccessMax();
      if(max && quickAccess().length >= max) {
        closeHoverMenu();
        clearSelection();
        setMessage('Drive.QuickLimit');
        return;
      }
    }
    return run(async() => {
      closeHoverMenu();
      await client.call({op: pinned ? 'uncollectFolder' : 'collectFolder', id: item.id});
      const nextCollected = !pinned;
      solidBatch(() => {
        if(pinned) {
          setQuickAccess((prev) => prev.filter((entry) => entry.id !== item.id));
        } else {
          const entry: DriveItem = {...item, folder: true, collected: true};
          setQuickAccess((prev) => [entry, ...prev.filter((other) => other.id !== item.id)]);
        }
        setItems((prev) => prev.map((entry) => entry.id === item.id ? {...entry, collected: nextCollected} : entry));
        setParents((cols) => cols.map((col) => col.map((entry) => entry.id === item.id ? {...entry, collected: nextCollected} : entry)));
      });
      clearSelection();
      setMessage(pinned ? 'Drive.QuickRemoved' : 'Drive.QuickAdded');
      await loadQuickAccess();
    });
  }

  function openQuickAccessFolder(item: DriveItem) {
    if(!item.id) return;
    if(!item.parentId) {
      void navigate({...root('files'), path: [{...item, folder: true}]});
      return;
    }
    void run(async() => {
      let path: DriveItem[] = [{...item, folder: true}];
      try {
        const detail = await client.call({op: 'detail', id: item.id});
        if(detail.path?.length) {
          const ancestors = detail.path.filter((part) => part.id !== item.id);
          path = [...ancestors, {...item, folder: true}];
        }
      } catch(error) {
        if(error instanceof Error && error.message === 'Expired') throw error;
      }
      clearSelection();
      setRecentBatch(undefined);
      await load({...root('files'), path});
    });
  }

  function openFileLocation(item: DriveItem) {
    return run(async() => {
      const detail = await client.call({op: 'detail', id: item.id});
      clearSelection();
      setRecentBatch(undefined);
      await load({...root('files'), path: detail.path || []});
    });
  }

  function inspect(op: 'resolve' | 'summary' | 'taskStatus' | 'cloudTask' | 'detail' | 'shareSize' | 'torrent', file?: File) {
    return run(async() => {
      if(file && file.size > 5 * 1024 * 1024) throw new Error('Invalid');
      const result = await client.call({
        op, url: value().trim(), id: selected()?.id || taskId(), ref: location().ref,
        ids: selected() ? ids() : undefined
      }, file && new Uint8Array(await file.arrayBuffer()));
      if(op === 'torrent') setValue(result.url);
      setExtra(undefined);
      setAnchor(undefined);
      setInfo(result);
    });
  }

  const uploadControls = new Map<string, {paused: boolean, cancelled: boolean}>();
  function controlLocal(control: 'pause' | 'resume' | 'cancel', row?: DriveItem) {
    if(row?.control) return row.control(control);
    if(!row) {
      const linked = transfer() === 'download' ? client.linkedDownloads() : linkedUploads();
      for(const item of linked) {
        if(control === 'pause' ? item.status === 1 : item.status === 0 || item.status === 3) item.control(control);
      }
    }
    if(transfer() === 'download') {
      if(!row && !localDownloads().length) return;
      void run(async() => {
        const result = await client.call({op: 'controlDownloads', control, ids: row ? [row.id] : undefined});
        setDownloads(result.items);
      });
      return;
    }
    setUploads(list => list.map(item => {
      const entry = uploadControls.get(item.id);
      if(!entry || row && row.id !== item.id) return item;
      entry.paused = control === 'pause';
      entry.cancelled = control === 'cancel';
      return {...item, status: entry.cancelled ? 4 : entry.paused ? 0 : 1, speed: 0};
    }));
  }

  let uploadTail = Promise.resolve();
  function upload(input: HTMLInputElement) {
    const files = Array.from(input.files);
    input.value = '';
    if(!files.length) return;
    if(view() === 'tasks') {
      setTransfer('upload');
      setDone(false);
    }
    return run(async() => {
      const folders = new Map<string, string>();
      for(const file of files) {
        let parent = parentId();
        let path = '';
        for(const name of file.webkitRelativePath.split('/').slice(0, -1)) {
          path += '/' + name;
          if(!folders.has(path)) {
            const {folderId} = await client.call({op: 'mkdir', parentId: parent, name});
            let id = folderId;
            for(let page = 0; !id; ++page) {
              const listing = await client.call({op: home().view, parentId: parent, page});
              id = listing.items.find((entry) => entry.folder && entry.name === name)?.id;
              if(!id && listing.items.length + (listing.hidden || 0) + (listing.skipped || 0) < 50) throw new Error('InvalidList');
            }
            folders.set(path, id);
          }
          parent = folders.get(path);
        }
        const record: DriveItem = {id: crypto.randomUUID(), name: file.name, size: file.size, status: 1, progress: 0, updated: Math.floor(Date.now() / 1000)};
        if(vaultRoot()) {
          await client.upload(file, parent, (checking, percent) => {
            setMessage(checking ? 'Drive.Checking' : 'Drive.Upload');
            setProgress(percent);
          });
          continue;
        }
        const control = {paused: false, cancelled: false};
        uploadControls.set(record.id, control);
        setUploads(prev => [{...record, canControl: true}, ...prev]);
        const publish = (patch: Partial<DriveItem>) => {
          if(active) setUploads(prev => prev.map(item => item.id === record.id ? {...item, ...patch} : item));
        };
        // The ordinary drive client keeps one OSS cursor. Serialize files,
        // but let the user navigate and operate the queue while it runs.
        uploadTail = uploadTail.then(async() => {
          let last = 0, at = 0, next = 0;
          const gate = async(length: number) => {
            while(active && !control.cancelled && (control.paused || Date.now() < next)) {
              await new Promise(resolve => setTimeout(resolve, 150));
            }
            if(control.cancelled || !active || !signedIn() || vaultRoot()) throw new Error('Interrupted');
            const settings = driveSettings();
            if(length && settings.uploadSpeedLimitEnabled && settings.uploadSpeedLimitKBps) {
              next = Date.now() + length * 1000 / (settings.uploadSpeedLimitKBps * 1024);
            }
          };
          try {
            await gate(0);
            await client.upload(file, parent, (checking, progress, position) => {
              const now = Date.now();
              if(checking && now - at < 300) return;
              const speed = !checking && at && position > last ? Math.round((position - last) * 1000 / Math.max(1, now - at)) : 0;
              last = position;
              at = now;
              publish({checking, progress, position, speed});
            }, gate);
            publish({status: 2, progress: 100, position: file.size, checking: false, speed: 0, canControl: false});
          } catch{
            publish({status: control.cancelled ? 4 : 3, canControl: false, speed: 0});
          } finally {
            uploadControls.delete(record.id);
          }
        });
      }
      if(!vaultRoot()) {
        setTransfer('upload');
        setDone(false);
        if(view() !== 'tasks') {
          setLocation(root('tasks'));
          setItems([]);
          clearSelection();
        }
        return;
      }
      setMessage('Drive.Submitted');
      await refresh();
    });
  }

  function clearRecords() {
    return run(async() => {
      const completed = localTransfer() ? done() : !!location().completed;
      if(transfer() === 'upload') {
        if(!completed) {
          for(const row of linkedUploads()) row.control('cancel');
          for(const entry of uploadControls.values()) entry.cancelled = true;
        }
        setUploads((rows) => rows.filter((row) => completed ? row.status !== 2 : row.status === 2));
      } else if(transfer() === 'download') {
        for(const row of client.linkedDownloads()) {
          if(finished(row) === completed) row.control('cancel');
        }
        setDownloads((await client.call({op: 'clearDownloads', completed})).items);
      } else {
        const taskIds = items().map((item) => item.id).filter(Boolean);
        if(taskIds.length) await client.call({op: 'deleteTask', ids: taskIds, deleteFile: false});
        await load(location());
      }
      clearSelection();
    });
  }

  function retryAllCloudTasks() {
    const failed = items().filter((item) => item.id && [3, 4, 5].includes(item.status)).map((item) => item.id);
    const taskIds = failed.length ? failed : items().map((item) => item.id).filter(Boolean);
    if(!taskIds.length) return;
    return run(async() => {
      await client.call({op: 'retryTask', ids: taskIds});
      setMessage('Drive.Submitted');
      await load(location());
    });
  }

  async function refreshDownloads() {
    try {
      const result = await client.call({op: 'downloads'});
      if(active && signedIn() && result.items) setDownloads(result.items);
    } catch{}
  }

  createEffect(() => {
    if(!client.persistent || !signedIn()) return;
    void refreshDownloads();
    // Older upload records have no source flag. Match by transfer ID only.
    void loadDownloads(user)?.then(() => {
      if(!active || !signedIn()) return;
      const ids = new Set(telegramDownloads(user).map(task => task.data.guangyaId).filter(Boolean));
      if(uploads().some(row => !row.fromTelegram && ids.has(row.id))) {
        setUploads(rows => rows.map(row => ids.has(row.id) ? {...row, fromTelegram: true} : row));
      }
    });
  });

  createEffect(() => {
    if(!signedIn() || !localDownloads().some(entry => entry.status === 1 || entry.status === 0)) return;
    let pending = false;
    const poll = window.setInterval(async() => {
      if(pending) return;
      pending = true;
      await refreshDownloads();
      pending = false;
    }, 1000);
    onCleanup(() => window.clearInterval(poll));
  });

  createEffect(() => {
    const current = message();
    if(current !== 'Drive.ExportTelegram' && current !== 'Drive.Submitted' && current !== 'Drive.Copied' &&
      current !== 'Drive.DirectLinkEnabled' && current !== 'Drive.DirectLinkDisabled' &&
      current !== 'Drive.QuickAdded' && current !== 'Drive.QuickRemoved' && current !== 'Drive.QuickLimit' &&
      current !== 'Drive.RecentCleared' && current !== 'Drive.InvalidSharesCleared' &&
      current !== 'Drive.ExportSuccess' && current !== 'Drive.LimitSaved' &&
      current !== 'Drive.LimitUnchanged') return;
    const id = window.setTimeout(() => {
      if(message() === current) setMessage(undefined);
    }, 2600);
    onCleanup(() => window.clearTimeout(id));
  });

  function stepPreview(delta: number) {
    const siblings = previewableSiblings();
    const index = siblings.indexOf(selected());
    if(index === -1) return;
    const next = siblings[index + delta];
    if(!next) return;
    setInfo(undefined);
    setMessage(undefined);
    setSelected(next);
  }

  const infoKeys: LangPackKey[] = [
    'Drive.ExportTelegram', 'Drive.Submitted', 'Drive.Copied', 'Drive.DirectLinkEnabled', 'Drive.DirectLinkDisabled',
    'Drive.QuickAdded', 'Drive.QuickRemoved',
    'Drive.RecentCleared', 'Drive.InvalidSharesCleared', 'Drive.ExportSuccess',
    'Drive.LimitSaved', 'Drive.LimitUnchanged', 'Drive.Checking', 'Drive.Upload', 'Drive.Locked', 'Loading'
  ];
  const canCreate = () => view() === 'vault' || view() === 'files' && !location().category;
  const unlocking = () => action() === 'unlock';
  const layer = createMemo(() => !unlocking() && !editing() && !!(action() || selected() || extra() || source() || info() || link()));
  function dismiss() {
    if(busy()) return;
    const reloadFiles = reloadFilesOnDismiss;
    setSource(undefined);
    const keep = batch();
    clearSelection();
    if(keep) setBatch(keep);
    list?.focus({preventScroll: true});
    setMessage(undefined);
    if(reloadFiles) void navigate(root());
  }

  createEffect(() => {
    if(!layer() && !editing() && !unlocking()) return;
    const doc = getDoc();
    if(doc !== document) {
      const onKeyDown = (event: KeyboardEvent) => {
        if(event.key !== 'Escape' || event.defaultPrevented || busy()) return;
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      };
      doc.addEventListener('keydown', onKeyDown);
      onCleanup(() => doc.removeEventListener('keydown', onKeyDown));
      return;
    }
    const item = {type: 'popup' as const, onPop: () => {
      if(busy()) return false;
      dismiss();
    }};
    appNavigationController.pushItem(item);
    onCleanup(() => appNavigationController.removeItem(item));
  });

  function menuAt(event: MouseEvent, item?: DriveItem, type?: Extra) {
    closeHoverMenu();
    event.preventDefault();
    event.stopPropagation();
    if(busy() || source() || editing()) return;
    const box = drive.getBoundingClientRect();
    const button = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const rightClick = event.type === 'contextmenu';
    setContextMenu(rightClick);
    if(item && type !== 'batchMore' && type !== 'directLink' && !batch()?.includes(item)) setBatch([item]);
    setAnchor({
      above: (rightClick ? event.clientY : button.top - 6) - box.top,
      x: (rightClick ? event.clientX : button.left) - box.left,
      right: rightClick ? undefined : button.right - box.left,
      y: (rightClick ? event.clientY : button.bottom + 6) - box.top
    });
    setMessage(undefined);
    setExtra(type);
    setSelected(item);
  }

  function positionMenu(element: HTMLDivElement) {
    const reposition = () => {
      if(mobile()) {
        element.style.left = '';
        element.style.top = '';
        return;
      }
      const point = anchor();
      if(!point || !drive) return;
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      const maxX = Math.max(6, drive.clientWidth - width - 6);
      const alignRight = point.right != null && (point.x + width > drive.clientWidth - 6 || point.x > drive.clientWidth / 2);
      const preferredX = alignRight ? point.right - width : point.x;
      element.style.left = Math.max(6, Math.min(preferredX, maxX)) + 'px';
      const limit = Math.max(6, drive.clientHeight - height - 6);
      const above = point.above - height;
      element.style.top = Math.max(6, point.y <= limit ? point.y : above >= 6 ? above : limit) + 'px';
    };
    createEffect(() => {
      anchor();
      extra();
      reposition();
      queueMicrotask(reposition);
      const win = getWin();
      const raf = win.requestAnimationFrame?.(reposition);
      onCleanup(() => {if(raf != null) win.cancelAnimationFrame?.(raf);});
    });
    const observer = createWindowResizeObserver(reposition);
    observer.observe(element);
    observer.observe(drive);
    onCleanup(() => observer.disconnect());
  }
  const hasDanger = () => view() === 'trash' || view() === 'tasks' || view() === 'shares';
  function togglePick(item: DriveItem) {
    setBatch((list = []) => {
      if(!list.includes(item)) return [...list, item];
      return list.length === 1 ? undefined : list.filter((other) => other !== item);
    });
  }

  function Button(props: {label: LangPackKey, click: () => void, danger?: boolean, primary?: boolean, disabled?: boolean}) {
    return (
      <DownloadButton disabled={busy() || props.disabled} danger={props.danger} primary={props.primary} onClick={props.click}>
        {i18n(props.label)}
      </DownloadButton>
    );
  }

  function Menu(props: {shortcut?: string, label: LangPackKey, icon: DriveIcon, click: () => void, danger?: boolean, disabled?: boolean}) {
    return (
      <RippleElement
        component="button"
        type="button"
        class={driveStyles.menuEntry}
        classList={{[driveStyles.dangerMenu]: props.danger, 'hover-danger-effect': props.danger}}
        data-disabled={props.disabled || undefined}
        disabled={busy() || props.disabled}
        onClick={() => !busy() && !props.disabled && props.click()}
      >
        <span class={driveStyles.menuIcon}><DriveGlyph icon={props.icon} /></span>
        <span class={driveStyles.menuLabel}>{i18n(props.label)}</span>
        <Show when={props.shortcut}><small class={driveStyles.menuShortcut}>{props.shortcut}</small></Show>
      </RippleElement>
    );
  }

  function DriveGlyph(props: {icon: DriveIcon}) {
    return (
      <Show when={glyphs[props.icon]} fallback={<IconTsx icon={props.icon as Icon} />}>
        <svg class={driveStyles.glyph} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d={glyphs[props.icon]} />
        </svg>
      </Show>
    );
  }

  function Tool(props: {icon: DriveIcon, label: LangPackKey, click: (event: MouseEvent & {currentTarget: HTMLButtonElement}) => void, primary?: boolean, danger?: boolean, disabled?: boolean}) {
    return (
      <RippleElement component="button" type="button" class={driveStyles.tool}
        classList={{[driveStyles.primary]: props.primary, [driveStyles.dangerTool]: props.danger}}
        data-disabled={props.disabled || undefined}
        disabled={busy() || (layer() && !anchor()) || props.disabled} onClick={props.click}>
        <DriveGlyph icon={props.icon} />
        {i18n(props.label)}
      </RippleElement>
    );
  }

  function VaultPassword() {
    const [shown, setShown] = createSignal(false);
    return (
      <Show when={mobile()} fallback={
        <InputFieldTsx
          InputFieldClass={PasswordInputField}
          label={unlocking() ? 'Drive.AccessPassword' : 'Drive.Password'}
          maxLength={16}
          disabled={busy()}
          instanceRef={(field) => {
            password = field.input as HTMLInputElement;
            if(unlocking()) queueMicrotask(() => password?.isConnected && password.focus());
            password.addEventListener('keydown', (event) => {
              if(event.key === 'Enter' && !event.isComposing && password.value) submit();
            });
          }}
        />
      }>
        <div class={driveStyles.mobileVaultField}>
          <input
            ref={(el) => {
              password = el;
            }}
            type={shown() ? 'text' : 'password'}
            class={driveStyles.mobileVaultInput}
            placeholder={unlocking() ? uiText('请输入访问密码', 'Enter access password') : uiText('请输入密码', 'Enter password')}
            maxLength={16}
            required
            disabled={busy()}
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            onKeyDown={(event) => {
              if(event.key === 'Enter' && !event.isComposing && password.value) submit();
            }}
          />
          <button
            type="button"
            class={driveStyles.mobileVaultEye}
            aria-label={shown() ? uiText('隐藏密码', 'Hide password') : uiText('显示密码', 'Show password')}
            aria-pressed={shown()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setShown((prev) => !prev)}
          >
            <IconTsx icon={shown() ? 'eye' : 'eyecross'} />
          </button>
        </div>
      </Show>
    );
  }

  function VaultEntry() {
    return (
      <>
        <Show when={!mobile()}>
          <div class={driveStyles.crumbs}>
            <button type="button" disabled={busy()} onClick={dismiss}>{i18n('Drive.FileTitle')}</button>
            <IconTsx icon="next" />
            <span aria-current="page">{i18n('Drive.Vault')}</span>
          </div>
        </Show>
        <div class={driveStyles.vaultEntry}>
          <div>
            <IconTsx icon="lock" class={driveStyles.vaultLock} />
            <Show when={mobile()} fallback={<h2>{i18n('Drive.VaultWelcome')}</h2>}>
              <p class={driveStyles.mobileVaultSub}>{uiText('私密文件随意存，数据安全有保障', 'Keep private files encrypted and safe')}</p>
            </Show>
            <VaultPassword />
            <Button primary label={mobile() ? 'Drive.Confirm' : 'Drive.Unlock'} click={() => password.reportValidity() && submit()} />
          </div>
        </div>
      </>
    );
  }

  function Chip(props: {label: LangPackKey, checked: boolean, click: () => void}) {
    return (
      <button
        type="button"
        role="radio"
        class={driveStyles.chip}
        aria-checked={props.checked}
        disabled={busy()}
        onClick={props.click}
      >
        {i18n(props.label)}
      </button>
    );
  }

  function Link(props: {text: string}) {
    return (
      <div class={driveStyles.link}>
        <IconTsx icon="link" class={driveStyles.linkIcon} />
        <bdi dir="ltr" class={driveStyles.linkText}>{props.text}</bdi>
        <Button label="CopyLink" click={() => run(async() => {
          await copyTextToClipboard(props.text, undefined, {rethrow: true, appWindow: getWin()});
          setMessage('Drive.Copied');
        })} />
      </div>
    );
  }

  function Select(props: {label: LangPackKey, choices: Record<number, LangPackKey> | readonly LangPackKey[], value: number, change: (value: number) => void}) {
    return (
      <label class={driveStyles.control}>
        <span class={driveStyles.controlLabel}>{i18n(props.label)}</span>
        <select disabled={busy()} value={props.value} onChange={(event) => props.change(Number(event.currentTarget.value))}>
          <For each={Object.keys(props.choices)}>{(key) => (
            <option value={key} selected={+key === props.value}>{I18n.formatReactive(props.choices[+key])}</option>
          )}</For>
        </select>
      </label>
    );
  }

  function Toggle(props: {label: LangPackKey, checked: boolean, change: (checked: boolean) => void}) {
    return (
      <label class={driveStyles.control}>
        <span class={driveStyles.controlLabel}>{i18n(props.label)}</span>
        <input type="checkbox" class={driveStyles.check} disabled={busy()} checked={props.checked}
          onChange={(event) => props.change(event.currentTarget.checked)} />
      </label>
    );
  }

  function ShareSettings() {
    const change = (update: ShareOptions) => setOptions((prev) => ({...prev, ...update}));
    return (
      <div class={driveStyles.group}>
        <Select label="Drive.Validity" value={options().validateDuration ?? 604800}
          choices={{86400: 'Drive.Day', 604800: 'Drive.Week', 2592000: 'Drive.Month', 0: 'Drive.Forever'}}
          change={(validateDuration) => change({validateDuration})} />
        <Select label="Drive.Visibility" value={options().shareType ?? 0}
          choices={['Drive.Open', 'Drive.Random', 'Drive.Custom']} change={(shareType) => change({shareType})} />
        <Show when={options().shareType} fallback={<p class={driveStyles.hint}>{i18n('Drive.Public')}</p>}>
          <Show when={options().shareType === 2}>
            <InputFieldTsx plainText label="Drive.Custom" value={code()} onRawInput={setCode} disabled={busy()} />
          </Show>
          <Toggle label="Drive.AutoFill" checked={options().autoFillCode} change={(autoFillCode) => change({autoFillCode})} />
        </Show>
        <details class={driveStyles.advanced}>
          <summary>{i18n('Drive.Advanced')}</summary>
          <label class={driveStyles.control}>
            <span class={driveStyles.controlLabel}>{i18n('Drive.Traffic')}</span>
            <input type="number" min="0" disabled={busy()} value={options().trafficLimit ?? '0'}
              onInput={(event) => change({trafficLimit: event.currentTarget.value})} />
          </label>
          <label class={driveStyles.control}>
            <span class={driveStyles.controlLabel}>{i18n('Drive.Saves')}</span>
            <input type="number" min="0" disabled={busy()} value={options().maxRestoreCount ?? 0}
              onInput={(event) => change({maxRestoreCount: event.currentTarget.valueAsNumber})} />
          </label>
          <Toggle label="Drive.DownloadType" checked={options().downloadType === 0}
            change={(checked) => change({downloadType: checked ? 0 : 1})} />
        </details>
      </div>
    );
  }

  function BatchRenameSettings() {
    return (
      <div class={driveStyles.group}>
        <Select label="Drive.BatchRenameMode" value={renameMode()} choices={batchRenameModes}
          change={(mode) => {
            setRenameMode(mode);
            setRenameFirst('');
            setRenameSecond('');
          }} />
        <Show when={renameMode() === 0}>
          <InputFieldTsx plainText label="Drive.BatchRenamePrefix" value={renameFirst()} onRawInput={setRenameFirst} disabled={busy()} />
          <InputFieldTsx plainText label="Drive.BatchRenameSuffix" value={renameSecond()} onRawInput={setRenameSecond} disabled={busy()} />
        </Show>
        <Show when={renameMode() === 1}>
          <InputFieldTsx plainText label="Drive.BatchRenameFind" value={renameFirst()} onRawInput={setRenameFirst} disabled={busy()} />
          <InputFieldTsx plainText label="Drive.BatchRenameWith" value={renameSecond()} onRawInput={setRenameSecond} disabled={busy()} />
        </Show>
        <Show when={renameMode() === 2}>
          <InputFieldTsx plainText label="Drive.BatchRenameBase" value={renameFirst()} onRawInput={setRenameFirst} disabled={busy()} />
        </Show>
        <div class={driveStyles.renamePreview}>
          <div class={driveStyles.renamePreviewTitle}>{i18n('Drive.BatchRenamePreview')}</div>
          <For each={batchRenamePlan()}>{({item, next}) => (
            <div class={driveStyles.renamePreviewRow} classList={{[driveStyles.renameChanged]: next !== item.name}}>
              <span>{item.name}</span>
              <span>→</span>
              <span>{next || '–'}</span>
            </div>
          )}</For>
        </div>
      </div>
    );
  }

  type BatchAction = {
    key: string,
    icon: DriveIcon,
    menuIcon?: Icon,
    label: LangPackKey,
    danger?: boolean,
    disabled?: boolean,
    inMore?: boolean,
    click?: () => void,
    children?: {key: string, icon: Icon, label: LangPackKey, click: () => void}[]
  };

  function batchActionIcon(item: BatchAction): Icon {
    if(item.menuIcon) return item.menuIcon;
    if(item.icon === 'copy_to') return 'copy';
    if(item.icon === 'move_to') return 'forward';
    if(item.icon === 'batch_share') return 'forward';
    if(item.icon === 'direct_link') return 'link';
    if(item.icon === 'share_traffic') return 'download';
    if(item.icon === 'export_csv') return 'download';
    if(item.icon === 'eye') return 'info';
    if(item.icon === 'open_folder') return 'folder';
    if(item.icon === 'broom') return 'delete';
    if(item.icon === 'more_h') return 'more';
    if(item.icon === 'play_outline') return 'play_filled';
    if(item.icon === 'pause_outline') return 'pause_filled';
    if(item.icon === 'settings_hex') return 'settings';
    if(item.icon === 'power') return 'logout';
    return item.icon;
  }

  function OverflowBatchBar(props: {items: BatchAction[], fallbackVisible?: number}) {
    let wrapRef: HTMLDivElement;
    let measureRef: HTMLDivElement;
    const [available, setAvailable] = createSignal(0);
    const barCandidates = () => props.items.filter((item) => !item.inMore);
    const pinnedMore = () => props.items.filter((item) => item.inMore);
    const [visibleCount, setVisibleCount] = createSignal(barCandidates().length);

    const recompute = () => {
      const candidates = barCandidates();
      const total = candidates.length;
      const hasPinnedMore = pinnedMore().length > 0;
      if(!total) {
        setVisibleCount(0);
        return;
      }
      const space = available();
      if(!measureRef || space <= 0) {
        setVisibleCount(Math.min(total, props.fallbackVisible ?? total));
        return;
      }
      const children = Array.from(measureRef.children) as HTMLElement[];
      if(children.length < total + 1) {
        setVisibleCount(Math.min(total, props.fallbackVisible ?? total));
        return;
      }
      const widths = children.slice(0, total).map((el) => el.getBoundingClientRect().width);
      const moreWidth = children[total].getBoundingClientRect().width;
      if(widths.some((w) => w <= 0)) {
        setVisibleCount(Math.min(total, props.fallbackVisible ?? total));
        return;
      }
      const sum = widths.reduce((acc, w) => acc + w, 0);
      if(!hasPinnedMore && sum <= space - 4) {
        setVisibleCount(total);
        return;
      }
      const budget = space - moreWidth - 4;
      let used = 0;
      let count = 0;
      for(let i = 0; i < widths.length; ++i) {
        if(used + widths[i] <= budget) {
          used += widths[i];
          count = i + 1;
        } else {
          break;
        }
      }
      setVisibleCount(Math.max(1, count));
    };

    onMount(() => {
      if(!wrapRef) return;
      const update = () => {
        setAvailable(wrapRef.clientWidth);
      };
      update();
      const observer = createWindowResizeObserver(update);
      observer.observe(wrapRef);
      onCleanup(() => observer.disconnect());
    });

    createEffect(() => {
      props.items;
      available();
      recompute();
    });

    const visibleItems = () => barCandidates().slice(0, visibleCount());
    const overflowItems = () => [...barCandidates().slice(visibleCount()), ...pinnedMore()];
    const moreKey = 'batch:more';

    return (
      <div class={driveStyles.batchWrap} ref={wrapRef}>
        <div class={driveStyles.batchMeasure} aria-hidden="true" ref={measureRef}>
          <For each={barCandidates()}>{(item) => (
            <span class={driveStyles.tool}><DriveGlyph icon={item.icon} />{i18n(item.label)}</span>
          )}</For>
          <span class={driveStyles.tool}><DriveGlyph icon="more_h" />{i18n('Drive.More')}</span>
        </div>
        <div class={driveStyles.batch} role="toolbar" aria-label={I18n.formatReactive('Drive.Chosen', [String(batch()?.length || 0)])}>
          <For each={visibleItems()}>{(item) => (
            <Show when={item.children?.length} fallback={
              <Tool icon={item.icon} label={item.label} danger={item.danger} disabled={item.disabled}
                click={() => {closeHoverMenu(); item.click?.();}} />
            }>
              {(() => {
                const subKey = 'batch:' + item.key;
                const isOpen = () => hoverMenu()?.key === subKey;
                return (
                  <div class={driveStyles.hoverMenu}
                    classList={{[driveStyles.hoverMenuOpen]: isOpen(), [driveStyles.hoverMenuEnd]: isOpen() && hoverMenu()?.end}}
                    onClick={(e) => {if(e.target === e.currentTarget) closeHoverMenu();}}>
                    <Tool icon={item.icon} label={item.label} disabled={item.disabled}
                      click={(e) => {
                        e.stopPropagation();
                        if(isOpen()) closeHoverMenu();
                        else openHover(subKey, e.currentTarget.parentElement);
                      }} />
                    <Show when={isOpen()}>
                      <div class={driveStyles.hoverDropdown} role="dialog">
                        <For each={item.children}>{(child) => (
                          <Menu icon={child.icon} label={child.label} click={() => {closeHoverMenu(); child.click();}} />
                        )}</For>
                      </div>
                    </Show>
                  </div>
                );
              })()}
            </Show>
          )}</For>
          <Show when={overflowItems().length > 0}>
            <div class={driveStyles.hoverMenu}
              classList={{
                [driveStyles.hoverMenuOpen]: hoverMenu()?.key === moreKey,
                [driveStyles.hoverMenuEnd]: hoverMenu()?.key === moreKey && hoverMenu()?.end
              }}
              onClick={(e) => {if(e.target === e.currentTarget) closeHoverMenu();}}>
              <Tool icon="more_h" label="Drive.More" click={(e) => {
                e.stopPropagation();
                if(hoverMenu()?.key === moreKey) closeHoverMenu();
                else openHover(moreKey, e.currentTarget.parentElement);
              }} />
              <Show when={hoverMenu()?.key === moreKey}>
                <div class={driveStyles.hoverDropdown} role="dialog">
                  <For each={overflowItems()}>{(item) => (
                    <Show when={item.children?.length} fallback={
                      <Menu icon={batchActionIcon(item)} label={item.label} danger={item.danger} disabled={item.disabled}
                        click={() => {closeHoverMenu(); item.click?.();}} />
                    }>
                      <For each={item.children}>{(child) => (
                        <Menu icon={child.icon} label={child.label} click={() => {closeHoverMenu(); child.click();}} />
                      )}</For>
                    </Show>
                  )}</For>
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </div>
    );
  }

  const recentBatchActions = createMemo<BatchAction[]>(() => {
    const rows = batch() || [];
    if(!rows.length) return [];
    const hasGroup = rows.some(isRecentGroup);
    const singleFile = rows.length === 1 && !hasGroup ? rows[0] : undefined;
    const actions: BatchAction[] = [];
    if(client.persistent) actions.push({key: 'export', icon: 'forward', label: 'Drive.ExportTelegram', click: () => exportToTelegram(rows)});
    if(!hasGroup) {
      actions.push(
        {key: 'download', icon: 'download', label: 'Drive.DownloadFile', disabled: !rows.some((entry) => !entry.folder), click: () => downloadFiles(rows)},
        {key: 'share', icon: 'forward', label: 'Drive.Share', click: () => {setSelected(rows[0]); start('share');}}
      );
      if(rows.length > 1) {
        actions.push({key: 'batchShare', icon: 'batch_share', label: 'Drive.BatchShare', click: () => {setSelected(rows[0]); start('batchShare');}});
      }
      if(singleFile) {
        actions.push({key: 'openLocation', icon: 'open_folder', label: 'Drive.OpenLocation', click: () => openFileLocation(singleFile)});
      }
    }
    actions.push({key: 'clearRecent', icon: 'broom', label: 'Drive.ClearRecent', click: () => {setSelected(rows[0]); start('deleteRecent');}});
    return actions;
  });

  const regularBatchActions = createMemo<BatchAction[]>(() => {
    const targets = expandEntries(batch() || []);
    if(!targets.length) return [];
    const multi = targets.length > 1;
    const single = !multi ? targets[0] : undefined;
    const actions: BatchAction[] = [
      {key: 'download', icon: 'download', label: 'Drive.DownloadFile', disabled: !targets.some((entry) => !entry.folder), click: () => downloadFiles(batch())}
    ];
    if(!vaultRoot()) {
      if(client.persistent) actions.push({key: 'export', icon: 'forward', label: 'Drive.ExportTelegram', click: () => exportToTelegram(batch())});
      actions.push({key: 'share', icon: 'forward', label: 'Drive.Share', click: () => {setSelected(targets[0]); start('share');}});
      if(multi) {
        actions.push({key: 'batchShare', icon: 'batch_share', label: 'Drive.BatchShare', click: () => {setSelected(targets[0]); start('batchShare');}});
      }
    }
    if(isCategory() && single && !single.folder) {
      actions.push({key: 'openLocation', icon: 'open_folder', label: 'Drive.OpenLocation', click: () => openFileLocation(single)});
    }
    if(canToggleDirectLink(single)) {
      actions.push({
        key: 'directLinkToggle',
        icon: 'direct_link',
        label: single.directLink ? 'Drive.DisableDirectLink' : 'Drive.EnableDirectLink',
        click: () => toggleDirectLink(single)
      });
    }
    if(canGetDirectLink(single)) {
      actions.push({
        key: 'directLink',
        icon: 'link',
        label: 'Drive.GetDirectLink',
        children: [
          {key: 'short', icon: 'link', label: 'Drive.ShortDirectLink', click: () => copyDirectLink(single, true)},
          {key: 'long', icon: 'link', label: 'Drive.LongDirectLink', click: () => copyDirectLink(single, false)}
        ]
      });
    }
    actions.push(
      {key: 'copy', icon: 'copy_to', label: 'Drive.CopyTo', click: () => pick('copy')},
      {key: 'move', icon: 'move_to', label: 'Drive.MoveTo', click: () => pick('move')},
      {
        key: 'vault',
        icon: vaultRoot() ? 'lockoff' : 'lock',
        label: vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn',
        click: () => {setSelected(targets[0]); start(vaultRoot() ? 'moveOut' : 'moveIn');}
      }
    );
    if(canQuickAccess(single) && !isCategory()) {
      const pinned = isPinned(single);
      actions.push({
        key: 'pin',
        icon: pinned ? 'unpin' : 'pin',
        label: pinned ? 'Drive.Unpin' : 'Drive.Pin',
        click: () => {void toggleQuickAccess(single);}
      });
    }
    if(!vaultRoot()) {
      actions.push({key: 'delete', icon: 'delete', label: 'Drive.DeleteLabel', danger: true, click: () => {setSelected(targets[0]); start('delete');}});
    }
    if(multi) {
      actions.push({key: 'batchRename', icon: 'edit', label: 'Drive.BatchRename', click: () => {setSelected(targets[0]); start('batchRename');}});
    } else if(single) {
      actions.push(
        {key: 'rename', icon: 'edit', label: 'Drive.Rename', inMore: true, click: () => {setSelected(single); start('rename');}},
        {key: 'detail', icon: 'info', label: 'Drive.Details', inMore: true, click: () => {setSelected(single); inspect('detail');}}
      );
    }
    return actions;
  });

  const regularFallbackVisible = () => {
    const targets = expandEntries(batch() || []);
    const multi = targets.length > 1;
    const single = !multi ? targets[0] : undefined;
    if(isCategory()) return multi ? 8 : 7;
    if(multi) return vaultRoot() ? 2 : 4;
    if(canToggleDirectLink(single) || canGetDirectLink(single)) return 3;
    return vaultRoot() ? 1 : 2;
  };

  function Thumb(props: {item: DriveItem, src: string, fail: () => void}) {
    const isVideo = () => !props.item.folder && previewKind(props.item) === 'video';
    const [loaded, setLoaded] = createSignal(false);
    return (
      <>
        <Show when={!loaded()}>
          <FileIcon item={props.item} />
        </Show>
        <img class={driveStyles.thumb} classList={{[driveStyles.thumbVideo]: isVideo(), [driveStyles.thumbPending]: !loaded()}}
          src={props.src} alt="" loading="lazy" decoding="async"
          onLoad={() => setLoaded(true)}
          onError={props.fail} />
        <Show when={isVideo()}>
          <span class={driveStyles.playBadge}><IconTsx icon="play_filled" /></span>
        </Show>
      </>
    );
  }

  function IconButton(props: {icon: DriveIcon, label: LangPackKey, click: (event: MouseEvent & {currentTarget: HTMLButtonElement}) => void, active?: boolean, disabled?: boolean}) {
    const text = () => I18n.formatReactive(props.label);
    return (
      <button type="button" title={text()} aria-label={text()} class={driveStyles.square}
        classList={{[driveStyles.current]: props.active}} data-disabled={props.disabled || undefined}
        disabled={busy() || props.disabled} onClick={props.click}>
        <DriveGlyph icon={props.icon} />
      </button>
    );
  }

  function InlineEdit() {
    return (
      <div class={driveStyles.edit} onClick={(event) => event.stopPropagation()}>
        <input ref={(el) => queueMicrotask(() => {el.focus(); el.select();})} value={value()} disabled={busy()}
          aria-label={I18n.formatReactive('Drive.Name')} onInput={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if(event.isComposing) return;
            if(event.key === 'Enter' && value().trim()) submit();
          }} />
        <IconButton label="Drive.Confirm" icon="check" disabled={!value().trim()} click={submit} />
        <IconButton label="Cancel" icon="close" click={dismiss} />
      </div>
    );
  }

  function typeLabel(item: DriveItem) {
    if(item.folder) return i18n('Drive.Folder');
    if(item.fileType && categories[item.fileType]) return i18n(categories[item.fileType]);
    const kind = previewKind(item);
    if(kind === 'image') return i18n(categories[1]);
    if(kind === 'video') return i18n(categories[2]);
    if(kind === 'audio') return i18n(categories[3]);
    if(kind === 'pdf' || kind === 'text') return i18n(categories[4]);
    const icon = driveIcon(item);
    if(icon === 'archive_box') return i18n(categories[5]);
    if(icon === 'devices') return i18n(categories[8]);
    if(icon === 'clouddownload') return i18n(categories[9]);
    return i18n('Drive.Other');
  }

  function stamp(time: number, compact = false) {
    if(!time) return '–';
    const date = new Date(time * 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    const datePart = date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate());
    const timePart = !compact && I18n.getTimeFormat() === 'h12' ?
      I18n.formatDateTime(date, {hour: '2-digit', minute: '2-digit'}) :
      (I18n.timeFormatVersion(), two(date.getHours()) + ':' + two(date.getMinutes()));
    return datePart + ' ' + timePart;
  }

  function sortDirectionLabel(orderBy: number, sortType: number) {
    if(orderBy === 0 || orderBy === 10 || orderBy === 4 || orderBy === 14) {
      return sortType ? uiText('从Z到A', 'Z → A') : uiText('从A到Z', 'A → Z');
    }
    if(orderBy === 1 || orderBy === 13) {
      return sortType ? uiText('从大到小', 'Largest') : uiText('从小到大', 'Smallest');
    }
    return sortType ? uiText('从新到旧', 'Newest') : uiText('从旧到新', 'Oldest');
  }

  function chooseRange(item: DriveItem, event: MouseEvent) {
    const rows = visible();
    const first = rows.indexOf(rangeStart);
    const last = rows.indexOf(item);
    if(event.shiftKey && first >= 0) setBatch(rows.slice(Math.min(first, last), Math.max(first, last) + 1));
    else {
      rangeStart = item;
      togglePick(item);
    }
  }

  function formatShareDuration(seconds: number) {
    const abs = Math.abs(Math.floor(seconds || 0));
    const days = Math.floor(abs / 86400);
    if(days > 0) return I18n.formatReactive('Drive.DurationDay', [String(days)]);
    const hours = Math.floor((abs % 86400) / 3600);
    if(hours > 0) return I18n.formatReactive('Drive.DurationHour', [String(hours)]);
    const minutes = Math.max(1, Math.floor((abs % 3600) / 60));
    return I18n.formatReactive('Drive.DurationMinute', [String(minutes)]);
  }

  function shareStatusInfo(item: DriveItem): {text: string, bad: boolean} {
    const status = item.shareStatus ?? 1;
    if(status === 1) {
      if(item.leftTime == null || item.leftTime === -1) {
        return {text: I18n.formatReactive('Drive.PermanentValid'), bad: false};
      }
      return {text: I18n.formatReactive('Drive.ExpiresIn', [formatShareDuration(item.leftTime)]), bad: false};
    }
    if(status === 2) {
      return {
        text: item.leftTime != null && item.leftTime > 0 ?
          I18n.formatReactive('Drive.ExpiredAgo', [formatShareDuration(item.leftTime)]) :
          I18n.formatReactive('Drive.TrafficExpired'),
        bad: true
      };
    }
    if(status === 3) return {text: I18n.formatReactive('Drive.ShareDeleted'), bad: true};
    if(status === 4) return {text: I18n.formatReactive('Drive.ShareBanned'), bad: true};
    return {text: I18n.formatReactive('Drive.ShareUnknown'), bad: false};
  }

  function shareTrafficText(item: DriveItem) {
    if(item.options?.downloadType === 1) return I18n.formatReactive('Drive.TrafficOff');
    const used = formatDriveBytesText(item.usedTraffic || 0);
    const limit = Number(item.options?.trafficLimit || 0);
    const limitText = limit > 0 ? formatDriveBytesText(limit) : I18n.formatReactive('Drive.Unlimited');
    return `${used}（${limitText}）`;
  }

  function copyShareLinks(targets: DriveItem[]) {
    if(!targets.length) return;
    const text = targets.map((entry) => {
      const lines = [`「${entry.name}」 ${entry.url || ''}`.trim()];
      if(entry.code && entry.code !== '-') lines.push(`${I18n.format('Drive.Code', true)}: ${entry.code}`);
      if(entry.enableShareCode && entry.shareCode) lines.push(entry.shareCode);
      return lines.join('\n');
    }).join('\n\n');
    return run(async() => {
      try {
        await copyTextToClipboard(text, undefined, {rethrow: true, appWindow: getWin()});
        setMessage('Drive.Copied');
      } catch{
        setLink(text);
      }
    });
  }

  function exportShareCsv(targets: DriveItem[]) {
    if(!targets.length) return;
    const escape = (cell: string) => `"${String(cell || '-').replace(/"/g, '""')}"`;
    const header = [
      I18n.format('Drive.FileName', true),
      I18n.format('Drive.CsvShareLink', true),
      I18n.format('Drive.Code', true),
      I18n.format('Drive.CsvShareCode', true),
      I18n.format('Drive.ShareTime', true),
      I18n.format('Drive.Status', true)
    ];
    const rows = targets.map((entry) => [
      entry.name || '-',
      entry.url || '-',
      entry.code || '-',
      entry.enableShareCode && entry.shareCode ? entry.shareCode : '-',
      stamp(entry.updated),
      shareStatusInfo(entry).text
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const tag = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = getDoc().createElement('a');
    a.href = url;
    a.download = `${I18n.format('Drive.CsvFilePrefix', true)}_${tag}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage('Drive.ExportSuccess');
  }

  const shareBatchActions = createMemo<BatchAction[]>(() => {
    const targets = batch() || [];
    if(!targets.length) return [];
    const multi = targets.length > 1;
    const actions: BatchAction[] = [
      {key: 'copyShareUrl', icon: 'copy', label: multi ? 'Drive.BatchCopy' : 'Drive.CopyLink', click: () => copyShareLinks(targets)},
      {key: 'cancelShare', icon: 'delete', label: 'Drive.Unshare', danger: true, click: () => {setSelected(targets[0]); start('unshare');}}
    ];
    if(multi) {
      actions.push({key: 'batchExportShareUrl', icon: 'export_csv', label: 'Drive.BatchExport', click: () => exportShareCsv(targets)});
    }
    return actions;
  });

  function quickAction(item: DriveItem, op: Action) {
    setBatch([item]);
    setSelected(item);
    start(op);
  }

function formatDriveBytesText(bytes: number): string {
  if(!Number.isFinite(bytes) || bytes <= 0) return I18n.format('FileSize.B', true, [0]);
  const sizes: LangPackKey[] = ['FileSize.B', 'FileSize.KB', 'FileSize.MB', 'FileSize.GB', 'FileSize.TB', 'FileSize.PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);
  const dm = i === 1 ? 1 : Math.max(0, i - 1);
  return I18n.format(sizes[i], true, [(bytes / Math.pow(1024, i)).toFixed(dm)]);
}

  function entrySubtitle(item: DriveItem, isHomeRecent = false) {
    const isTask = !isHomeRecent && view() === 'tasks';
    const isShare = !isHomeRecent && view() === 'shares';
    if(isTask) {
      return `${I18n.formatReactive(taskStatus[item.status] || 'Drive.Tasks')}${item.progress != null ? ' ' + item.progress + '%' : ''}`;
    }
    if(isShare) {
      return `${shareStatusInfo(item).text} · ${shareTrafficText(item)}`;
    }
    if(!isHomeRecent && isTrash()) {
      const parts: string[] = [];
      if(item.updated) parts.push(stamp(item.updated, true));
      const remain = String(trashRemainText(item, true));
      if(remain && remain !== '–') parts.push(isZhUI() ? `${remain}后清除` : remain);
      return parts.join('  ');
    }
    if(isHomeRecent || (isRecent() && !inRecentBatch())) {
      const parts: string[] = [];
      if(item.recentOp || item.recentLabel) {
        parts.push(item.recentLabel || I18n.formatReactive(recentOps[item.recentOp] || 'Drive.RecentViewed'));
      }
      if(!isRecentGroup(item) && !item.folder && item.size != null) parts.push(formatDriveBytesText(item.size));
      const ts = item.actedAt || item.updated;
      if(ts) parts.push(stamp(ts, true));
      return parts.join('  ');
    }
    const parts: string[] = [];
    if(item.updated) parts.push(stamp(item.updated, true));
    if(!item.folder && item.size != null) parts.push(formatDriveBytesText(item.size));
    else if(item.folder && !parts.length) parts.push(I18n.formatReactive('Drive.Folder'));
    if(!isHomeRecent && isSearch()) {
      const loc = item.parentName || I18n.formatReactive('Drive.SearchRoot');
      parts.push(isZhUI() ? `位置 · ${loc}` : loc);
    }
    return parts.join('  ');
  }

  function currentSortLabel(): LangPackKey {
    const list = sortKeys();
    const match = list?.find(([id]) => id === location().orderBy);
    return match ? match[1] : 'Drive.Order';
  }

  function mobileFilesTitle() {
    if(unlocking()) return I18n.formatReactive('Drive.Vault');
    if(view() === 'settings') {
      const sub = mobileSettingsPage();
      if(sub === 'general') return I18n.formatReactive('Drive.SettingsPermissions');
      if(sub === 'transfer') return I18n.formatReactive('Drive.SettingsTransfer');
      if(sub === 'telegram') return I18n.formatReactive('Drive.TelegramSettings');
      return uiText('设置', 'Settings');
    }
    if(inRecentBatch()) return recentActionLabel(recentBatch());
    if(isSearch()) return I18n.formatReactive('Search');
    if(location().path.length > 0) return lastItem(location().path).name;
    if(location().category) return I18n.formatReactive(categories[location().category]);
    if(view() === 'vault') return I18n.formatReactive('Drive.Vault');
    if(view() === 'recent') return I18n.formatReactive('Drive.RecentFiles');
    if(view() === 'shares') return I18n.formatReactive('Drive.Shares');
    if(view() === 'trash') return I18n.formatReactive('Drive.Trash');
    if(view() === 'settings') return I18n.formatReactive('Drive.AccountSettings');
    return I18n.formatReactive('Drive.FileTitle');
  }

  function Entry(props: {item: DriveItem}) {
    const item = props.item;
    const [thumbnail, setThumbnail] = createSignal(item.thumbnail);
    const isTask = () => view() === 'tasks';
    const isShare = () => view() === 'shares';
    const context = (event: MouseEvent) => {
      if(item.id && !editing()) menuAt(event, item);
    };
    const picked = () => !!batch()?.includes(item);
    const choose = (event: MouseEvent) => {
      if(busy() || editing() || (event.target as HTMLElement).closest('button,input')) return;
      if(mobile() && (selectMode() || batch()?.length)) {
        togglePick(item);
        return;
      }
      if(event.ctrlKey || event.metaKey || event.shiftKey) return chooseRange(item, event);
      clearSelection();
      setMessage(undefined);
      if(isRecentGroup(item)) {
        setRecentBatch(item);
        if(list) list.scrollTop = 0;
        return;
      }
      if(item.folder && view() !== 'trash' && view() !== 'shares') open(item);
      else if(isShare()) setSelected(item);
      else if((regular() || view() === 'shared') && previewKind(item)) viewFile(item);
      else context(event);
    };
    const displayName = () => isRecentGroup(item) ?
      I18n.formatReactive('Drive.RecentAndMore', [item.name, String(item.recentCount)]) :
      item.name;
    const rowMenuKey = 'row:' + (item.id || item.name);
    const rowMoreOpen = () => hoverMenu()?.key === rowMenuKey;
    return (
      <div data-entry="" role="button" tabIndex={0} aria-label={displayName()} class={driveStyles.line}
        classList={{[driveStyles.picked]: picked(), [driveStyles.rowMenuOpen]: rowMoreOpen()}} onClick={choose} onContextMenu={context}
        onKeyDown={(event) => {
          if(event.target === event.currentTarget && event.key === 'Enter') event.currentTarget.click();
        }}>
        <Show when={!mobile() && !isTask()} fallback={<Show when={!mobile()}><span /></Show>}>
          <input type="checkbox" class={driveStyles.check} aria-label={displayName()} disabled={busy() || editing()} checked={picked()}
            onClick={(event) => {
              event.stopPropagation();
              chooseRange(item, event);
            }} />
        </Show>
        <div class={driveStyles.thumbWrap} classList={{
          [driveStyles.stackWrap]: isRecentGroup(item),
          [driveStyles.audioCardWrap]: layout() === 'grid' && !thumbnail() && !item.folder && previewKind(item) === 'audio'
        }}>
          <Show when={thumbnail()} fallback={
            <Show when={layout() === 'grid' && !item.folder && previewKind(item) === 'audio'} fallback={
              <FileIcon item={item} icon={isTask() ? 'clouddownload' : undefined} />
            }>
              <span class={driveStyles.audioCard} aria-hidden="true">
                <span class={driveStyles.audioVinyl}>
                  <span class={driveStyles.audioVinylLabel}>
                    <IconTsx icon="music_filled" />
                  </span>
                </span>
              </span>
            </Show>
          }>
            <Thumb item={item} src={thumbnail()} fail={() => setThumbnail(undefined)} />
          </Show>
        </div>
        <Show when={!mobile() && action() === 'rename' && selected() === item} fallback={
          <div class={driveStyles.name} title={displayName()}>
            <span class={driveStyles.nameRow}>
              <bdi dir="auto" class={driveStyles.nameText}>
                <Show when={isSearch() && location().query} fallback={displayName()}>
                  <HighlightText text={displayName()} keyword={location().query || ''} />
                </Show>
              </bdi>
              <Show when={isPinned(item)}>
                <button
                  type="button"
                  class={driveStyles.pinBtn}
                  title={I18n.formatReactive('Drive.Unpin')}
                  aria-label={I18n.formatReactive('Drive.Unpin')}
                  disabled={busy()}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void toggleQuickAccess(item);
                  }}
                >
                  <IconTsx icon="pin" />
                </button>
              </Show>
            </span>
            <Show when={isTask() || isShare()}>
              <small>
                {isTask() ? (
                  <>
                    <Show when={mobile() && item.size != null && item.size > 0}>
                      {formatDriveBytesText(item.size)}{'  '}
                    </Show>
                    {i18n(taskStatus[item.status] || 'Drive.Tasks')} {item.progress != null && item.progress + '%'}
                    <Show when={mobile() && item.parentName}>
                      {'  '}{isZhUI() ? `位置 · ${item.parentName}` : item.parentName}
                    </Show>
                  </>
                ) : <bdi dir="ltr">{item.url}</bdi>}
              </small>
            </Show>
            <Show when={mobile() && !isTask() && !isShare()}>
              <small class={driveStyles.mobileRowSub}>{entrySubtitle(item)}</small>
            </Show>
          </div>
        }>
          <InlineEdit />
        </Show>
        <Show when={mobile() && item.id && !editing() && !isTask()}>
          <input type="checkbox" class={`${driveStyles.check} ${driveStyles.mobileSelectDot}`}
            aria-label={displayName()} disabled={busy() || editing()} checked={picked()}
            onClick={(event) => {
              event.stopPropagation();
              togglePick(item);
            }} />
        </Show>
        <Show when={item.id && !editing() && !(isShare() && (batch()?.length || 0) > 1) && (isRecent() && !inRecentBatch() ? true : !isRecentGroup(item))}>
          <div class={driveStyles.quick}>
            <Show when={isShare()} fallback={
              <Show when={isTrash()} fallback={
                <Show when={isRecent() && !inRecentBatch()} fallback={
                  <>
                    <Show when={isCategory() && !item.folder}>
                      <IconButton icon="open_folder" label="Drive.OpenLocation" click={() => openFileLocation(item)} />
                    </Show>
                    <Show when={regular()}>
                      <IconButton icon="download" label="Drive.DownloadFile" click={() => download(item)} />
                    </Show>
                    <Show when={regular() && !vaultRoot()}>
                      <IconButton icon="forward" label="Drive.Share" click={() => quickAction(item, 'share')} />
                      <IconButton icon="delete" label="Drive.Remove" click={() => quickAction(item, 'delete')} />
                    </Show>
                    <Show when={regular()} fallback={
                      <IconButton icon="more_h" label="Drive.More" click={context} />
                    }>
                      <div class={driveStyles.hoverMenu}
                        classList={{[driveStyles.hoverMenuOpen]: rowMoreOpen()}}
                        onMouseEnter={(e) => openHover(rowMenuKey, e.currentTarget, item)}
                        onMouseLeave={() => scheduleCloseHover(rowMenuKey)}
                        onClick={(e) => {if(e.target === e.currentTarget) closeHoverMenu();}}>
                        <IconButton icon="more_h" label="Drive.More" active={rowMoreOpen()} click={(e) => {
                          e.stopPropagation();
                          openHover(rowMenuKey, e.currentTarget.parentElement, item);
                        }} />
                      </div>
                    </Show>
                  </>
                }>
                  <Show when={!isRecentGroup(item)}>
                    <IconButton icon="open_folder" label="Drive.OpenLocation" click={() => openFileLocation(item)} />
                    <IconButton icon="download" label="Drive.DownloadFile" click={() => download(item)} />
                    <IconButton icon="forward" label="Drive.Share" click={() => quickAction(item, 'share')} />
                  </Show>
                  <IconButton icon="broom" label="Drive.ClearRecent" click={() => quickAction(item, 'deleteRecent')} />
                </Show>
              }>
                <IconButton icon="undo" label="Drive.Restore" click={() => quickAction(item, 'recycle')} />
                <IconButton icon="delete" label="Drive.DeleteForever" click={() => quickAction(item, 'purge')} />
              </Show>
            }>
              <IconButton icon="copy" label="Drive.CopyLink" click={() => copyShareLinks([item])} />
              <IconButton icon="eye" label="Drive.ViewLink" click={() => {clearSelection(); setSelected(item);}} />
              <Show when={(item.shareStatus ?? 1) === 1}>
                <IconButton icon="delete" label="Drive.Unshare" click={() => quickAction(item, 'unshare')} />
                <IconButton icon="edit" label="Drive.UpdateShare" click={() => quickAction(item, 'updateShare')} />
              </Show>
            </Show>
          </div>
        </Show>
        <Show when={layout() === 'columns' && item.folder}><IconTsx icon="next" /></Show>
        <div class={driveStyles.meta} classList={{[driveStyles.metaCompact]: inRecentBatch(), [driveStyles.shareMeta]: isShare(), [driveStyles.trashMeta]: isTrash()}}>
          <Show when={isShare()} fallback={
            <Show when={isTrash()} fallback={
              <Show when={inRecentBatch()} fallback={
                <Show when={isRecent()} fallback={
                  <Show when={isSearch()} fallback={
                    <Show when={isCategory()} fallback={
                      <>
                        <span>{item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
                        <span>{typeLabel(item)}</span>
                        <span>{stamp(item.updated)}</span>
                      </>
                    }>
                      <span>{categoryKindLabel(item)}</span>
                      <span>{item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
                      <span>{stamp(item.updated)}</span>
                    </Show>
                  }>
                    <span>{item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
                    <button type="button" class={driveStyles.searchLocBtn} title={I18n.formatReactive('Drive.OpenLocation')}
                      onClick={(event) => {
                        event.stopPropagation();
                        void openFileLocation(item);
                      }}>
                      <span>{item.parentName || i18n('Drive.SearchRoot')}</span>
                      <IconTsx icon="next" />
                    </button>
                    <span>{stamp(item.updated)}</span>
                  </Show>
                }>
                  <span>{recentActionLabel(item)}</span>
                  <span>{isRecentGroup(item) || item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
                  <span>{stamp(item.actedAt || item.updated)}</span>
                </Show>
              }>
                <span>{item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
                <span>{stamp(item.updated)}</span>
              </Show>
            }>
              <span>{trashRemainText(item)}</span>
              <span>{item.folder || item.size == null ? '–' : formatDriveBytes(item.size)}</span>
              <span>{typeLabel(item)}</span>
              <span>{stamp(item.updated)}</span>
            </Show>
          }>
            {(() => {
              const st = shareStatusInfo(item);
              return (
                <>
                  <span class={driveStyles.shareStatusCell}>
                    <Show when={item.folder || !item.hasAuditReject}>
                      <span classList={{[driveStyles.shareStatusBad]: st.bad}}>{st.text}</span>
                    </Show>
                    <Show when={item.hasAuditReject}>
                      <span class={driveStyles.shareRejectTag}>
                        {i18n(item.folder ? 'Drive.PartialCannotShare' : 'Drive.CannotShare')}
                      </span>
                    </Show>
                  </span>
                  <span>{stamp(item.updated)}</span>
                  <span title={shareTrafficText(item)}>{shareTrafficText(item)}</span>
                </>
              );
            })()}
          </Show>
        </div>
      </div>
    );
  }

  function sort(orderBy: number) {
    if(isSearch()) {
      setSearchSort((prev) => ({
        by: orderBy,
        desc: prev.by === orderBy ? !prev.desc : orderBy !== 0
      }));
      return;
    }
    const sortType = location().orderBy === orderBy ? 1 - (location().sortType || 0) : 0;
    const next = {...location(), orderBy, sortType, page: 0};
    setLocation(next);
    navigate(next);
  }

  function SortKey(props: {id: number, label: LangPackKey}) {
    const current = () => isSearch() ? searchSort().by === props.id : location().orderBy === props.id;
    const asc = () => current() && (isSearch() ? !searchSort().desc : !location().sortType);
    const desc = () => current() && (isSearch() ? searchSort().desc : !!location().sortType);
    return (
      <button type="button" disabled={busy() || !sortKeys()} onClick={() => sort(props.id)}>
        {i18n(props.label)}
        <Show when={sortKeys()}>
          <svg class={driveStyles.sortCaret} viewBox="0 0 10 12" aria-hidden="true">
            <path d="M5 1.2L8.4 4.8H1.6Z" classList={{[driveStyles.sortCaretActive]: asc()}} />
            <path d="M5 10.8L1.6 7.2H8.4Z" classList={{[driveStyles.sortCaretActive]: desc()}} />
          </svg>
        </Show>
      </button>
    );
  }


  function storeSelection(op: 'copy' | 'move') {
    if(!batch()) return;
    setClipboard({op, items: batch()});
    dismiss();
  }

  function paste() {
    if(!clipboard() || !canCreate()) return;
    return run(async() => {
      const {op, items} = clipboard();
      const result = await client.call({op, ids: items.map((entry) => entry.id), parentId: parentId()});
      if(op === 'move') setClipboard(undefined);
      setTaskId(result.taskId);
      setMessage('Drive.Submitted');
      await load(location());
    });
  }

  // Keep a normal click intact until the pointer has moved far enough for a marquee.
  let origin: {x: number, y: number, id: number, initial: DriveItem[]};
  const [rectangle, setRectangle] = createSignal<{left: string, top: string, width: string, height: string}>();
  function beginSelection(event: PointerEvent) {
    if(event.button || event.pointerType !== 'mouse' || busy() || editing() || !regular() ||
      (event.target as HTMLElement).closest('button, input, .' + driveStyles.head)) return;
    origin = {x: event.clientX, y: event.clientY, id: event.pointerId, initial: event.ctrlKey || event.metaKey ? batch() || [] : []};
  }

  function extendSelection(event: PointerEvent) {
    if(!origin || origin.id !== event.pointerId || !event.buttons) return;
    const width = Math.abs(event.clientX - origin.x);
    const height = Math.abs(event.clientY - origin.y);
    if(!rectangle() && width + height < 6) return;
    if(!list.hasPointerCapture(event.pointerId)) list.setPointerCapture(event.pointerId);
    const left = Math.min(origin.x, event.clientX);
    const top = Math.min(origin.y, event.clientY);
    const box = drive.getBoundingClientRect();
    setRectangle({left: left - box.left + 'px', top: top - box.top + 'px', width: width + 'px', height: height + 'px'});
    const picked = new Set(origin.initial);
    const rows = visible();
    list.querySelectorAll('[data-entry]').forEach((element, index) => {
      const bounds = element.getBoundingClientRect();
      if(bounds.right >= left && bounds.left <= left + width && bounds.bottom >= top && bounds.top <= top + height) {
        picked.add(rows[index]);
      }
    });
    setBatch(picked.size ? [...picked] : undefined);
  }

  function endSelection() {
    origin = undefined;
    setRectangle(undefined);
  }

  function keys(event: KeyboardEvent) {
    if(event.isComposing || busy() || editing() || unlocking() || layer() || !regular() || (event.target as HTMLElement).closest('input,textarea')) return;
    const first = batch()?.[0];
    if(event.ctrlKey || event.metaKey) {
      switch(event.key.toLowerCase()) {
        case 'a': if(visible().length) setBatch(visible()); break;
        case 'x': storeSelection('move'); break;
        case 'c': storeSelection('copy'); break;
        case 'v': paste(); break;
        default: return;
      }
    } else if(event.key === 'Escape' && batch()?.length) {
      clearSelection();
    } else if(event.key === 'Delete' && first && !vaultRoot()) {
      setSelected(first);
      start('delete');
    } else if(event.key === 'F2' && first && !multiple()) quickAction(first, 'rename');
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function UploadButton() {
    return (
      <>
        <input ref={input} type="file" multiple hidden onChange={() => upload(input)} />
        <input ref={(el) => {
          directoryInput = el;
          el.setAttribute('webkitdirectory', '');
        }} type="file" multiple hidden onChange={() => upload(directoryInput)} />
        <div class={driveStyles.upload}>
          <Tool icon="upload" label="Drive.Upload" click={() => input.click()} primary />
          <div>
            <Menu icon="upload" label="Drive.UploadFiles" click={() => input.click()} />
            <Menu icon="folder" label="Drive.UploadFolder" click={() => directoryInput.click()} />
          </div>
        </div>
      </>
    );
  }

  function CloudAddButton() {
    return (
      <>
        <input ref={btInput} type="file" hidden accept=".torrent" onChange={() => {
          const file = btInput.files?.[0];
          btInput.value = '';
          if(!file) return;
          start('offline', true);
          void inspect('torrent', file);
        }} />
        <div class={driveStyles.upload}>
          <Tool icon="cloud" label="Drive.CloudAdd" click={() => start('offline')} />
          <div>
            <Menu icon="link" label="Drive.AddLink" click={() => start('offline')} />
            <Menu icon="clouddownload" label="Drive.AddBt" click={() => btInput.click()} />
          </div>
        </div>
      </>
    );
  }

  const transferSpeed = (row: DriveItem) => row.status === 1 && !row.checking && row.speed > 0 ? row.speed : 0;

  function TransferRow({entry}: {entry: () => DriveItem}) {
    const speed = () => transferSpeed(entry());
    const bytes = () => Math.min(entry().position || 0, entry().size || Infinity);
    const remaining = () => speed() && entry().size > bytes() ? Math.ceil((entry().size - bytes()) / speed()) : 0;
    const stateKey = (): LangPackKey => entry().status === 2 ? 'Drive.TransferDone' : entry().status === 3 ? entry().control ? 'Downloads.Failed' : 'Drive.StatusIncomplete' :
      entry().status === 4 ? 'Chat.Service.Call.Cancelled' : entry().status === 0 ? 'Drive.StatusPaused' : entry().checking ? 'Drive.StatusChecking' :
        entry().position == null ? 'Downloads.Queued' : transfer() === 'upload' ? 'Drive.Uploading' : 'Drive.Downloading';
    const state = () => I18n.formatReactive(stateKey());
    return (
      <div class={driveStyles.transferRow} title={entry().detail}>
        <div class={driveStyles.transferFile}>
          <TransferFileIcon item={entry()} />
          <bdi title={[entry().name, entry().detail].filter(Boolean).join('\n')}>{entry().name}</bdi>
          <Show when={entry().fromTelegram || entry().toTelegram}>
            <span class={driveStyles.transferTag} dir="ltr">{i18n(entry().toTelegram ? 'Drive.TagToTelegram' : 'Drive.TagFromTelegram')}</span>
          </Show>
          <Show when={entry().canControl}>
            <div class={driveStyles.rowControls}>
              <IconButton icon={entry().status === 1 ? 'pause_outline' : entry().status === 3 ? 'rotate_left' : 'play_outline'}
                label={entry().status === 1 ? 'Pause' : entry().status === 3 ? 'Drive.RetryTask' : 'Continue'}
                click={() => controlLocal(entry().status === 1 ? 'pause' : 'resume', entry())} />
              <IconButton icon="close" label="Cancel" click={() => controlLocal('cancel', entry())} />
            </div>
          </Show>
        </div>
        <span class={driveStyles.transferSize}>
          <Show when={!finished(entry()) && entry().position != null}>{formatBytes(bytes())} / </Show>
          {entry().size ? formatBytes(entry().size) : i18n('Drive.UnknownSize')}
        </span>
        <div class={driveStyles.transferState} data-status={entry().status}>
          <span title={state()}>
            <Show when={speed()} fallback={state()}>
              <span>{formatBytes(speed())}/s</span>
              <Show when={remaining()}>
                <span>{i18n('Downloads.Remaining', [toHHMMSS(remaining(), true).padStart(8, '00:')])}</span>
              </Show>
            </Show>
          </span>
          <Show when={!finished(entry()) && entry().position != null && entry().size > 0}>
            <progress aria-label={entry().name} max={entry().size} value={bytes()} />
          </Show>
        </div>
      </div>
    );
  }

  function Transfers() {
    const current = () => localTransfer() ? done() : !!location().completed;
    const cloudCurrentCount = () => taskTotal() ?? items().length;
    const count = (completed: boolean) => localTransfer() ? localRows().filter((item) => finished(item) === completed).length :
      completed === current() ? cloudCurrentCount() : otherCount();
    const cloudTotal = () => cloudCurrentCount() + (otherCount() || 0);
    const empty = () => transfer() === 'upload' ? 'Drive.NoUpload' : transfer() === 'download' ? 'Drive.NoDownload' : 'Drive.NoCloud';
    const ongoingLabel = (): LangPackKey => transfer() === 'upload' ? 'Drive.Uploading' : transfer() === 'download' ? 'Drive.Downloading' : 'Drive.Ongoing';
    const labels = {upload: 'Drive.TransferUpload', download: 'Drive.DownloadFile', cloud: 'Drive.CloudAdd'} as const;
    const hasRows = () => transferRows().length > 0;
    const showEmpty = () => !hasRows() && !busy() && (!message() || message() === 'Drive.Submitted');
    const hasRunning = () => localTransfer() && transferRows().some((row) => row.status === 1 && row.canControl);
    const hasPaused = () => localTransfer() && transferRows().some((row) => (row.status === 0 || row.status === 3 && row.control) && row.canControl);
    return (
      <div class={driveStyles.transfers}>
        <aside>
          <For each={['upload', 'download', 'cloud'] as const}>{(key) => {
            const size = () => key === 'upload' ? uploadRows().length : key === 'download' ? downloads().length : cloudTotal();
            return (
              <button type="button" disabled={busy()} classList={{[driveStyles.activeTab]: transfer() === key}}
                onClick={() => {
                  setTransfer(key);
                  setDone(false);
                  clearSelection();
                  if(key !== 'upload') void run(() => load(location()));
                }}>
                <DriveGlyph icon={key === 'cloud' ? 'cloud' : key} />
                {i18n(labels[key])}
                <Show when={size()}><small>{size()}</small></Show>
              </button>
            );
          }}</For>
        </aside>
        <div class={driveStyles.transferBody}>
          <div class={driveStyles.tools}>
            <UploadButton />
            <CloudAddButton />
          </div>
          <Show when={mobile()}>
            <div class={driveStyles.mobileTransferStatusCard}>
              <strong class={driveStyles.mobileTransferStatusTitle}>
                <Show when={localTransfer() && hasRows() && !current()} fallback={
                  (count(false) || 0) > 0 ?
                    (isZhUI() ? `进行中 ${count(false)} 个任务` : `${count(false)} active`) :
                    i18n(empty())
                }>
                  {formatBytes(localRows().reduce((sum, row) => sum + transferSpeed(row), 0))}/s
                </Show>
              </strong>
            </div>
          </Show>
          <div class={driveStyles.transferBar}>
            <For each={[false, true]}>{(complete) => (
              <button type="button" disabled={busy()} classList={{[driveStyles.activeTab]: complete === current()}}
                onClick={() => localTransfer() ? setDone(complete) : switchView('tasks', complete)}>
                {i18n(complete ? 'Drive.TransferDone' : ongoingLabel())} <sup>{count(complete)}</sup>
              </button>
            )}</For>
            <div class={driveStyles.transferActions}>
              <Show when={localTransfer()} fallback={
                <Show when={!current()} fallback={
                  <>
                    <button type="button" disabled={busy() || !hasRows()} onClick={() => run(refresh)}>
                      <DriveGlyph icon="rotate_right" />{i18n('Drive.RefreshAll')}
                    </button>
                    <button type="button" disabled={busy() || !hasRows()} onClick={() => setExtra('clear')}>
                      <DriveGlyph icon="broom" />{i18n('Drive.ClearRecords')}
                    </button>
                  </>
                }>
                  <button type="button" disabled={busy() || !hasRows()} onClick={() => run(refresh)}>
                    <DriveGlyph icon="rotate_right" />{i18n('Drive.RefreshAll')}
                  </button>
                  <button type="button" disabled={busy() || !hasRows()} onClick={retryAllCloudTasks}>
                    <IconTsx icon="rotate_left" />{i18n('Drive.RetryAll')}
                  </button>
                  <button type="button" disabled={busy() || !hasRows()} onClick={() => setExtra('clear')}>
                    <DriveGlyph icon="delete" />{i18n('Drive.DeleteAll')}
                  </button>
                </Show>
              }>
                <Show when={!current()} fallback={
                  <button type="button" disabled={busy() || !hasRows()} onClick={() => setExtra('clear')}>
                    <DriveGlyph icon="delete" />{i18n('Drive.DeleteAll')}
                  </button>
                }>
                  <button type="button" disabled={busy() || !hasPaused()} onClick={() => controlLocal('resume')}>
                    <DriveGlyph icon="play_outline" />{i18n('Drive.StartAll')}
                  </button>
                  <button type="button" disabled={busy() || !hasRunning()} onClick={() => controlLocal('pause')}>
                    <DriveGlyph icon="pause_outline" />{i18n('Drive.PauseAll')}
                  </button>
                  <button type="button" disabled={busy() || !hasRows()} onClick={() => setExtra('clear')}>
                    <DriveGlyph icon="delete" />{i18n('Drive.DeleteAll')}
                  </button>
                </Show>
              </Show>
            </div>
          </div>
          <Show when={!mobile() && localTransfer() && (showEmpty() || hasRows() && !current())}>
            <strong class={driveStyles.transferSummary} classList={{[driveStyles.transferSpeed]: hasRows()}}>
              <Show when={hasRows()} fallback={i18n(empty())}>
                {formatBytes(localRows().reduce((sum, row) => sum + transferSpeed(row), 0))}/s
              </Show>
            </strong>
          </Show>
          <div class={driveStyles.transferRows} classList={{[driveStyles.localRows]: localTransfer()}} ref={list} onScroll={onListScroll}>
            <Show when={localTransfer() && hasRows()}>
              <div class={driveStyles.transferHeader}>
                <span>{i18n('Drive.FileName')}</span>
                <span>{i18n('Drive.Size')}</span>
                <span>{i18n('Drive.Status')}</span>
              </div>
            </Show>
            <Show when={busy() && !layer() && progress() == null}><LoadingCloud /></Show>
            <Show when={hasRows()} fallback={
              <Show when={mobile() ? showEmpty() : (!localTransfer() && showEmpty())}>
                <Show when={!mobile()}>
                  <strong>{i18n(empty())}</strong>
                </Show>
                <div class={driveStyles.noTasks}>
                  <IconTsx icon="document" />
                  {i18n(empty())}
                </div>
              </Show>
            }>
              <Show when={localTransfer()} fallback={<For each={transferRows()}>{entry => <Entry item={entry} />}</For>}>
                {/* Each poll replaces the records. Keep the controls mounted while the same task advances. */}
                <Index each={transferRows()}>{entry => (
                  <Show when={entry().id || entry()} keyed><TransferRow entry={entry} /></Show>
                )}</Index>
              </Show>
            </Show>
            <Show when={!localTransfer() && loadingMore()}>
              <div class={driveStyles.loadMore} role="status">
                <span class={driveStyles.spinner} aria-hidden="true" />
                <span>{i18n('Loading')}</span>
              </div>
            </Show>
          </div>
        </div>
      </div>
    );
  }

  function Shares() {
    const sections = [
      {key: 'record', icon: 'forward', label: 'Drive.Shares'},
      {key: 'directTraffic', icon: 'direct_link', label: 'Drive.DirectTraffic'},
      {key: 'shareTraffic', icon: 'share_traffic', label: 'Drive.ShareTraffic'}
    ] as const;
    return (
      <div class={driveStyles.transfers}>
        <aside>
          <For each={sections}>{(tab) => (
            <button type="button" disabled={busy()} classList={{[driveStyles.activeTab]: shareSection() === tab.key}}
              onClick={() => {
                clearSelection();
                setShareSection(tab.key);
              }}>
              <DriveGlyph icon={tab.icon} />
              {i18n(tab.label)}
            </button>
          )}</For>
        </aside>
        <Show when={shareSection() === 'record'} fallback={
          <div class={`${driveStyles.transferBody} ${driveStyles.sharesBody}`}>
            <TrafficPanel
              kind={shareSection() === 'directTraffic' ? 'direct' : 'share'}
              call={(args) => client.call(args)}
              onOpenShareLogs={() => {
                clearSelection();
                setShareSection('record');
                void run(refresh);
              }}
              onOpenFileLocation={(item) => void openFileLocation(item)}
              onNotify={(key) => setMessage(key)}
            />
          </div>
        }>
          <div class={`${driveStyles.main} ${driveStyles.sharesMain}`}>
            <div class={driveStyles.sharesHeader}>
              <h3>{i18n('Drive.AllShares')}</h3>
            </div>
            <div class={driveStyles.controls}>
              <div class={driveStyles.tools}>
                <Tool icon="broom" label="Drive.ClearInvalidShares" disabled={!items().length}
                  click={() => start('clearInvalidShares')} />
              </div>
              <Show when={batch()?.length && !editing()}>
                <OverflowBatchBar items={shareBatchActions()} />
              </Show>
              <div class={driveStyles.actions}>
                <IconButton icon="rotate_right" label="Drive.Refresh" click={() => run(refresh)} />
                <IconButton icon="sort_name" label="Drive.Order" click={(event) => menuAt(event, undefined, 'sort')} />
              </div>
            </div>
            <div class={driveStyles.browser} data-layout="list">
              <Show when={busy() && (!layer() || !!anchor()) && progress() == null}><LoadingCloud /></Show>
              <div class={driveStyles.list} ref={list} tabIndex={-1} onScroll={onListScroll}>
                <Show when={visible().length > 0 || busy() || editing()}>
                  <div class={driveStyles.head}>
                    <Show when={batch()?.length} fallback={
                      <>
                        <input type="checkbox" class={driveStyles.check} aria-label={I18n.formatReactive('Drive.All')}
                          data-disabled={!visible().length || undefined}
                          checked={!!batch() && batch().length === visible().length} disabled={busy() || editing() || !visible().length}
                          ref={(el) => createEffect(() => {el.indeterminate = !!batch() && batch().length < visible().length;})}
                          onChange={(event) => setBatch(event.currentTarget.checked ? visible() : undefined)} />
                        <SortKey id={2} label="Drive.FileName" />
                      </>
                    }>
                      <label class={driveStyles.selectAll}>
                        <input type="checkbox" class={driveStyles.check} aria-label={I18n.formatReactive('Drive.All')}
                          data-disabled={!visible().length || undefined}
                          checked={!!batch() && batch().length === visible().length} disabled={busy() || editing() || !visible().length}
                          ref={(el) => createEffect(() => {el.indeterminate = !!batch() && batch().length < visible().length;})}
                          onChange={(event) => setBatch(event.currentTarget.checked ? visible() : undefined)} />
                        <span>{i18n('Drive.Chosen', [String(batch().length)])}</span>
                      </label>
                    </Show>
                    <div class={`${driveStyles.meta} ${driveStyles.shareMeta}`}>
                      <SortKey id={4} label="Drive.ShareFileStatus" />
                      <SortKey id={1} label="Drive.ShareTime" />
                      <SortKey id={3} label="Drive.TrafficStatus" />
                    </div>
                  </div>
                </Show>
                <div class={driveStyles.entries}>
                  <For each={visible()} fallback={
                    <Show when={!busy() && !editing() && (!message() || message() === 'Drive.Submitted' || message() === 'Drive.InvalidSharesCleared')}>
                      <div class={driveStyles.empty}>
                        <IconTsx icon="forward" class={driveStyles.emptyIcon} />
                        {i18n('Drive.ShareEmpty')}
                      </div>
                    </Show>
                  }>{(item) => <Entry item={item} />}</For>
                </div>
                <Show when={loadingMore()}>
                  <div class={driveStyles.loadMore} role="status">
                    <span class={driveStyles.spinner} aria-hidden="true" />
                    <span>{i18n('Loading')}</span>
                  </div>
                </Show>
              </div>
            </div>
          </div>
        </Show>
      </div>
    );
  }

  function Header(props: {item: DriveItem}) {
    const item = props.item;
    return (
      <Row noWrap>
        <Show when={!multiple() && item.thumbnail} fallback={
          <Show when={!multiple() && view() !== 'tasks' && view() !== 'shares'} fallback={
            <Row.Icon icon={multiple() ? 'select' : view() === 'tasks' ? 'clouddownload' : view() === 'shares' ? 'link' : driveIcon(item)} />
          }>
            <Row.Media size="40">
              <div class={driveStyles.headerIconWrap}>
                <FileIcon item={item} />
              </div>
            </Row.Media>
          </Show>
        }>
          <Row.Media size="40">
            <div class={driveStyles.thumbWrap}><img class={driveStyles.thumb} src={item.thumbnail} alt="" /></div>
          </Row.Media>
        </Show>
        <Row.Title><bdi dir="auto">{chosen().map((file) => file.name).join(' · ')}</bdi></Row.Title>
        <Row.Subtitle>
          {multiple() ? i18n('Drive.Chosen', [String(chosen().length)]) : item.folder ? i18n('Drive.Folder') : formatDriveBytes(item.size)}
          {!multiple() && item.updated > 0 && ' · ' + I18n.formatDateTime(item.updated * 1000, {year: 'numeric', month: '2-digit', day: '2-digit'})}
        </Row.Subtitle>
      </Row>
    );
  }

  function LoadingCloud() {
    return (
      <div class={driveStyles.loadingOverlay} role="status" aria-label={I18n.formatReactive('Loading')}>
        <svg class={driveStyles.loadingCloud} viewBox="0 0 48 36" fill="none" aria-hidden="true">
          <path
            class={driveStyles.cloudTrack}
            d="M14.5 29.5h19.5a7.5 7.5 0 0 0 1.2-14.9A10.5 10.5 0 0 0 14.8 12a8.8 8.8 0 0 0-.3 17.5Z"
          />
          <path
            class={driveStyles.cloudArc}
            pathLength="100"
            d="M14.5 29.5h19.5a7.5 7.5 0 0 0 1.2-14.9A10.5 10.5 0 0 0 14.8 12a8.8 8.8 0 0 0-.3 17.5Z"
          />
        </svg>
      </div>
    );
  }

  const notice = (floating = false) => (
    <Show when={floating ? !!message() : (message() || busy() && !qr())}>
      <div role="status" class={driveStyles.notice}
        classList={{[driveStyles.floatingNotice]: floating, [driveStyles.error]: !!message() && !infoKeys.includes(message())}}>
        <Show when={!message() || message() === 'Loading' || message() === 'Drive.Upload' || message() === 'Drive.Checking'}>
          <span class={driveStyles.spinner} aria-hidden="true" />
        </Show>
        <span>
          {message() === 'Drive.ExportTelegram' ? exportNotice() : i18n(message() || 'Loading')} {providerCode() && '(' + providerCode() + ')'} {progress() != null && progress() + '%'}
        </span>
      </div>
    </Show>
  );

  const storage = () => {
    const data = profile();
    const total = Number(data?.total);
    return total > 0 ? {used: Number(data.used || 0), total} : undefined;
  };

  const loginAccount = () => (
    <Section caption={!signedIn() && (client.persistent ? 'Drive.DesktopHint' : 'Drive.Hint')}>
      <Row noWrap>
        <Row.Media size="abitbigger"><img class={driveStyles.logo} src={icon} alt="" /></Row.Media>
        <Row.Title>{i18n('Drive.Guangya')}</Row.Title>
        <Row.Subtitle>{i18n('Drive.Login')}</Row.Subtitle>
      </Row>
      <Show when={!ready() && !busy()}>
        <div class={driveStyles.footer}>
          <Show when={message() === 'Drive.Storage'}>
            <Button danger label="Drive.Forget" click={logout} />
          </Show>
          <Button label="Drive.Refresh" click={initialize} />
        </div>
      </Show>
    </Section>
  );

  const avatarSrc = () => (profile()?.avatar && !avatarFailed()) ? profile().avatar : defaultAvatar;

  const accountHeader = () => (
    <div class={driveStyles.accountCard}>
      <div class={driveStyles.accountProfile}>
        <span class={driveStyles.accountAvatar}>
          <img class={driveStyles.accountAvatarImg} src={avatarSrc()} alt=""
            onError={() => {if(profile()?.avatar) setAvatarFailed(true);}} />
        </span>
        <div class={driveStyles.accountInfo}>
          <div class={driveStyles.accountNameRow}>
            <span class={driveStyles.accountName}>{profile()?.name || i18n('Drive.Guangya')}</span>
            <Show when={profile()?.vip || profile()?.vipExpired}>
              <VipBadge expired={profile()?.vipExpired} />
            </Show>
          </div>
          <div class={driveStyles.accountSub}>
            <Show when={profile()} keyed fallback={i18n('Drive.Provider')}>
              {(data) => (
                <Show when={data.vip} fallback={data.vipExpired ? i18n('Drive.VipExpired') : i18n('Drive.Plan')}>
                  {data.expiry > 0 ? i18n('Drive.VipValidUntil', [formatIsoDate(data.expiry)]) : 'VIP'}
                </Show>
              )}
            </Show>
          </div>
        </div>
      </div>
      <Show when={storage()} keyed>
        {(space) => (
          <div class={driveStyles.accountStorage}>
            <div class={driveStyles.accountStorageRow}>
              <span class={driveStyles.accountStorageNumbers}>
                <strong>{formatBytes(space.used, 1)}</strong>
                <span class={driveStyles.accountStorageSep}> / </span>
                <span>{formatBytes(space.total, 1)}</span>
              </span>
              <span class={driveStyles.accountStoragePct}>{spacePercent(space.used, space.total)}</span>
            </div>
            <progress class={driveStyles.bar} aria-label={I18n.formatReactive('Drive.Space')} value={space.used} max={space.total} />
          </div>
        )}
      </Show>
    </div>
  );

  function triggerTypedUpload(accept?: string) {
    setFabOpen(false);
    if(accept && typedUploadInput) {
      typedUploadInput.accept = accept;
      typedUploadInput.value = '';
      typedUploadInput.click();
    } else if(input) {
      input.click();
    }
  }

  function MobileSearchTrigger() {
    return (
      <div class={driveStyles.mobileSearchRow}>
        <button type="button" class={driveStyles.mobileSearchTrigger} onClick={openMobileSearch}>
          <IconTsx icon="search" />
          <span>{i18n('Drive.Find')}</span>
        </button>
      </div>
    );
  }

  function MobileFullScreenSearch() {
    const searchTypeShortcuts: readonly {key: 'folder' | number, label: LangPackKey, icon: DriveIcon}[] = [
      {key: 'folder', label: 'Drive.Folder', icon: 'folder'},
      {key: 2, label: 'Downloads.Video', icon: 'videocamera'},
      {key: 1, label: 'Downloads.Image', icon: 'image'},
      {key: 3, label: 'Downloads.Audio', icon: 'note'},
      {key: 5, label: 'Downloads.Archive', icon: 'archive_box'},
      {key: 4, label: 'Downloads.Document', icon: 'document'},
      {key: 8, label: 'Drive.Installers', icon: 'devices'},
      {key: -1, label: 'Drive.Other', icon: 'more_h'}
    ];
    return (
      <div ref={searchWrap} class={driveStyles.mobileSearchFull}>
        <div class={driveStyles.mobileSearchFullHead}>
          <form class={driveStyles.search}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              if(!target.closest('button') && target.tagName !== 'INPUT') searchInput?.focus();
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = query().trim();
              if(!trimmed) return;
              window.clearTimeout(searchTimer);
              ++searchSeq;
              recordSearchHistory(trimmed);
              if(view() !== 'search') searchReturnLocation = location();
              setSearchType('all');
              setSearchTotal(undefined);
              setMobileTab('files');
              searchInput?.blur();
              void navigate({...root('search'), query: trimmed});
            }}>
            <IconTsx icon="search" />
            <input ref={(el) => {
              searchInput = el;
              if(!query()) queueMicrotask(() => el?.focus());
            }} type="search" value={query()} placeholder={I18n.formatReactive('Drive.Find')}
              autocomplete="off"
              onCompositionStart={() => {searchComposing = true;}}
              onCompositionEnd={(event) => {
                searchComposing = false;
                const next = event.currentTarget.value;
                setQuery(next);
                scheduleMobileLiveSearch(next);
              }}
              onInput={(event) => {
                const next = event.currentTarget.value;
                setQuery(next);
                if(searchComposing) return;
                scheduleMobileLiveSearch(next);
              }}
              onKeyDown={(event) => {
                if(event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  exitMobileSearch();
                }
              }} />
            <Show when={query().length > 0}>
              <button type="button" class={driveStyles.searchClearBtn} aria-label={I18n.formatReactive('Clear')}
                onClick={() => {
                  setQuery('');
                  scheduleMobileLiveSearch('');
                  searchInput?.focus();
                }}>
                <IconTsx icon="close" />
              </button>
            </Show>
          </form>
          <button type="button" class={driveStyles.mobileSearchCancel} onClick={exitMobileSearch}>
            {i18n('Cancel')}
          </button>
        </div>
        <Show when={query().trim()} fallback={
          <div class={driveStyles.mobileSearchEmptyBody}>
            <div class={driveStyles.mobileSearchSection}>
              <span class={driveStyles.mobileSearchSectionTitle}>{i18n('Drive.Type')}</span>
              <div class={driveStyles.mobileSearchTypeGrid}>
                <For each={searchTypeShortcuts}>{(entry) => (
                  <button type="button" class={driveStyles.mobileSearchTypeTile} onClick={() => {
                    closeSearchDropdown();
                    setQuery('');
                    setMobileTab('files');
                    if(entry.key === 'folder') {
                      void navigate({...root('files'), filters: undefined});
                    } else {
                      void navigate({...root('files'), category: entry.key});
                    }
                  }}>
                    <DriveGlyph icon={entry.icon} />
                    <span>{i18n(entry.label)}</span>
                  </button>
                )}</For>
              </div>
            </div>
            <Show when={searchHistory().length > 0}>
              <div class={driveStyles.mobileSearchSection}>
                <div class={driveStyles.searchHistoryHead}>
                  <span>{i18n('Drive.SearchHistory')}</span>
                  <button type="button" class={driveStyles.searchHistoryClear} onClick={clearSearchHistory}>
                    <DriveGlyph icon="delete" />
                    <span>{i18n('Drive.SearchClear')}</span>
                  </button>
                </div>
                <div class={driveStyles.searchChips}>
                  <For each={searchHistory()}>{(term) => (
                    <RippleElement component="button" type="button" class={driveStyles.searchHistoryChip}
                      onClick={() => {
                        setQuery(term);
                        recordSearchHistory(term);
                        if(view() !== 'search') searchReturnLocation = location();
                        setSearchType('all');
                        setSearchTotal(undefined);
                        setMobileTab('files');
                        void navigate({...root('search'), query: term});
                      }}>
                      <span>{term}</span>
                    </RippleElement>
                  )}</For>
                </div>
              </div>
            </Show>
          </div>
        }>
          <div class={driveStyles.mobileSearchTabs} role="radiogroup" aria-label={I18n.formatReactive('Drive.SearchType')}>
            <For each={searchTypeDefs}>{(entry) => (
              <button type="button" role="radio" class={driveStyles.mobileSearchTab}
                aria-checked={searchType() === entry.key}
                onClick={() => {clearSelection(); setSearchType(entry.key);}}>
                <span>{i18n(entry.label)}</span>
              </button>
            )}</For>
          </div>
          <div class={driveStyles.mobileSearchResultMeta}>
            <span class={driveStyles.mobileSearchCountChip}>
              {isZhUI() ? `${I18n.formatReactive(searchTypeDefs.find((d) => d.key === searchType())?.label || 'Drive.Everything')}（${visible().length}项）` : `${visible().length} items`}
            </span>
            <button type="button" class={driveStyles.mobileSortBtn}
              onClick={(e) => menuAt(e, undefined, 'sort')}>
              <span>{i18n(currentSortLabel())}</span>
              <IconTsx icon="down" />
            </button>
          </div>
          <div class={driveStyles.browser} data-layout="list">
            <Show when={busy() && (!layer() || !!anchor()) && progress() == null}><LoadingCloud /></Show>
            <div class={driveStyles.list} ref={list} tabIndex={-1} onScroll={onListScroll}>
              <div class={driveStyles.entries}>
                <For each={visible()} fallback={
                  <Show when={!busy() && !editing()}>
                    <div class={driveStyles.empty}>
                      <IconTsx icon="search" class={driveStyles.emptyIcon} />
                      {i18n('Drive.SearchNoMatches')}
                    </div>
                  </Show>
                }>{(item) => <Entry item={item} />}</For>
              </div>
              <Show when={loadingMore()}>
                <div class={driveStyles.loadMore} role="status">
                  <span class={driveStyles.spinner} aria-hidden="true" />
                  <span>{i18n('Loading')}</span>
                </div>
              </Show>
            </div>
          </div>
        </Show>
      </div>
    );
  }

  function MobileHome() {
    return (
      <div class={driveStyles.mobileHome}>
        <div class={driveStyles.mobileHomeTitleRow}>
          <h1 class={driveStyles.mobileHomeTitle}>{i18n('Drive.Guangya')}</h1>
        </div>
        <MobileSearchTrigger />
        <div class={driveStyles.mobileCatGrid}>
          <For each={homeCategoryTiles}>{(tile) => (
            <button type="button" class={driveStyles.mobileCatTile} onClick={() => openHomeCategory(tile.category)}>
              <span class={driveStyles.mobileCatIcon}>
                <DriveGlyph icon={tile.icon} />
              </span>
              <span class={driveStyles.mobileCatLabel}>{i18n(tile.label)}</span>
            </button>
          )}</For>
        </div>
        <Show when={quickAccess().length > 0}>
          <section class={driveStyles.mobileCard}>
            <div class={driveStyles.mobileCardHead}>
              <strong>{i18n('Drive.Quick')}</strong>
              <button type="button" class={driveStyles.mobileCardMore} onClick={() => openMobileTab('files')}>
                <span>{i18n('Drive.FileTitle')}</span>
                <IconTsx icon="next" />
              </button>
            </div>
            <div class={driveStyles.mobileQuickGrid}>
              <For each={quickAccess().slice(0, 6)}>{(item) => (
                <button type="button" class={driveStyles.mobileQuickItem} onClick={() => {
                  setMobileTab('files');
                  openQuickAccessFolder(item);
                }}>
                  <FileIcon item={item} />
                  <span>{item.name}</span>
                </button>
              )}</For>
            </div>
          </section>
        </Show>
      </div>
    );
  }

  function MobileMe() {
    const isAndroid = checkAndroidPlatform();
    return (
      <div class={driveStyles.mobileMePage}>
        <div class={driveStyles.mobileMeHeaderRow}>
          <div class={driveStyles.mobileMeProfile}>
            <span class={driveStyles.mobileMeAvatar}>
              <img class={driveStyles.accountAvatarImg} src={avatarSrc()} alt=""
                onError={() => {if(profile()?.avatar) setAvatarFailed(true);}} />
            </span>
            <div class={driveStyles.accountInfo}>
              <div class={driveStyles.accountNameRow}>
                <span class={driveStyles.accountName}>{profile()?.name || i18n('Drive.Guangya')}</span>
                <Show when={profile()?.vip || profile()?.vipExpired}>
                  <VipBadge expired={profile()?.vipExpired} />
                </Show>
              </div>
              <div class={driveStyles.accountSub}>
                <Show when={profile()} keyed fallback={i18n('Drive.Provider')}>
                  {(data) => (
                    <Show when={data.vip} fallback={data.vipExpired ? i18n('Drive.VipExpired') : i18n('Drive.Plan')}>
                      {data.expiry > 0 ? i18n('Drive.VipValidUntil', [formatIsoDate(data.expiry)]) : 'VIP'}
                    </Show>
                  )}
                </Show>
              </div>
            </div>
          </div>
        </div>
        <Show when={storage()} keyed>
          {(space) => (
            <section class={driveStyles.mobileCard}>
              <div class={driveStyles.accountStorageRow}>
                <span class={driveStyles.accountStorageNumbers}>
                  <strong>{formatBytes(space.used, 1)}</strong>
                  <span class={driveStyles.accountStorageSep}> / </span>
                  <span>{formatBytes(space.total, 1)}</span>
                </span>
                <span class={driveStyles.accountStoragePct}>{spacePercent(space.used, space.total)}</span>
              </div>
              <progress class={`${driveStyles.bar} ${driveStyles.mobileStorageBar}`} aria-label={I18n.formatReactive('Drive.Space')} value={space.used} max={space.total} />
            </section>
          )}
        </Show>
        <section class={driveStyles.mobileCard}>
          <div class={driveStyles.mobileMeGrid}>
            <button type="button" class={driveStyles.mobileMeTile} onClick={() => {setShareSection('record'); setMobileTab('files'); void switchView('shares');}}>
              <DriveGlyph icon="forward" />
              <span>{i18n('Drive.Shares')}</span>
            </button>
            <button type="button" class={driveStyles.mobileMeTile} onClick={() => {setMobileTab('files'); void switchView('trash');}}>
              <DriveGlyph icon="delete" />
              <span>{i18n('Drive.Trash')}</span>
            </button>
            <button type="button" class={driveStyles.mobileMeTile} onClick={() => {vaultReturnTab = 'me'; setMobileTab('files'); enterVault();}}>
              <IconTsx icon="lock" />
              <span>{i18n('Drive.Vault')}</span>
            </button>
          </div>
        </section>
        <section class={`${driveStyles.mobileCard} ${driveStyles.mobileMeList}`}>
          <Show when={!isAndroid}>
            <button type="button" class={driveStyles.mobileMeRow} onClick={() => {
              setShareSection('directTraffic');
              setMobileTab('files');
              setLocation(root('shares'));
            }}>
              <DriveGlyph icon="direct_link" />
              <span class={driveStyles.mobileMeRowLabel}>{i18n('Drive.DirectTraffic')}</span>
              <IconTsx icon="next" />
            </button>
            <button type="button" class={driveStyles.mobileMeRow} onClick={() => {
              setShareSection('shareTraffic');
              setMobileTab('files');
              setLocation(root('shares'));
            }}>
              <DriveGlyph icon="share_traffic" />
              <span class={driveStyles.mobileMeRowLabel}>{i18n('Drive.ShareTraffic')}</span>
              <IconTsx icon="next" />
            </button>
          </Show>
          <button type="button" class={driveStyles.mobileMeRow} onClick={() => {setMobileTab('files'); openSettings();}}>
            <IconTsx icon="settings" />
            <span class={driveStyles.mobileMeRowLabel}>{uiText('设置', 'Settings')}</span>
            <IconTsx icon="next" />
          </button>
        </section>
        <Show when={props.onClose}>
          <RippleElement component="button" type="button" class={driveStyles.mobileMeExitBtn} data-mobile-exit="1" onClick={props.onClose}>
            {uiText('返回 tgwebk', 'Back to tgwebk')}
          </RippleElement>
        </Show>
      </div>
    );
  }

  function MobileBottomNav() {
    const items: readonly {key: 'home' | 'files' | 'tasks' | 'me', label: LangPackKey, icon: DriveIcon}[] = [
      {key: 'home', label: 'Drive.GoHome', icon: 'folder'},
      {key: 'files', label: 'Drive.FileTitle', icon: 'folder'},
      {key: 'tasks', label: 'Drive.Transfers', icon: 'down_up'},
      {key: 'me', label: 'Drive.Me', icon: 'user'}
    ];
    return (
      <nav class={driveStyles.mobileBottomNav} aria-label={I18n.formatReactive('Drive.Guangya')}>
        <For each={items}>{(entry) => {
          const activeTab = () => mobileTab() === entry.key;
          return (
            <button type="button" class={driveStyles.mobileBottomBtn}
              classList={{[driveStyles.mobileBottomActive]: activeTab()}}
              aria-pressed={activeTab()}
              aria-label={I18n.formatReactive(entry.label)}
              title={I18n.formatReactive(entry.label)}
              disabled={busy()}
              onClick={() => openMobileTab(entry.key)}>
              <span class={driveStyles.mobileBottomIcon}>
                <Show when={entry.key === 'tasks' && activeCount() > 0}>
                  <span class={driveStyles.transferBadge}>{activeCount()}</span>
                </Show>
                <Show when={entry.key === 'home'} fallback={<DriveGlyph icon={entry.icon} />}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1v-9.5Z" />
                  </svg>
                </Show>
              </span>
            </button>
          );
        }}</For>
      </nav>
    );
  }

  function MobileSelectionBar() {
    const targets = () => expandEntries(batch() || []);
    const single = () => targets().length === 1 ? targets()[0] : undefined;
    const multi = () => targets().length > 1;
    const tile = (icon: DriveIcon, label: LangPackKey | string, click: () => void, opts?: {danger?: boolean, disabled?: boolean, raw?: boolean}) => (
      <button type="button" class={driveStyles.mobileSelTile}
        classList={{[driveStyles.dangerTool]: opts?.danger}}
        disabled={busy() || opts?.disabled}
        onClick={click}>
        <DriveGlyph icon={icon} />
        <span>{opts?.raw ? label : i18n(label as LangPackKey)}</span>
      </button>
    );
    const canPinSingle = () => !!(single() && canQuickAccess(single()) && !isCategory());
    return (
      <div class={driveStyles.mobileSelectionPanelWrap}>
        <div class={driveStyles.mobileSelectionPanel}
          classList={{[driveStyles.mobileSelectionPanelCompact]: view() === 'trash' || view() === 'shares'}}
          role="toolbar" aria-label={I18n.formatReactive('Drive.Chosen', [String(targets().length)])}>
          <Show when={view() === 'trash'}>
            {tile('undo', 'Drive.Restore', () => {setSelected(batch()[0]); start('recycle');})}
            {tile('delete', 'Drive.DeleteForever', () => {setSelected(batch()[0]); start('purge');}, {danger: true})}
          </Show>
          <Show when={view() === 'shares'}>
            {tile('copy', 'Drive.CopyLink', () => copyShareLinks(batch()))}
            {tile('edit', 'Drive.UpdateShare', () => {setSelected(batch()[0]); start('updateShare');}, {disabled: multi()})}
            {tile('delete', 'Drive.Unshare', () => {setSelected(batch()[0]); start('unshare');}, {danger: true})}
          </Show>
          <Show when={regular()}>
            {tile('download', 'Drive.DownloadFile', () => downloadFiles(batch()), {disabled: !targets().some((entry) => !entry.folder)})}
            <Show when={!vaultRoot() && client.persistent}>{tile('forward', 'Drive.ExportTelegram', () => exportToTelegram(batch()))}</Show>
            <Show when={!vaultRoot()}>{tile('forward', 'Drive.Share', () => {setSelected(targets()[0]); start('share');})}</Show>
            {tile('copy_to', 'Drive.CopyTo', () => pick('copy'), {disabled: multi()})}
            {tile('move_to', 'Drive.MoveTo', () => pick('move'))}
            <Show when={!vaultRoot() && !isCategory()}>
              {canPinSingle() && isPinned(single()) ?
                tile('unpin', uiText('取消快捷访问', 'Unpin'), () => {void toggleQuickAccess(single());}, {raw: true}) :
                tile('pin', uiText('添加快捷访问', 'Quick access'), () => {if(single()) void toggleQuickAccess(single());}, {disabled: !canPinSingle(), raw: true})}
            </Show>
            {tile(vaultRoot() ? 'lockoff' : 'lock', vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn', () => {setSelected(targets()[0]); start(vaultRoot() ? 'moveOut' : 'moveIn');})}
            <Show when={!vaultRoot()}>{tile('delete', 'Drive.DeleteLabel', () => {setSelected(targets()[0]); start('delete');}, {danger: true})}</Show>
            {multi() ?
              tile('edit', 'Drive.BatchRename', () => {setSelected(targets()[0]); start('batchRename');}) :
              tile('edit', 'Drive.Rename', () => {setSelected(single()); start('rename');})}
            {tile('info', 'Drive.Details', () => {if(single()) {setSelected(single()); inspect('detail');}}, {disabled: multi()})}
            <Show when={single() && canToggleDirectLink(single())}>
              {tile('direct_link', single().directLink ? uiText('关闭直链', 'Disable link') : uiText('启用直链', 'Direct link'), () => toggleDirectLink(single()), {raw: true})}
            </Show>
          </Show>
        </div>
      </div>
    );
  }

  return (
    <div ref={drive} class={driveStyles.drive} data-mobile={mobile() ? '1' : undefined}>
      <Show when={!signedIn()}>
        <div class={driveStyles.authentication}>
          <Show when={props.onClose}>
            <div class={driveStyles.mobileHeader}>
              <button type="button" class={driveStyles.mobileHeaderBtn} data-mobile-back="1"
                aria-label={I18n.formatReactive('AccDescr.Back')} onClick={props.onClose}>
                <IconTsx icon="left" />
              </button>
              <span class={driveStyles.mobileHeaderTitle}>{i18n('Drive.Guangya')}</span>
            </div>
          </Show>
          {loginAccount()}
          {notice()}
          <Show when={ready() && !signedIn()}>
            <Section>
              <div class={driveStyles.login}>
                <Show when={scanning()} fallback={
                  <>
                    <InputFieldTsx plainText label="Drive.Phone" disabled={busy() || sent()} value={phone()} onRawInput={setPhone} autocomplete="tel" />
                    <Show when={sent()}>
                      <InputFieldTsx plainText label="Drive.Code" disabled={busy()} onRawInput={setCode} autocomplete="one-time-code" />
                    </Show>
                    <Button primary disabled={!(sent() ? code() : phone()).trim()} label={sent() ? 'Drive.Login' : 'Drive.Send'} click={authenticate} />
                    <div class={driveStyles.loginLinks}>
                      <Button label="Drive.Scan" click={startScan} />
                      <Show when={sent()}>
                        <Button label="Cancel" click={() => {setSent(false); setCode('');}} />
                      </Show>
                    </div>
                  </>
                }>
                  <p class={driveStyles.hint}>{i18n('Drive.ScanHint')}</p>
                  {qr()}
                  <div class={driveStyles.loginLinks}>
                    <Button label="Drive.UsePhone" click={stopScan} />
                    <Show when={!qr() && !busy()}>
                      <Button label="Drive.Refresh" click={startScan} />
                    </Show>
                  </div>
                </Show>
              </div>
            </Section>
          </Show>
        </div>
      </Show>
      <Show when={signedIn()}>
        <Show when={mobile()} fallback={
        <div class={driveStyles.workspace} inert={layer() || undefined} onKeyDown={keys} tabIndex={-1}
          onPaste={(event) => {
            const target = event.target as HTMLElement;
            if(target?.closest('input, textarea, [contenteditable]')) return;
            const pasted = event.clipboardData?.getData('text');
            if(pasted && detectClipboardText(pasted)) event.preventDefault();
          }}
          onPointerDown={(event) => {
            if(editing() && !(event.target as HTMLElement).closest('.' + driveStyles.edit)) dismiss();
          }}>
          <Show when={rectangle()}><div class={driveStyles.rectangle} style={rectangle()} /></Show>
          <div class={driveStyles.top}>
            <button type="button" class={driveStyles.brandBtn} title={I18n.formatReactive('Drive.Guangya')}
              onClick={() => view() === 'settings' && switchView('files')}>
              <img src={icon} width="30" height="30" alt={I18n.formatReactive('Drive.Guangya')} />
            </button>
            <Show when={signedIn()}>
              <div ref={searchWrap} class={driveStyles.searchWrap} classList={{[driveStyles.searchOpen]: searchOpen()}}>
                <form class={driveStyles.search}
                  onClick={(event) => {
                    const target = event.target as HTMLElement;
                    if(!target.closest('button') && target.tagName !== 'INPUT') searchInput?.focus();
                  }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const idx = suggestIndex();
                    const listItems = suggestItems();
                    if(searchOpen() && idx >= 0 && listItems[idx]) {
                      openSuggestItem(listItems[idx]);
                      return;
                    }
                    submitSearch(query());
                  }}>
                  <IconTsx icon="search" />
                  <input ref={searchInput} type="search" value={query()} placeholder={I18n.formatReactive('Drive.Find')}
                    autocomplete="off"
                    onFocus={() => {
                      setSearchOpen(true);
                      if(query().trim() && !suggestItems().length && !suggestLoading()) {
                        scheduleLiveSearch(query());
                      }
                    }}
                    onCompositionStart={() => {searchComposing = true;}}
                    onCompositionEnd={(event) => {
                      searchComposing = false;
                      const next = event.currentTarget.value;
                      setQuery(next);
                      setSearchOpen(true);
                      scheduleLiveSearch(next);
                    }}
                    onInput={(event) => {
                      const next = event.currentTarget.value;
                      setQuery(next);
                      if(searchComposing) return;
                      setSearchOpen(true);
                      scheduleLiveSearch(next);
                    }}
                    onKeyDown={(event) => {
                      if(event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        closeSearchDropdown();
                        searchInput?.blur();
                        return;
                      }
                      if(!searchOpen() || !query().trim()) return;
                      const rows = suggestItems();
                      if(event.key === 'ArrowDown' && rows.length) {
                        event.preventDefault();
                        setSuggestIndex((prev) => (prev + 1) % rows.length);
                      } else if(event.key === 'ArrowUp' && rows.length) {
                        event.preventDefault();
                        setSuggestIndex((prev) => prev <= 0 ? rows.length - 1 : prev - 1);
                      }
                    }} />
                  <Show when={query().length > 0}>
                    <button type="button" class={driveStyles.searchClearBtn} aria-label={I18n.formatReactive('Clear')}
                      onClick={() => {
                        setQuery('');
                        scheduleLiveSearch('');
                        setSearchOpen(true);
                        searchInput?.focus();
                      }}>
                      <IconTsx icon="close" />
                    </button>
                  </Show>
                </form>
                <Show when={searchOpen()}>
                  <div class={driveStyles.searchPanel} role="listbox" aria-label={I18n.formatReactive('Drive.Find')}>
                    <Show when={query().trim()} fallback={
                      <div class={driveStyles.searchHistoryBox}>
                        <div class={driveStyles.searchHistoryHead}>
                          <span>{i18n('Drive.SearchHistory')}</span>
                          <Show when={searchHistory().length > 0}>
                            <button type="button" class={driveStyles.searchHistoryClear} onClick={clearSearchHistory}>
                              <DriveGlyph icon="delete" />
                              <span>{i18n('Drive.SearchClear')}</span>
                            </button>
                          </Show>
                        </div>
                        <Show when={searchHistory().length > 0} fallback={
                          <div class={driveStyles.searchEmpty}>{i18n('Drive.SearchNoHistory')}</div>
                        }>
                          <div class={driveStyles.searchChips}>
                            <For each={searchHistory()}>{(term) => (
                              <RippleElement component="button" type="button" class={driveStyles.searchHistoryChip}
                                onClick={() => submitSearch(term)}>
                                <span>{term}</span>
                              </RippleElement>
                            )}</For>
                          </div>
                        </Show>
                      </div>
                    }>
                      <div class={driveStyles.searchSuggestList}>
                        <Show when={!suggestLoading() || suggestItems().length > 0} fallback={
                          <div class={driveStyles.searchEmpty}>
                            <span class={driveStyles.spinner} aria-hidden="true" />
                            <span>{i18n('Loading')}</span>
                          </div>
                        }>
                          <Show when={suggestItems().length > 0} fallback={
                            <div class={driveStyles.searchEmpty}>{i18n('Drive.SearchNoMatches')}</div>
                          }>
                            <For each={suggestItems()}>{(item, index) => (
                              <div role="option" aria-selected={suggestIndex() === index()}
                                class={driveStyles.searchSuggestRow}
                                classList={{[driveStyles.searchSuggestActive]: suggestIndex() === index()}}
                                onMouseEnter={() => setSuggestIndex(index())}
                                onClick={() => openSuggestItem(item)}>
                                <div class={driveStyles.searchSuggestThumb}>
                                  <Show when={item.thumbnail} fallback={<FileIcon item={item} />}>
                                    <img class={driveStyles.thumb} src={item.thumbnail} alt="" loading="lazy" />
                                  </Show>
                                </div>
                                <div class={driveStyles.searchSuggestName} title={item.name}>
                                  <bdi dir="auto"><HighlightText text={item.name} keyword={query()} /></bdi>
                                </div>
                                <button type="button" class={driveStyles.searchSuggestLoc}
                                  title={I18n.formatReactive('Drive.OpenLocation')}
                                  aria-label={I18n.formatReactive('Drive.OpenLocation')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    const trimmed = query().trim();
                                    if(trimmed) recordSearchHistory(trimmed);
                                    closeSearchDropdown();
                                    void openFileLocation(item);
                                  }}>
                                  <DriveGlyph icon="open_folder" />
                                </button>
                              </div>
                            )}</For>
                          </Show>
                        </Show>
                      </div>
                      <button type="button" class={driveStyles.searchFooter} onClick={() => submitSearch(query())}>
                        <span>{i18n('Drive.SearchRecords', [String(suggestTotal() ?? suggestItems().length)])}</span>
                        <span class={driveStyles.searchFooterAction}>
                          <svg class={driveStyles.searchEnterIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="1.5" y="2.5" width="13" height="11" rx="2.5" />
                            <path d="M11 6v2.2a1 1 0 0 1-1 1H5.5m0 0 1.8-1.7M5.5 9.2l1.8 1.7" />
                          </svg>
                          <span>{i18n('Drive.SearchViewAll')}</span>
                        </span>
                      </button>
                    </Show>
                  </div>
                </Show>
              </div>
            </Show>
            <button type="button" class={driveStyles.account} title={profile()?.name || I18n.formatReactive('Drive.Guangya')}
              aria-label={I18n.formatReactive('Drive.Guangya')} disabled={busy()} onClick={(event) => menuAt(event, undefined, 'account')}>
              <img class={driveStyles.accountAvatarImg} src={avatarSrc()} alt=""
                onError={() => {if(profile()?.avatar) setAvatarFailed(true);}} />
            </button>
          </div>
          <nav class={driveStyles.rail}>
            <For each={Object.keys(navigation) as (keyof typeof navigation)[]}>{(key) => {
              const text = () => I18n.formatReactive(key === 'files' ? 'Drive.GoHome' : views[key]);
              return (
                <button type="button" aria-pressed={key === view() || key === 'files' && !!vaultRoot()} title={text()} aria-label={text()} disabled={busy()}
                  onClick={() => {
                    void switchView(key);
                    if(key === 'tasks' && activeCount()) {
                      setDone(false);
                      setTransfer(uploadRows().some(row => row.status === 1) ? 'upload' : 'download');
                    }
                  }}>
                  <Show when={key === 'tasks' && activeCount() > 0}>
                    <span class={driveStyles.transferBadge}>{activeCount()}</span>
                  </Show>
                  <Show when={key === 'files'} fallback={<DriveGlyph icon={navigation[key]} />}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M2 10Q2 8 4 6L10 2Q12 1 14 2L20 6Q22 8 22 10V19Q22 23 18 23H6Q2 23 2 19Z" />
                      <path d="M12 14V18" stroke="var(--surface-color)" stroke-width="2" stroke-linecap="round" />
                    </svg>
                  </Show>
                </button>
              );
            }}</For>
          </nav>
          <Show when={view() !== 'settings'} fallback={
            <DriveSettingsView
              settings={driveSettings()}
              defaultDownloadDir={defaultDownloadDir()}
              desktop={client.persistent}
              onUpdate={updateDriveSettings}
              onChooseTelegramDir={(path, save) => openPicker({op: 'destination', save}, path)}
              onChooseDownloadDir={desktopDownloads?.folder && chooseDownloadDir}
            />
          }>
          <Show when={view() !== 'tasks' && view() !== 'shares'} fallback={view() === 'tasks' ? <Transfers /> : <Shares />}>
          <div class={driveStyles.main}>
            <Show when={regular() && !isSearch()}>
              <div class={driveStyles.chips} role="radiogroup" aria-label={I18n.formatReactive('Drive.Type')}>
                <For each={[0, -2, 2, 1, 3, 4, 8]}>{(key) => (
                  <Chip label={key === -2 ? 'Drive.Latest' : categories[key]} checked={key === (isRecent() ? -2 : location().category || 0)}
                    click={() => key === -2 ? navigate(root('recent')) : navigate({...root(), category: key})} />
                )}</For>
              </div>
            </Show>
            <Show when={!unlocking()} fallback={<VaultEntry />}>
            <Show when={isSearch()} fallback={
            <Show when={inRecentBatch()} fallback={
              <>
                <Show when={atRoot() && quickAccess().length > 0}>
                  <section class={driveStyles.quickAccess} aria-label={I18n.formatReactive('Drive.Quick')}>
                    <div class={driveStyles.quickAccessHead}>
                      <span class={driveStyles.quickAccessTitle}>{i18n('Drive.Quick')}</span>
                      <Show when={quickAccess().length > 6}>
                        <button
                          type="button"
                          class={driveStyles.quickAccessToggle}
                          aria-expanded={quickAccessExpanded()}
                          disabled={busy()}
                          onClick={() => setQuickAccessExpanded((prev) => !prev)}
                        >
                          <span>{i18n(quickAccessExpanded() ? 'Drive.QuickCollapse' : 'Drive.QuickExpand')}</span>
                          <IconTsx icon={quickAccessExpanded() ? 'up' : 'down'} />
                        </button>
                      </Show>
                    </div>
                    <div class={driveStyles.quickAccessGrid} classList={{[driveStyles.quickAccessExpanded]: quickAccessExpanded()}}>
                      <For each={quickAccessExpanded() ? quickAccess() : quickAccess().slice(0, 6)}>{(item) => (
                        <div
                          role="button"
                          tabIndex={0}
                          class={driveStyles.quickAccessItem}
                          data-quick-entry=""
                          title={item.name}
                          aria-label={item.name}
                          onClick={(event) => {
                            if(busy() || editing() || (event.target as HTMLElement).closest('button')) return;
                            openQuickAccessFolder(item);
                          }}
                          onContextMenu={(event) => {
                            if(item.id && !editing()) menuAt(event, item);
                          }}
                          onKeyDown={(event) => {
                            if(event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                              event.preventDefault();
                              openQuickAccessFolder(item);
                            }
                          }}
                        >
                          <FileIcon item={item} />
                          <span class={driveStyles.quickAccessName}>
                            <bdi dir="auto">{item.name}</bdi>
                          </span>
                          <button
                            type="button"
                            class={driveStyles.pinBtn}
                            title={I18n.formatReactive('Drive.Unpin')}
                            aria-label={I18n.formatReactive('Drive.Unpin')}
                            disabled={busy()}
                            onClick={(event) => {
                              event.stopPropagation();
                              void toggleQuickAccess(item);
                            }}
                          >
                            <IconTsx icon="pin" />
                          </button>
                        </div>
                      )}</For>
                    </div>
                  </section>
                </Show>
                <Show when={!isRecent() && !isCategory() && !isTrash()}>
                  <div class={driveStyles.crumbs}>
                    <button type="button" disabled={busy()} onClick={() => navigate(view() === 'shared' ?
                      {...location(), path: [], page: 0} : regular() ? root() : root(view()))}>
                      {i18n(view() === 'files' || vaultRoot() ? 'Drive.FileTitle' : views[view()])}
                    </button>
                    <Show when={vaultRoot()}>
                      <IconTsx icon="next" />
                      <button type="button" disabled={busy()} onClick={() => navigate(home())}>{i18n('Drive.Vault')}</button>
                    </Show>
                    <For each={location().path}>{(part, index) => (
                      <>
                        <IconTsx icon="next" />
                        <button type="button" disabled={busy()} onClick={() => navigate({...location(), path: location().path.slice(0, index() + 1), page: 0})}>
                          {part.name}
                        </button>
                      </>
                    )}</For>
                  </div>
                </Show>
                <div class={driveStyles.controls} classList={{[driveStyles.controlsStandalone]: isRecent() || isCategory() || isTrash()}}>
                  <div class={driveStyles.tools}>
                    <Show when={canCreate() || isRecent() || isCategory()}>
                      <UploadButton />
                    </Show>
                    <Show when={canCreate() && !isCategory()}>
                      <Tool icon="folder_add" label="Drive.New" click={() => start('mkdir')} />
                      <CloudAddButton />
                    </Show>
                    <Show when={isTrash()}>
                      <Tool icon="delete" label="Drive.ClearTrash" disabled={!items().length} click={() => start('clearTrash')} />
                    </Show>
                    <Show when={taskId()}>
                      <Button label="Drive.CheckTask" click={() => inspect('taskStatus')} />
                    </Show>
                  </div>
                  <Show when={batch()?.length && !editing()}>
                    <Show when={regular()} fallback={
                      <div class={driveStyles.batch} role="toolbar" aria-label={I18n.formatReactive('Drive.Chosen', [String(batch().length)])}>
                        <Show when={view() === 'trash'}>
                          <Tool icon="undo" label="Drive.Restore" click={() => {setSelected(batch()[0]); start('recycle');}} />
                          <Tool icon="delete" label="Drive.DeleteForever" danger click={() => {setSelected(batch()[0]); start('purge');}} />
                        </Show>
                        <Show when={view() === 'shares'}>
                          <Show when={!multiple()}>
                            <Tool icon="edit" label="Drive.UpdateShare" click={() => {setSelected(batch()[0]); start('updateShare');}} />
                          </Show>
                          <Tool icon="link" label="Drive.Unshare" danger click={() => {setSelected(batch()[0]); start('unshare');}} />
                        </Show>
                        <Show when={view() === 'shared'}>
                          <Tool icon="download" label="Drive.DownloadFile" disabled={!batch().some((entry) => !entry.folder)}
                            click={() => downloadFiles(batch())} />
                          <Tool icon="folder" label="Drive.RestoreShare" click={() => {setSelected(batch()[0]); start('restoreShare');}} />
                        </Show>
                      </div>
                    }>
                      <Show when={isRecent() && !inRecentBatch()} fallback={
                        <OverflowBatchBar items={regularBatchActions()} fallbackVisible={regularFallbackVisible()} />
                      }>
                        <OverflowBatchBar items={recentBatchActions()} />
                      </Show>
                    </Show>
                  </Show>
                  <div class={driveStyles.actions}>
                    <Show when={vaultRoot()}>
                      <IconButton icon="lock" label="Drive.Lock" click={() => solidBatch(() => {
                        void lock();
                        start('unlock');
                        reloadFilesOnDismiss = true;
                      })} />
                    </Show>
                    <IconButton icon="rotate_right" label="Drive.Refresh" click={() => run(refresh)} />
                    <Show when={sortKeys()}>
                      <IconButton icon="sort_name" label="Drive.Order" click={(event) => menuAt(event, undefined, 'sort')} />
                    </Show>
                    <Show when={canCreate() && !isCategory()}>
                      <IconButton icon="filter" label="Drive.Filter" active={!!location().filters?.length} click={(event) => {
                        setDraft(location().filters || []);
                        menuAt(event, undefined, 'filter');
                      }} />
                    </Show>
                    <Show when={!isRecent() && (regular() || view() === 'shared')}>
                      <div class={driveStyles.modes}>
                        <For each={availableModes()}>{(key) => (
                          <IconButton icon={modes[key][0]} label={modes[key][1]} active={activeMode() === key} click={() => chooseMode(key)} />
                        )}</For>
                      </div>
                    </Show>
                  </div>
                </div>
              </>
            }>
              <div class={driveStyles.recentBar}>
                <div class={driveStyles.crumbs}>
                  <button type="button" disabled={busy()} onClick={() => {clearSelection(); setRecentBatch(undefined);}}>
                    {i18n('Drive.RecentFiles')}
                  </button>
                  <IconTsx icon="next" />
                  <span>{recentActionLabel(recentBatch())}</span>
                </div>
                <Show when={batch()?.length && !editing()}>
                  <OverflowBatchBar items={regularBatchActions()} fallbackVisible={regularFallbackVisible()} />
                </Show>
                <div class={driveStyles.actions}>
                  <IconButton icon="rotate_right" label="Drive.Refresh" click={() => run(refresh)} />
                </div>
              </div>
            </Show>
            }>
              <div class={driveStyles.searchHeader}>
                <div class={driveStyles.searchTitleRow}>
                  <button type="button" class={driveStyles.searchBackBtn} aria-label={I18n.formatReactive('Drive.BackToList')}
                    onClick={exitSearch}>
                    <IconTsx icon="previous" />
                  </button>
                  <div class={driveStyles.searchSummary}>
                    <Show when={!busy() || searchTotal() != null} fallback={i18n('Drive.SearchCounting')}>
                      <span>{i18n('Drive.SearchResultsPrefix')}</span>
                      <strong class={driveStyles.searchCount}>{searchResultCount()}</strong>
                      <span>{i18n('Drive.SearchResultsSuffix')}</span>
                    </Show>
                  </div>
                  <Show when={batch()?.length && !editing()}>
                    <OverflowBatchBar items={regularBatchActions()} fallbackVisible={regularFallbackVisible()} />
                  </Show>
                  <div class={driveStyles.actions}>
                    <IconButton icon="rotate_right" label="Drive.Refresh" click={() => run(refresh)} />
                  </div>
                </div>
                <div class={driveStyles.searchTypeBar} role="radiogroup" aria-label={I18n.formatReactive('Drive.SearchType')}>
                  <span class={driveStyles.searchTypeLabel}>{i18n('Drive.SearchType')}</span>
                  <For each={searchTypeDefs}>{(entry) => {
                    const count = () => entry.key === 'all' ? 0 : searchTypeCounts()[entry.key];
                    return (
                      <button type="button" role="radio" class={driveStyles.searchTypePill}
                        aria-checked={searchType() === entry.key}
                        onClick={() => {
                          clearSelection();
                          setSearchType(entry.key);
                        }}>
                        <span>{i18n(entry.label)}</span>
                        <Show when={count() > 0}>
                          <small>{count()}</small>
                        </Show>
                      </button>
                    );
                  }}</For>
                </div>
              </div>
            </Show>
            <div class={driveStyles.browser} data-layout={layout()}>
              <Show when={busy() && (!layer() || !!anchor()) && progress() == null}><LoadingCloud /></Show>
              <Show when={layout() === 'columns'}>
                <For each={parents()}>{(rows, depth) => (
                  <div class={driveStyles.parent}>
                    <For each={rows}>{(row) => (
                      <button type="button" disabled={busy()} classList={{[driveStyles.picked]: row.id === location().path[depth()]?.id}}
                        onClick={() => {
                          if(row.folder) navigate({...location(), page: 0, path: [...location().path.slice(0, depth()), row]});
                          else if(previewKind(row)) viewFile(row);
                          else {setSelected(row); inspect('detail');}
                        }}>
                        <FileIcon item={row} />
                        <span class={driveStyles.name}>
                          <span class={driveStyles.nameRow}>
                            <span class={driveStyles.nameText}>{row.name}</span>
                            <Show when={isPinned(row)}>
                              <IconTsx icon="pin" class={driveStyles.pinIcon} />
                            </Show>
                          </span>
                        </span>
                        <Show when={row.folder}><IconTsx icon="next" /></Show>
                      </button>
                    )}</For>
                  </div>
                )}</For>
              </Show>
              <div class={driveStyles.list} ref={list} tabIndex={-1} onScroll={onListScroll}
                onContextMenu={(event) => {
                  if(canCreate() && !(event.target as HTMLElement).closest('[data-entry],button,input')) menuAt(event, undefined, 'blank');
                }}
                onPointerDown={beginSelection} onPointerMove={extendSelection} onPointerUp={endSelection} onPointerCancel={endSelection}
                onDragStart={(event) => event.preventDefault()}>
                <Show when={!isCategory() || visible().length > 0 || busy() || editing()}>
                  <div class={driveStyles.head}>
                    <Show when={view() !== 'tasks'} fallback={
                      <Show when={layout() === 'list'} fallback={i18n('Drive.All')}>
                        <SortKey id={0} label="Drive.FileName" />
                      </Show>
                    }>
                      <Show when={batch()?.length || layout() !== 'list'} fallback={
                        <>
                          <input type="checkbox" class={driveStyles.check} aria-label={I18n.formatReactive('Drive.All')}
                            data-disabled={!visible().length || undefined}
                            checked={!!batch() && batch().length === visible().length} disabled={busy() || editing() || !visible().length}
                            ref={(el) => createEffect(() => {el.indeterminate = !!batch() && batch().length < visible().length;})}
                            onChange={(event) => setBatch(event.currentTarget.checked ? visible() : undefined)} />
                          <SortKey id={view() === 'trash' ? 10 : view() === 'shares' ? 2 : 0} label="Drive.FileName" />
                        </>
                      }>
                        <label class={driveStyles.selectAll}>
                          <input type="checkbox" class={driveStyles.check} aria-label={I18n.formatReactive('Drive.All')}
                            data-disabled={!visible().length || undefined}
                            checked={!!batch() && batch().length === visible().length} disabled={busy() || editing() || !visible().length}
                            ref={(el) => createEffect(() => {el.indeterminate = !!batch() && batch().length < visible().length;})}
                            onChange={(event) => setBatch(event.currentTarget.checked ? visible() : undefined)} />
                          <span>{batch()?.length ? i18n('Drive.Chosen', [String(batch().length)]) : i18n('Drive.All')}</span>
                        </label>
                      </Show>
                    </Show>
                    <div class={driveStyles.meta} classList={{[driveStyles.metaCompact]: inRecentBatch(), [driveStyles.trashMeta]: isTrash()}}>
                      <Show when={isTrash()} fallback={
                        <Show when={inRecentBatch()} fallback={
                          <Show when={isRecent()} fallback={
                            <Show when={isSearch()} fallback={
                              <Show when={regular() || view() === 'shared'} fallback={
                                <><span>{i18n('Drive.Size')}</span><span>{i18n('Drive.Kind')}</span><span>{i18n('Drive.Updated')}</span></>
                              }>
                                <Show when={isCategory()} fallback={
                                  <>
                                    <SortKey id={1} label="Drive.Size" />
                                    <SortKey id={4} label="Drive.Kind" />
                                    <SortKey id={3} label="Drive.Updated" />
                                  </>
                                }>
                                  <SortKey id={4} label="Drive.Kind" />
                                  <SortKey id={1} label="Drive.Size" />
                                  <SortKey id={3} label="Drive.Updated" />
                                </Show>
                              </Show>
                            }>
                              <SortKey id={1} label="Drive.Size" />
                              <span>{i18n('Drive.SearchLocation')}</span>
                              <SortKey id={3} label="Drive.Updated" />
                            </Show>
                          }>
                            <span>{i18n('Drive.RecentAction')}</span>
                            <span>{i18n('Drive.Size')}</span>
                            <span>{i18n('Drive.ActionTime')}</span>
                          </Show>
                        }>
                          <span>{i18n('Drive.Size')}</span>
                          <span>{i18n('Drive.Updated')}</span>
                        </Show>
                      }>
                        <SortKey id={11} label="Drive.Retention" />
                        <SortKey id={13} label="Drive.Size" />
                        <SortKey id={14} label="Drive.Kind" />
                        <SortKey id={12} label="Drive.Removed" />
                      </Show>
                    </div>
                  </div>
                </Show>
                <Show when={skipped() > 0}>
                  <div role="status" class={driveStyles.hint}>{i18n('Drive.Skipped', [String(skipped())])}</div>
                </Show>
                <div class={driveStyles.entries}>
                  <Show when={action() === 'mkdir'}>
                    <div class={driveStyles.line}><span /><FileIcon item={{folder: true} as DriveItem} /><InlineEdit /></div>
                  </Show>
                  <Show when={atRoot() && !location().page && !location().filters?.length}>
                    <button type="button" class={driveStyles.line} disabled={busy()} onClick={enterVault}>
                      <span /><FileIcon vault />
                      <span class={driveStyles.name}>{i18n('Drive.Vault')}</span>
                      <div class={driveStyles.meta}><span>–</span><span>{i18n('Drive.Folder')}</span><span>{stamp(vaultUpdated())}</span></div>
                    </button>
                  </Show>
                  <For each={visible()} fallback={
                    <Show when={!busy() && !editing() && (!message() || message() === 'Drive.Submitted')}>
                      <Show when={isCategory()} fallback={
                        <div class={driveStyles.empty}>
                          <IconTsx icon={navigation[view() as keyof typeof navigation] || 'folder'} class={driveStyles.emptyIcon} />
                          {i18n('Drive.Empty')}
                        </div>
                      }>
                        <div class={`${driveStyles.empty} ${driveStyles.emptyCategory}`}>
                          <span class={driveStyles.emptyFolder} aria-hidden="true">
                            <svg viewBox="0 0 64 54" fill="none">
                              <path class={driveStyles.folderBack} d="M6 4h17.5a5 5 0 0 1 3.8 1.7L31 10h27a5 5 0 0 1 5 5v33a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5Z" fill="currentColor" />
                              <path d="M1 19a5 5 0 0 1 5-5h52a5 5 0 0 1 5 5v29a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5V19Z" fill="currentColor" />
                            </svg>
                            <IconTsx icon="upload" />
                          </span>
                          <span>{i18n('Drive.CategoryEmpty')}</span>
                        </div>
                      </Show>
                    </Show>
                  }>{(item) => <Entry item={item} />}</For>
                </div>
                <Show when={loadingMore()}>
                  <div class={driveStyles.loadMore} role="status">
                    <span class={driveStyles.spinner} aria-hidden="true" />
                    <span>{i18n('Loading')}</span>
                  </div>
                </Show>
              </div>
            </div>
            </Show>
          </div>
          </Show>
          </Show>
          <Show when={!layer()}>{notice(true)}</Show>
        </div>
        }>
          <div class={driveStyles.mobileShell} inert={layer() || fabOpen() || undefined}
            onPaste={(event) => {
              const target = event.target as HTMLElement;
              if(target?.closest('input, textarea, [contenteditable]')) return;
              const pasted = event.clipboardData?.getData('text');
              if(pasted && detectClipboardText(pasted)) event.preventDefault();
            }}>
            <input ref={input} type="file" multiple hidden onChange={() => upload(input)} />
            <input ref={(el) => {
              directoryInput = el;
              el.setAttribute('webkitdirectory', '');
            }} type="file" multiple hidden onChange={() => upload(directoryInput)} />
            <input ref={typedUploadInput} type="file" multiple hidden onChange={() => upload(typedUploadInput)} />
            <input ref={btInput} type="file" hidden accept=".torrent" onChange={() => {
              const file = btInput.files?.[0];
              btInput.value = '';
              if(!file) return;
              start('offline', true);
              void inspect('torrent', file);
            }} />
            <Show when={!(mobileSearchActive() || isSearch()) && mobileTab() !== 'home' && mobileTab() !== 'me'}>
            <Show when={mobileTab() === 'files' && (batch()?.length || selectMode()) && !editing() && !unlocking()} fallback={
            <div class={driveStyles.mobileHeader} classList={{
              [driveStyles.mobileHeaderPrimary]: mobileTab() === 'tasks' || (mobileTab() === 'files' && view() === 'files' && !location().path.length && !location().category && !unlocking()),
              [driveStyles.mobileHeaderCentered]: mobileTab() === 'files' && (unlocking() || location().path.length > 0 || isCategory() || isTrash() || view() === 'shares' || view() === 'settings' || !!vaultRoot())
            }}>
              <Show when={!(mobileTab() === 'tasks' || (mobileTab() === 'files' && view() === 'files' && !location().path.length && !location().category && !unlocking()))}>
                <button type="button" class={driveStyles.mobileHeaderBtn} data-mobile-back="1"
                  aria-label={I18n.formatReactive('AccDescr.Back')}
                  onClick={() => {
                    if(!handleMobileBack() && props.onClose) props.onClose();
                  }}>
                  <IconTsx icon="left" />
                </button>
              </Show>
              <span class={driveStyles.mobileHeaderTitle}>
                {mobileTab() === 'tasks' ? i18n('Drive.Transfers') : mobileFilesTitle()}
              </span>
              <div class={driveStyles.mobileHeaderActions}>
                <Show when={mobileTab() === 'tasks'}>
                  <button type="button" class={driveStyles.mobileHeaderBtn}
                    aria-label={I18n.formatReactive('Drive.CloudAdd')}
                    onClick={() => setFabOpen(true)}>
                    <IconTsx icon="add" />
                  </button>
                </Show>
                <Show when={mobileTab() === 'files' && view() !== 'settings' && !unlocking()}>
                  <Show when={isTrash()}>
                    <button type="button" class={driveStyles.mobileHeaderBtn}
                      aria-label={I18n.formatReactive('Drive.ClearTrash')}
                      disabled={!items().length}
                      onClick={() => start('clearTrash')}>
                      <DriveGlyph icon="delete" />
                    </button>
                  </Show>
                  <Show when={view() === 'shares' && shareSection() === 'record' && items().length > 0}>
                    <button type="button" class={driveStyles.mobileHeaderBtn}
                      aria-label={I18n.formatReactive('Drive.ClearInvalidShares')}
                      onClick={() => start('clearInvalidShares')}>
                      <DriveGlyph icon="broom" />
                    </button>
                  </Show>
                  <Show when={(location().path.length > 0 || (atRoot() && mobileListScrolled())) && regular()}>
                    <button type="button" class={driveStyles.mobileHeaderBtn}
                      aria-label={I18n.formatReactive('Search')}
                      onClick={openMobileSearch}>
                      <IconTsx icon="search" />
                    </button>
                  </Show>
                  <Show when={vaultRoot()}>
                    <button type="button" class={driveStyles.mobileHeaderBtn}
                      aria-label={I18n.formatReactive('Drive.Lock')}
                      onClick={() => solidBatch(() => {
                        void lock();
                        start('unlock');
                        reloadFilesOnDismiss = true;
                      })}>
                      <IconTsx icon="lock" />
                    </button>
                  </Show>
                  <Show when={canCreate()}>
                    <button type="button" class={driveStyles.mobileHeaderBtn}
                      aria-label={I18n.formatReactive('Drive.More')}
                      onClick={(e) => menuAt(e, undefined, 'blank')}>
                      <DriveGlyph icon="more_h" />
                    </button>
                  </Show>
                </Show>
              </div>
            </div>
            }>
              <div class={`${driveStyles.mobileHeader} ${driveStyles.mobileSelectHeader}`}>
                <button type="button" class={driveStyles.mobileSelectHeaderBtn} onClick={clearSelection}>
                  {i18n('Cancel')}
                </button>
                <span class={driveStyles.mobileSelectHeaderTitle}>
                  {isZhUI() ? `已选${batch()?.length || 0}个文件` : i18n('Drive.Chosen', [String(batch()?.length || 0)])}
                </span>
                <button type="button" class={driveStyles.mobileSelectHeaderBtn}
                  onClick={() => {
                    const all = visible();
                    if(batch()?.length === all.length && all.length > 0) setBatch(undefined);
                    else if(all.length > 0) setBatch(all);
                  }}>
                  {batch()?.length === visible().length && visible().length > 0 ? uiText('取消全选', 'None') : i18n('Drive.All')}
                </button>
              </div>
            </Show>
            </Show>
            <div class={driveStyles.mobileBody}>
              <Show when={!(mobileSearchActive() || isSearch())} fallback={<MobileFullScreenSearch />}>
              <Show when={mobileTab() === 'home'}>
                <MobileHome />
              </Show>
              <Show when={mobileTab() === 'me'}>
                <MobileMe />
              </Show>
              <Show when={mobileTab() === 'tasks'}>
                <Transfers />
              </Show>
              <Show when={mobileTab() === 'files'}>
                <Show when={view() !== 'settings'} fallback={
                  <DriveSettingsView
                    mobile
                    android={checkAndroidPlatform()}
                    subPage={mobileSettingsPage()}
                    onOpenSubPage={setMobileSettingsPage}
                    accountName={profile()?.name}
                    accountStatus={profile()?.vip ? (profile()?.expiry > 0 ? I18n.formatReactive('Drive.VipValidUntil', [formatIsoDate(profile().expiry)]) : 'VIP') : undefined}
                    onLogout={logout}
                    settings={driveSettings()}
                    defaultDownloadDir={defaultDownloadDir()}
                    desktop={client.persistent}
                    onUpdate={updateDriveSettings}
                    onChooseTelegramDir={(path, save) => openPicker({op: 'destination', save}, path)}
                    onChooseDownloadDir={desktopDownloads?.folder && chooseDownloadDir}
                  />
                }>
                  <Show when={view() !== 'shares' || (shareSection() !== 'record' && !checkAndroidPlatform())} fallback={
                    <div class={`${driveStyles.mobileFilesWrap} ${driveStyles.mobileSharesPage}`}>
                      <div class={driveStyles.mobileShareFilterRow}>
                        <For each={[['all', uiText('全部', 'All')], ['valid', uiText('有效', 'Valid')], ['expired', uiText('已过期', 'Expired')]] as const}>{([key, text]) => (
                          <button type="button" class={driveStyles.mobileFilterPill}
                            classList={{[driveStyles.mobileFilterPillActive]: mobileShareFilter() === key}}
                            onClick={() => {clearSelection(); setMobileShareFilter(key);}}>
                            {text}
                          </button>
                        )}</For>
                      </div>
                      <div class={driveStyles.browser} data-layout="list">
                        <MobilePullIndicator />
                        <Show when={busy() && !pullRefreshing() && (!layer() || !!anchor()) && progress() == null}><LoadingCloud /></Show>
                        <div class={driveStyles.list} ref={bindPullToRefresh} tabIndex={-1} onScroll={onListScroll}>
                          <Show when={visible().length > 0 || busy() || editing()} fallback={
                            <div class={driveStyles.mobileEmptyPlain}>
                              <IconTsx icon="forward" class={driveStyles.emptyIcon} />
                              <span>{i18n('Drive.ShareEmpty')}</span>
                            </div>
                          }>
                            <div class={driveStyles.entries}>
                              <For each={visible()}>{(item) => <Entry item={item} />}</For>
                            </div>
                          </Show>
                        </div>
                      </div>
                    </div>
                  }>
                    <Show when={view() !== 'shares'} fallback={<Shares />}>
                    <div class={driveStyles.mobileFilesWrap} classList={{[driveStyles.mobileSelecting]: !!(batch()?.length || selectMode())}}>
                      <Show when={!unlocking()} fallback={<VaultEntry />}>
                        <Show when={isTrash()}>
                          <div class={driveStyles.mobileTrashBanner}>
                            {isZhUI() ? `回收站文件保存有效期 ${trashRetentionDays()} 天` : `Items are kept for ${trashRetentionDays()} days`}
                          </div>
                        </Show>
                        <Show when={regular() && !isCategory() && location().path.length === 0}>
                          <div class={driveStyles.mobileSearchCollapsible} classList={{[driveStyles.mobileSearchCollapsed]: mobileListScrolled()}}>
                            <MobileSearchTrigger />
                          </div>
                        </Show>
                        <Show when={location().path.length > 0 || vaultRoot()}>
                          <div class={driveStyles.mobileCrumbsBar}>
                            <div class={driveStyles.mobileCrumbs}>
                              <button type="button" disabled={busy()} onClick={() => navigate(vaultRoot() ? home() : root('files'))}>
                                {i18n(vaultRoot() ? 'Drive.Vault' : 'Drive.FileTitle')}
                              </button>
                              <For each={location().path}>{(part, index) => (
                                <>
                                  <IconTsx icon="next" />
                                  <button type="button" disabled={busy()} onClick={() => navigate({...location(), path: location().path.slice(0, index() + 1), page: 0})}>
                                    {part.name}
                                  </button>
                                </>
                              )}</For>
                            </div>
                          </div>
                        </Show>
                        <div class={driveStyles.mobileContentSheet} classList={{[driveStyles.mobileContentFlat]: isCategory() || isTrash()}}>
                          <div class={driveStyles.mobileToolbar}>
                            <Show when={sortKeys()} fallback={<span />}>
                              <button type="button" class={driveStyles.mobileSortBtn}
                                onClick={(e) => menuAt(e, undefined, 'sort')}>
                                <span>{i18n(currentSortLabel())}</span>
                                <IconTsx icon="down" />
                              </button>
                            </Show>
                            <div class={driveStyles.mobileToolbarRight}>
                              <Show when={(canCreate() && !isCategory()) || isTrash()}>
                                <button type="button" class={driveStyles.mobileIconBtn}
                                  classList={{[driveStyles.current]: !!location().filters?.length}}
                                  aria-label={I18n.formatReactive('Drive.Filter')}
                                  onClick={(e) => {setDraft(location().filters || []); menuAt(e, undefined, 'filter');}}>
                                  <DriveGlyph icon="filter" />
                                </button>
                              </Show>
                              <Show when={!isRecent() && (regular() || isTrash() || view() === 'shared')}>
                                <button type="button" class={driveStyles.mobileIconBtn}
                                  aria-label={I18n.formatReactive(activeMode() === 'grid' ? 'Drive.List' : 'Drive.Grid')}
                                  onClick={() => chooseMode(activeMode() === 'grid' ? 'list' : 'grid')}>
                                  <DriveGlyph icon={activeMode() === 'grid' ? 'list' : 'apps'} />
                                </button>
                              </Show>
                            </div>
                          </div>
                          <div class={driveStyles.browser} data-layout={activeMode() === 'grid' ? 'grid' : 'list'}>
                            <MobilePullIndicator />
                            <Show when={busy() && !pullRefreshing() && (!layer() || !!anchor()) && progress() == null}><LoadingCloud /></Show>
                            <div class={driveStyles.list} ref={bindPullToRefresh} tabIndex={-1} onScroll={onListScroll}>
                              <Show when={skipped() > 0}>
                                <div role="status" class={driveStyles.hint}>{i18n('Drive.Skipped', [String(skipped())])}</div>
                              </Show>
                              <div class={driveStyles.entries}>
                                <Show when={action() === 'mkdir'}>
                                  <div class={driveStyles.line}><div class={driveStyles.thumbWrap}><FileIcon item={{folder: true} as DriveItem} /></div><InlineEdit /></div>
                                </Show>
                                <Show when={atRoot() && !location().page && !location().filters?.length}>
                                  <button type="button" class={driveStyles.line} disabled={busy()} onClick={() => {vaultReturnTab = 'files'; enterVault();}}>
                                    <div class={driveStyles.thumbWrap}><FileIcon vault /></div>
                                    <span class={driveStyles.name}>
                                      <span class={driveStyles.nameRow}><span class={driveStyles.nameText}>{i18n('Drive.Vault')}</span></span>
                                      <small class={driveStyles.mobileRowSub}>{i18n(client.isUnlocked() ? 'Drive.VaultOpen' : 'Drive.VaultSubtitle')}</small>
                                    </span>
                                  </button>
                                </Show>
                                <For each={visible()} fallback={
                                  <Show when={!busy() && !editing() && (!message() || message() === 'Drive.Submitted')}>
                                    <Show when={canCreate() && !isCategory() && location().path.length > 0} fallback={
                                      <div class={driveStyles.empty}>
                                        <IconTsx icon={navigation[view() as keyof typeof navigation] || 'folder'} class={driveStyles.emptyIcon} />
                                        {i18n('Drive.Empty')}
                                      </div>
                                    }>
                                      <div class={driveStyles.mobileEmptyFolder}>
                                        <p class={driveStyles.mobileEmptyFolderHint}>{uiText('这里是空的，添加一些文件试试吧~', 'This folder is empty. Add some files!')}</p>
                                        <div class={driveStyles.mobileEmptyFolderActions}>
                                          <button type="button" class={driveStyles.mobileEmptyActionRow} onClick={() => triggerTypedUpload('video/*')}>
                                            <span>{uiText('上传视频', 'Upload video')}</span>
                                            <DriveGlyph icon="videocamera" />
                                          </button>
                                          <button type="button" class={driveStyles.mobileEmptyActionRow} onClick={() => triggerTypedUpload('image/*')}>
                                            <span>{uiText('上传图片', 'Upload image')}</span>
                                            <DriveGlyph icon="image" />
                                          </button>
                                          <button type="button" class={driveStyles.mobileEmptyActionRow} onClick={() => triggerTypedUpload()}>
                                            <span>{uiText('上传文件', 'Upload file')}</span>
                                            <DriveGlyph icon="folder" />
                                          </button>
                                          <button type="button" class={driveStyles.mobileEmptyActionRow} onClick={() => start('mkdir')}>
                                            <span>{i18n('Drive.New')}</span>
                                            <DriveGlyph icon="folder_add" />
                                          </button>
                                        </div>
                                      </div>
                                    </Show>
                                  </Show>
                                }>{(item) => <Entry item={item} />}</For>
                              </div>
                              <Show when={visible().length > 0}>
                                <div class={driveStyles.mobileListFooter}>
                                  {isZhUI() ? `共 ${visible().length} 项` : `${visible().length} items`}
                                  <Show when={storage() && regular() && !vaultRoot() && !isCategory()}>
                                    {'  '}{isZhUI() ?
                                      `云盘剩余可用空间 ${formatDriveBytesText(Math.max(0, storage().total - storage().used))}` :
                                      `${formatDriveBytesText(Math.max(0, storage().total - storage().used))} free`}
                                  </Show>
                                </div>
                              </Show>
                              <Show when={loadingMore()}>
                                <div class={driveStyles.loadMore} role="status">
                                  <span class={driveStyles.spinner} aria-hidden="true" />
                                  <span>{i18n('Loading')}</span>
                                </div>
                              </Show>
                            </div>
                          </div>
                        </div>
                      </Show>
                    </div>
                    </Show>
                  </Show>
                </Show>
              </Show>
              </Show>
            </div>
            <Show when={!isMobileFullscreenSubpage() && (mobileTab() === 'home' || (mobileTab() === 'files' && canCreate())) && !batch()?.length && !selectMode() && !editing()}>
              <button type="button" class={driveStyles.mobileFab}
                aria-label={I18n.formatReactive('Drive.UploadCreate')}
                onClick={() => setFabOpen(true)}>
                <IconTsx icon="add" />
              </button>
            </Show>
            <Show when={batch()?.length && !editing() && !unlocking() && (mobileTab() === 'files' || mobileSearchActive() || isSearch())} fallback={
              <Show when={!isMobileFullscreenSubpage()}>
                <MobileBottomNav />
              </Show>
            }>
              <MobileSelectionBar />
            </Show>
            <Show when={!layer() && !fabOpen()}>{notice(true)}</Show>
          </div>
          <Show when={fabOpen()}>
            <div class={driveStyles.shade} onClick={(e) => e.target === e.currentTarget && setFabOpen(false)}>
              <div class={`${driveStyles.sheet} ${driveStyles.mobileFabSheet}`} role="dialog" aria-modal="true">
                <div class={driveStyles.mobileSheetHandle} aria-hidden="true" />
                <div class={driveStyles.mobileFabGroup}>
                  <span class={driveStyles.mobileFabGroupTitle}>{i18n('Drive.CloudAddTitle')}</span>
                  <button type="button" class={driveStyles.mobileFabRow} onClick={() => {setFabOpen(false); start('offline');}}>
                    <span class={driveStyles.mobileFabRowIcon}><DriveGlyph icon="link" /></span>
                    <span class={driveStyles.mobileFabRowText}>{i18n('Drive.AddLink')}</span>
                    <IconTsx icon="add" />
                  </button>
                  <button type="button" class={driveStyles.mobileFabRow} onClick={() => {setFabOpen(false); btInput?.click();}}>
                    <span class={driveStyles.mobileFabRowIcon}><DriveGlyph icon="cloud" /></span>
                    <span class={driveStyles.mobileFabRowText}>{i18n('Drive.AddBt')}</span>
                    <IconTsx icon="add" />
                  </button>
                </div>
                <div class={driveStyles.mobileFabGroup}>
                  <span class={driveStyles.mobileFabGroupTitle}>{i18n('Drive.UploadCreate')}</span>
                  <div class={driveStyles.mobileFabGrid}>
                    <For each={fabUploadTiles}>{(tile) => (
                      <button type="button" class={driveStyles.mobileFabTile} onClick={() => {
                        if(tile.key === 'mkdir') {
                          setFabOpen(false);
                          setMobileTab('files');
                          if(view() !== 'files' && view() !== 'vault') {
                            void switchView('files').then(() => start('mkdir'));
                          } else {
                            start('mkdir');
                          }
                        } else {
                          triggerTypedUpload(tile.accept);
                        }
                      }}>
                        <span class={driveStyles.mobileFabTileIcon}>
                          <DriveGlyph icon={tile.icon} />
                        </span>
                        <span>{i18n(tile.label)}</span>
                      </button>
                    )}</For>
                  </div>
                </div>
              </div>
            </div>
          </Show>
        </Show>
        <Show when={!layer() && hoverMenu()?.item} keyed>{(item) => {
          const menuKey = hoverMenu().key;
          const rowAction = (fn: () => void) => {
            closeHoverMenu();
            setBatch([item]);
            setSelected(item);
            fn();
          };
          return (
            <div class={`${driveStyles.hoverDropdown} ${driveStyles.floatingHoverDropdown}`}
              role="dialog"
              data-hover-menu=""
              onMouseEnter={clearHoverTimer}
              onMouseLeave={() => scheduleCloseHover(menuKey)}
              ref={(el) => {
                const place = () => {
                  const state = hoverMenu();
                  if(!state?.rect || !drive) return;
                  const w = el.offsetWidth || 164;
                  const h = el.offsetHeight || 240;
                  const maxX = Math.max(6, drive.clientWidth - w - 6);
                  const maxY = Math.max(6, drive.clientHeight - h - 6);
                  const x = Math.max(6, Math.min(state.rect.left, maxX));
                  const below = state.rect.bottom + 6;
                  const above = state.rect.top - h - 6;
                  const y = below <= maxY ? below : above >= 6 ? above : maxY;
                  el.style.left = x + 'px';
                  el.style.top = y + 'px';
                };
                queueMicrotask(place);
                const observer = createWindowResizeObserver(place);
                observer.observe(el);
                observer.observe(drive);
                onCleanup(() => observer.disconnect());
              }}>
              <Show when={canToggleDirectLink(item)}>
                <Menu label={item.directLink ? 'Drive.DisableDirectLink' : 'Drive.EnableDirectLink'} icon="link"
                  click={() => {closeHoverMenu(); toggleDirectLink(item);}} />
              </Show>
              <Show when={canGetDirectLink(item)}>
                <Menu label="Drive.ShortDirectLink" icon="link" click={() => {closeHoverMenu(); copyDirectLink(item, true);}} />
                <Menu label="Drive.LongDirectLink" icon="link" click={() => {closeHoverMenu(); copyDirectLink(item, false);}} />
              </Show>
              <Menu label="Drive.CopyTo" icon="copy" click={() => rowAction(() => pick('copy'))} />
              <Menu label="Drive.MoveTo" icon="forward" click={() => rowAction(() => pick('move'))} />
              <Menu label={vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn'} icon={vaultRoot() ? 'lockoff' : 'lock'}
                click={() => rowAction(() => start(vaultRoot() ? 'moveOut' : 'moveIn'))} />
              <Show when={canQuickAccess(item) && !isCategory()}>
                <Show when={isPinned(item)} fallback={
                  <Menu label="Drive.Pin" icon="pin" click={() => {void toggleQuickAccess(item);}} />
                }>
                  <Menu label="Drive.Unpin" icon="unpin" click={() => {void toggleQuickAccess(item);}} />
                </Show>
              </Show>
              <Menu label="Drive.Rename" icon="edit" click={() => rowAction(() => start('rename'))} />
              <Menu label="Drive.Details" icon="info" click={() => rowAction(() => inspect('detail'))} />
            </div>
          );
        }}</Show>
        <Show when={layer()}>
          <div class={driveStyles.shade} classList={{
            [driveStyles.transparent]: !!anchor(),
            [driveStyles.mobilePopoverShade]: mobile() && extra() === 'blank',
            [driveStyles.mobileFullShade]: mobile() && (action() === 'offline' || action() === 'batchRename')
          }}
            onClick={(event) => event.target === event.currentTarget && dismiss()}>
            <div class={driveStyles.sheet} role="dialog" aria-modal="true"
              classList={{[driveStyles.dropdown]: !!anchor(), [driveStyles.accountMenu]: extra() === 'account',
                [driveStyles.wide]: preview(), [driveStyles.filterPanel]: extra() === 'filter',
                [driveStyles.sortDropdown]: extra() === 'sort',
                [driveStyles.folderPicker]: !!source(),
                [driveStyles.linkTask]: action() === 'offline',
                [driveStyles.mobilePopover]: mobile() && extra() === 'blank',
                [driveStyles.mobileFullSheet]: mobile() && (action() === 'offline' || action() === 'batchRename'),
                [driveStyles.mobilePickerSheet]: mobile() && !!source(),
                [driveStyles.mobileRenameSheet]: mobile() && action() === 'rename',
                [driveStyles.mobileDetailsSheet]: mobile() && regular() && !!info() && !action() && !anchor()}}
              ref={(el) => {
                positionMenu(el);
                createEffect(() => {
                  const form = action();
                  queueMicrotask(() => {
                    if(form) el.querySelector<HTMLInputElement>('textarea, input:not([hidden]):not([aria-hidden=true]):not([type=file])')?.select();
                    else el.querySelector<HTMLElement>('button, .row-clickable')?.focus();
                  });
                });
              }}>
              {!anchor() && notice()}
              <Show when={extra() === 'blank'}>
                <Show when={mobile()} fallback={
                  <>
                    <Menu label="Drive.UploadFiles" icon="upload" click={() => {dismiss(); input.click();}} />
                    <Menu label="Drive.New" icon="folder_add" click={() => start('mkdir')} />
                    <Menu label="Drive.Paste" shortcut="Ctrl+V" icon="attach" disabled={!clipboard()} click={paste} />
                    <hr class={driveStyles.divider} />
                    <Menu label="Drive.Refresh" icon="rotate_right" click={() => run(refresh)} />
                  </>
                }>
                  <Menu label="Drive.Trash" icon="delete" click={() => {dismiss(); setMobileTab('files'); void switchView('trash');}} />
                  <RippleElement component="button" type="button" class={driveStyles.menuEntry}
                    onClick={() => {dismiss(); setSelectMode(true);}}>
                    <span class={driveStyles.menuIcon}><DriveGlyph icon="check" /></span>
                    <span class={driveStyles.menuLabel}>{uiText('选择文件', 'Select files')}</span>
                  </RippleElement>
                  <Menu label="Drive.Refresh" icon="rotate_right" click={() => {dismiss(); void run(refresh);}} />
                </Show>
              </Show>
              <Show when={extra() === 'directLink' && selected()}>
                <Menu label="Drive.ShortDirectLink" icon="link" click={() => copyDirectLink(selected(), true)} />
                <Menu label="Drive.LongDirectLink" icon="link" click={() => copyDirectLink(selected(), false)} />
              </Show>
              <Show when={extra() === 'batchMore' && selected()}>
                <Show when={!multiple()}>
                  <Menu label="Drive.CopyTo" icon="copy" click={() => pick('copy')} />
                </Show>
                <Menu label="Drive.MoveTo" icon="forward" click={() => pick('move')} />
                <Menu label={vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn'} icon={vaultRoot() ? 'lockoff' : 'lock'}
                  click={() => start(vaultRoot() ? 'moveOut' : 'moveIn')} />
                <Show when={!multiple() && canQuickAccess(selected())}>
                  <Show when={isPinned(selected())} fallback={
                    <Menu label="Drive.Pin" icon="pin" click={() => {void toggleQuickAccess(selected());}} />
                  }>
                    <Menu label="Drive.Unpin" icon="unpin" click={() => {void toggleQuickAccess(selected());}} />
                  </Show>
                </Show>
                <Show when={!vaultRoot()}>
                  <Menu danger label="Drive.DeleteLabel" icon="delete" click={() => start('delete')} />
                </Show>
                <Show when={!multiple()} fallback={
                  <Menu label="Drive.BatchRename" icon="edit" click={() => start('batchRename')} />
                }>
                  <Menu label="Drive.Rename" icon="edit" click={() => start('rename')} />
                  <Menu label="Drive.Details" icon="info" click={() => inspect('detail')} />
                </Show>
              </Show>
              <Show when={extra() === 'account'}>
                {accountHeader()}
                <hr class={driveStyles.divider} />
                <div class={driveStyles.accountActions}>
                  <Menu label="Drive.AccountSettings" icon="settings" click={openSettings} />
                  <Menu danger label="Drive.SignOut" icon="logout" click={logout} />
                </div>
              </Show>
              <Show when={extra() === 'clear'}>
                {(() => {
                  const completed = localTransfer() ? done() : !!location().completed;
                  const isCloudCompleted = !localTransfer() && completed;
                  const titleKey: LangPackKey = isCloudCompleted ? 'Drive.ClearRecords' : 'Drive.DeleteAll';
                  const hintKey: LangPackKey = !completed ? 'Drive.DeleteAllHint' :
                    transfer() === 'upload' ? 'Drive.DeleteCompletedUploadsHint' :
                    transfer() === 'download' ? 'Drive.DeleteCompletedDownloadsHint' :
                    'Drive.ClearHint';
                  return (
                    <div>
                      <div class={driveStyles.dialogTitle}>
                        <DriveGlyph icon={isCloudCompleted ? 'broom' : 'delete'} />
                        <h3>{i18n(titleKey)}</h3>
                        <span class={driveStyles.spacer} />
                        <IconButton icon="close" label="Close" click={dismiss} />
                      </div>
                      <p class={driveStyles.hint}>{i18n(hintKey)}</p>
                      <div class={driveStyles.footer}>
                        <Button label="Cancel" click={dismiss} />
                        <Button danger label="Drive.Confirm" click={clearRecords} />
                      </div>
                    </div>
                  );
                })()}
              </Show>
              <Show when={extra() === 'sort'}>
                <Show when={mobile()}>
                  <div class={driveStyles.mobileSheetHandle} aria-hidden="true" />
                  <h3 class={driveStyles.mobileSheetTitle}>{uiText('排序设置', 'Sort by')}</h3>
                </Show>
                <div class={driveStyles.order}>
                  <For each={sortKeys()}>{([id, label]) => {
                    const current = () => location().orderBy === id;
                    return (
                      <RippleElement component="button" type="button" disabled={busy()}
                        classList={{[driveStyles.current]: current()}}
                        onClick={() => sort(id)}>
                        <Show when={mobile()} fallback={
                          <>
                            <span>{i18n(label)}</span>
                            <Show when={current()}>
                              <IconTsx class={driveStyles.orderArrow} icon={location().sortType ? 'arrow_down' : 'arrow_up'} />
                            </Show>
                          </>
                        }>
                          <span class={driveStyles.mobileSortLabel}>
                            <span>{i18n(label)}</span>
                            <Show when={current()}>
                              <IconTsx class={driveStyles.orderArrow} icon={location().sortType ? 'arrow_down' : 'arrow_up'} />
                            </Show>
                          </span>
                          <Show when={current()}>
                            <small class={driveStyles.mobileSortDir}>{sortDirectionLabel(id, location().sortType || 0)}</small>
                          </Show>
                        </Show>
                      </RippleElement>
                    );
                  }}</For>
                </div>
              </Show>
              <Show when={extra() === 'filter'}>
                <Show when={mobile()} fallback={
                  <>
                    <h3><DriveGlyph icon="filter" /> {i18n('Drive.Filters')}</h3>
                    <strong>{i18n('Drive.Type')}</strong>
                    <div class={driveStyles.types}>
                      <For each={[0, ...filters]}>{(key) => (
                        <label>
                          <input class={driveStyles.check} type="checkbox" checked={key ? draft().includes(key) : !draft().length}
                            onChange={(event) => setDraft(!key ? [] : event.currentTarget.checked ?
                              [...draft(), key] : draft().filter((other) => other !== key))} />
                          <span>{i18n(categories[key])}</span>
                        </label>
                      )}</For>
                    </div>
                    <div class={driveStyles.footer}>
                      <RippleElement component="button" type="button" class={driveStyles.filterSecondary}
                        disabled={busy()} onClick={() => setDraft([])}>
                        {i18n('Drive.ResetFilter')}
                      </RippleElement>
                      <span class={driveStyles.spacer} />
                      <RippleElement component="button" type="button" class={driveStyles.filterSecondary}
                        disabled={busy()} onClick={dismiss}>
                        {i18n('Cancel')}
                      </RippleElement>
                      <RippleElement component="button" type="button" class={driveStyles.filterPrimary}
                        disabled={busy()} onClick={() => {
                          const next = {...location(), page: 0, filters: draft()};
                          dismiss();
                          void navigate(next);
                        }}>
                        {i18n('Drive.Confirm')}
                      </RippleElement>
                    </div>
                  </>
                }>
                  <div class={driveStyles.mobileSheetHandle} aria-hidden="true" />
                  <h3 class={driveStyles.mobileSheetTitle}>{uiText('筛选设置', 'Filter')}</h3>
                  <div class={driveStyles.mobileFilterGrid}>
                    <For each={[0, ...mobileFilters]}>{(key) => {
                      const activeFilter = () => key ? draft().includes(key) : !draft().length;
                      return (
                        <button type="button" class={driveStyles.mobileFilterChip}
                          classList={{[driveStyles.mobileFilterChipActive]: activeFilter()}}
                          onClick={() => setDraft(!key ? [] : activeFilter() ?
                            draft().filter((other) => other !== key) : [...draft(), key])}>
                          {i18n(categories[key])}
                        </button>
                      );
                    }}</For>
                  </div>
                  <div class={driveStyles.mobileFilterActions}>
                    <button type="button" class={driveStyles.mobileFilterReset} disabled={busy()} onClick={() => setDraft([])}>
                      {i18n('Drive.ResetFilter')}
                    </button>
                    <button type="button" class={driveStyles.mobileFilterConfirm} disabled={busy()} onClick={() => {
                      const next = {...location(), page: 0, filters: draft()};
                      dismiss();
                      void navigate(next);
                    }}>
                      {i18n('Drive.Confirm')}
                    </button>
                  </div>
                </Show>
              </Show>
              <Show when={source()} keyed>{(pending) => (
                <>
                  <Show when={mobile()} fallback={
                    <div class={driveStyles.dialogTitle}>
                      <RippleElement component="button" type="button" class="btn-icon popup-close"
                        aria-label={I18n.formatReactive('Close')} disabled={busy()} onClick={dismiss}>
                        <IconTsx icon="close" />
                      </RippleElement>
                      <h3>{i18n(pending.op === 'destination' ? 'Drive.TelegramFolder' : labels[pending.op])}</h3>
                      <Show when={pending.op === 'destination' && newFolder() === undefined}>
                        <DownloadButton disabled={busy() || !picker()} onClick={() => setNewFolder('')}>
                          <DriveGlyph icon="folder_add" />{i18n('Drive.New')}
                        </DownloadButton>
                      </Show>
                    </div>
                  }>
                    <div class={driveStyles.mobilePickerHeader}>
                      <button type="button" class={driveStyles.mobileHeaderBtn} aria-label={uiText('返回', 'Back')}
                        disabled={busy()}
                        onClick={() => pickPath().length > 0 ? void run(() => loadPicker(pickPath().slice(0, -1))) : dismiss()}>
                        <IconTsx icon="left" />
                      </button>
                      <h3 class={driveStyles.mobilePickerTitle}>{i18n(pending.op === 'destination' ? 'Drive.TelegramFolder' : labels[pending.op])}</h3>
                      <button type="button" class={driveStyles.mobileHeaderBtn} aria-label={I18n.formatReactive('Close')}
                        disabled={busy()} onClick={dismiss}>
                        <IconTsx icon="close" />
                      </button>
                    </div>
                  </Show>
                  <Show when={newFolder() !== undefined} fallback={
                    pending.op !== 'destination' && !mobile() ? <div class={driveStyles.pickText}>{pending.items.map((item) => item.name).join(' · ')}</div> : undefined
                  }>
                    <div class={driveStyles.inline}>
                      <InputFieldTsx plainText label="Drive.Name" value={newFolder()} disabled={busy()} onRawInput={setNewFolder} />
                      <Button label="Drive.Confirm" disabled={!newFolder()?.trim()} click={createPickerFolder} />
                      <IconButton icon="close" label="Cancel" click={() => setNewFolder(undefined)} />
                    </div>
                  </Show>
                  <Show when={mobile()} fallback={
                    <DriveFolders root={I18n.formatReactive(views[pending.op === 'destination' ? 'files' : home().view])} path={pickPath()} folders={picker()}
                      busy={busy() || newFolder() !== undefined} browse={next => run(() => loadPicker(next))} />
                  }>
                    <div class={driveStyles.mobilePickerList}>
                      <DriveFolders root={I18n.formatReactive(views[pending.op === 'destination' ? 'files' : home().view])} path={pickPath()} folders={picker()}
                        busy={busy() || newFolder() !== undefined} browse={next => run(() => loadPicker(next))} />
                    </div>
                  </Show>
                  <Show when={newFolder() === undefined && (pickPage() || pickNext())}>
                    <div class={driveStyles.pager}>
                      <Button label="Downloads.Previous" disabled={!pickPage()} click={() => run(() => loadPicker(pickPath(), pickPage() - 1))} />
                      <Button label="Downloads.Next" disabled={!pickNext()} click={() => run(() => loadPicker(pickPath(), pickPage() + 1))} />
                    </div>
                  </Show>
                  <Show when={mobile()} fallback={
                    <div class={driveStyles.footer}>
                      <Button label="Cancel" click={dismiss} />
                      <Button primary disabled={!picker() || newFolder() !== undefined} label="Drive.Here" click={finishPick} />
                    </div>
                  }>
                    <div class={driveStyles.mobilePickerFooter}>
                      <button type="button" class={driveStyles.mobileFilterReset}
                        disabled={busy() || !picker() || newFolder() !== undefined}
                        onClick={() => setNewFolder('')}>
                        {i18n('Drive.New')}
                      </button>
                      <button type="button" class={driveStyles.mobileFilterConfirm}
                        disabled={busy() || !picker() || newFolder() !== undefined}
                        onClick={finishPick}>
                        {i18n('Drive.Confirm')}
                      </button>
                    </div>
                  </Show>
                </>
              )}</Show>
              <Show when={!source()}>
                <Show when={link()}><Link text={link()} /></Show>
                <Show when={!selected() && info()} keyed>{(data) => <DriveInfo data={data} />}</Show>
                <Show when={!selected() && !action() && (link() || info())}>
                  <Button label="Close" click={dismiss} />
                </Show>
                <Show when={!extra() && selected()} keyed>
                  {(item) => {
                    const showingDetails = () => regular() && !!info() && !action() && !anchor();
                    const showingPreview = () => preview() && !action() && !anchor();
                    return (
                      <>
                        <div>
                          <Show when={showingDetails()}>
                            <Show when={mobile()} fallback={
                              <div class={driveStyles.dialogTitle}>
                                <IconTsx icon="info" />
                                <h3>{i18n('DocumentViewer.Details')}</h3>
                                <span class={driveStyles.spacer} />
                                <IconButton icon="close" label="Close" click={dismiss} />
                              </div>
                            }>
                              <div class={driveStyles.mobileSheetHandle} aria-hidden="true" />
                              <h3 class={driveStyles.mobileSheetTitle}>{i18n('DocumentViewer.Details')}</h3>
                            </Show>
                            <div class={driveStyles.detailsPreview}>
                              <Show when={item.thumbnail} fallback={<FileIcon item={item} />}>
                                <div class={driveStyles.thumbWrap}><img class={driveStyles.thumb} src={item.thumbnail} alt="" /></div>
                              </Show>
                            </div>
                          </Show>
                          <Show when={!action() && !anchor() && !showingDetails()}>
                            <div class={driveStyles.detailBar}>
                              <Button label="Drive.BackToList" click={dismiss} />
                              <span class={driveStyles.spacer} />
                              <Show when={(regular() || view() === 'shared') && !multiple() && preview() && !item.folder && previewableSiblings().length > 1}>
                                <Button label="Downloads.Previous" disabled={previewableSiblings().indexOf(item) <= 0} click={() => stepPreview(-1)} />
                                <Button label="Downloads.Next" disabled={previewableSiblings().indexOf(item) >= previewableSiblings().length - 1} click={() => stepPreview(1)} />
                              </Show>
                            </div>
                          </Show>
                          <Show when={!anchor() && !showingDetails() && !(mobile() && (action() === 'rename' || action() === 'batchRename'))}><Header item={item} /></Show>
                          <Show when={preview() && !action() && (regular() || view() === 'shared') && !multiple() && !item.folder && previewKind(item)}>
                            <DrivePreview item={item} client={client} share={location().ref} locked={lock} />
                          </Show>
                          <Show when={info()} keyed>{(data) => (
                            <DriveInfo
                              data={{name: showingDetails() ? item.name : data.name, ...data}}
                              kind={showingDetails() ? typeLabel(item) : undefined}
                              location={showingDetails() ? currentPathText() : undefined}
                            />
                          )}</Show>
                          <Show when={!action() && view() === 'shares' && !multiple() && item.url}>
                            <Link text={[item.url, item.code].filter(Boolean).join(' ')} />
                          </Show>
                        </div>
                        <Show when={showingPreview() && !item.folder}>
                          <div class={driveStyles.footer}>
                            <Button label="Drive.DownloadFile" click={() => download(item)} />
                          </div>
                        </Show>
                        <Show when={!action() && !showingDetails() && !showingPreview()}>
                          <div>
                            <Show when={anchor() && (contextMenu() || !regular()) && !multiple() && (regular() || view() === 'shared') && (item.folder || previewKind(item))}>
                              <Menu label="Drive.OpenEntry" icon={item.folder ? 'folder' : driveIcon(item)} click={() => {
                                clearSelection();
                                if(item.folder) open(item);
                                else viewFile(item);
                              }} />
                            </Show>
                            <Show when={view() === 'trash'}>
                              <Menu label="Drive.Restore" icon="undo" click={() => start('recycle')} />
                            </Show>
                            <Show when={view() === 'tasks'}>
                              <Menu label="Drive.CheckTask" icon="info" click={() => inspect('cloudTask')} />
                              <Show when={!location().completed}>
                                <Menu label="Drive.RetryTask" icon="rotate_left" click={() => run(async() => {
                                  await client.call({op: 'retryTask', id: item.id, ids: ids()});
                                  clearSelection();
                                  setMessage('Drive.Submitted');
                                  await load(location());
                                })} />
                              </Show>
                            </Show>
                            <Show when={view() === 'shares' && !multiple()}>
                              <Menu label="Drive.UpdateShare" icon="edit" click={() => start('updateShare')} />
                            </Show>
                            <Show when={(regular() || view() === 'shared') && !multiple() && !item.folder && (!anchor() || contextMenu() || !regular())}>
                              <Menu label="Drive.DownloadFile" icon="download" click={() => download()} />
                            </Show>
                            <Show when={view() === 'shared'}>
                              <Menu label="Drive.ShareSize" icon="info" click={() => inspect('shareSize')} />
                              <Menu label="Drive.RestoreShare" icon="folder" click={() => start('restoreShare')} />
                            </Show>
                            <Show when={regular()}>
                              <Show when={client.persistent && !vaultRoot() && (!anchor() || contextMenu())}>
                                <Menu label="Drive.ExportTelegram" icon="forward" click={() => exportToTelegram(multiple() ? batch() : [item])} />
                              </Show>
                              <Show when={!anchor() || contextMenu()}>
                                <Show when={isCategory() && !multiple() && !item.folder}>
                                  <Menu label="Drive.OpenLocation" icon="folder" click={() => openFileLocation(item)} />
                                </Show>
                                <Show when={!vaultRoot()}>
                                  <Menu label="Drive.Share" icon="forward" click={() => start('share')} />
                                </Show>
                                <Show when={!multiple() && canToggleDirectLink(item)}>
                                  <Menu label={item.directLink ? 'Drive.DisableDirectLink' : 'Drive.EnableDirectLink'}
                                    icon="link" click={() => toggleDirectLink(item)} />
                                </Show>
                                <Show when={!multiple() && canGetDirectLink(item)}>
                                  <Menu label="Drive.ShortDirectLink" icon="link" click={() => copyDirectLink(item, true)} />
                                  <Menu label="Drive.LongDirectLink" icon="link" click={() => copyDirectLink(item, false)} />
                                </Show>
                                <hr class={driveStyles.divider} />
                                <Menu label="Drive.Cut" shortcut="Ctrl+X" icon="edit" click={() => storeSelection('move')} />
                                <Menu label="Drive.CopyEntry" shortcut="Ctrl+C" icon="copy" click={() => storeSelection('copy')} />
                                <Menu label="Drive.Paste" shortcut="Ctrl+V" icon="attach" disabled={!clipboard() || !canCreate()} click={paste} />
                              </Show>
                              <Menu label="Drive.CopyTo" icon="copy" click={() => pick('copy')} />
                              <Menu label="Drive.MoveTo" icon="forward" click={() => pick('move')} />
                              <Menu label={vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn'} icon={vaultRoot() ? 'lockoff' : 'lock'}
                                click={() => start(vaultRoot() ? 'moveOut' : 'moveIn')} />
                              <Show when={!vaultRoot() && !(isCategory() && anchor() && !contextMenu())}>
                                <Show when={!multiple() && canQuickAccess(item)}>
                                  <Show when={isPinned(item)} fallback={
                                    <Menu label="Drive.Pin" icon="pin" click={() => {void toggleQuickAccess(item);}} />
                                  }>
                                    <Menu label="Drive.Unpin" icon="unpin" click={() => {void toggleQuickAccess(item);}} />
                                  </Show>
                                </Show>
                                <Menu danger label="Drive.DeleteLabel" shortcut="Del" icon="delete" click={() => start('delete')} />
                              </Show>
                              <Show when={!multiple()}>
                                <Menu label="Drive.Rename" icon="edit" click={() => start('rename')} />
                                <Show when={!(isCategory() && anchor() && !contextMenu())}>
                                  <hr class={driveStyles.divider} />
                                </Show>
                                <Menu label="Drive.Details" icon="info" click={() => inspect('detail')} />
                              </Show>
                            </Show>
                          </div>
                          <Show when={hasDanger()}>
                            <div>
                              <Show when={view() === 'trash'}>
                                <Menu danger label="Drive.DeleteForever" icon="delete" click={() => start('purge')} />
                              </Show>
                              <Show when={view() === 'tasks'}>
                                <Menu danger label="Drive.DeleteTask" icon="delete" click={() => start('deleteTask')} />
                              </Show>
                              <Show when={view() === 'shares'}>
                                <Menu danger label="Drive.Unshare" icon="link" click={() => start('unshare')} />
                              </Show>
                            </div>
                          </Show>
                        </Show>
                      </>
                    );
                  }}
                </Show>
                <Show when={action()} keyed>
                  {(op) => (
                    <Show when={mobile() && op === 'offline'} fallback={
                    <Show when={mobile() && op === 'batchRename'} fallback={
                    <Show when={mobile() && op === 'rename'} fallback={
                    <div>
                      <div class={driveStyles.dialogTitle}>
                        <h3>{i18n(op === 'offline' ? 'Drive.NewTask' : labels[op])}</h3>
                        <span class={driveStyles.spacer} />
                        <IconButton icon="close" label="Close" click={dismiss} />
                      </div>
                      <div class={driveStyles.form}>
                        <Show when={op === 'moveOut'}><p class={driveStyles.hint}>{i18n('Drive.MoveOutHint')}</p></Show>
                        <Show when={op === 'moveIn'}><p class={driveStyles.hint}>{i18n('Drive.MoveInHint')}</p></Show>
                        <Show when={op === 'purge'}><p class={driveStyles.hint}>{i18n('Drive.PermanentSelection')}</p></Show>
                        <Show when={op === 'deleteTask'}><p class={driveStyles.hint}>{i18n('Drive.DeleteTaskHint')}</p></Show>
                        <Show when={op === 'deleteRecent'}><p class={driveStyles.hint}>{i18n('Drive.ClearRecentHint')}</p></Show>
                        <Show when={op === 'clearInvalidShares'}><p class={driveStyles.hint}>{i18n('Drive.ClearInvalidSharesHint')}</p></Show>
                        <Show when={op === 'unshare'}><p class={driveStyles.hint}>{i18n('Drive.UnshareHint')}</p></Show>
                        <Show when={op === 'clearTrash'}><p class={driveStyles.hint}>{i18n('Drive.Permanent')}</p></Show>
                        <Show when={op === 'import'}><p class={driveStyles.hint}>{i18n('Drive.ImportHint')}</p></Show>
                        <Show when={requiresPassword(op) && !client.isUnlocked()}>
                          <p class={driveStyles.hint}>{i18n('Drive.VaultHint')}</p>
                          <VaultPassword />
                        </Show>
                        <Show when={op === 'batchShare'}><p class={driveStyles.hint}>{i18n('Drive.BatchShareHint', [String(chosen().length)])}</p></Show>
                        <Show when={op === 'share' || op === 'batchShare' || op === 'updateShare'}><ShareSettings /></Show>
                        <Show when={op === 'batchRename'}><BatchRenameSettings /></Show>
                        <Show when={op === 'offline'}>
                          <textarea value={value()} disabled={busy()} placeholder={I18n.formatReactive('Drive.Links')}
                            onInput={(event) => setValue(event.currentTarget.value)} />
                        </Show>
                        <Show when={op in fields && op !== 'offline'}>
                          <InputFieldTsx plainText label={fields[op as keyof typeof fields]} value={value()} disabled={busy()} onRawInput={setValue} />
                        </Show>
                        <Show when={op === 'import'}>
                          <InputFieldTsx plainText label="Drive.Passcode" onRawInput={setCode} disabled={busy()} />
                          <div class={driveStyles.inline}>
                            <Button label="Drive.Summary" disabled={!value().trim()} click={() => inspect('summary')} />
                            <Button label="Drive.Browse" disabled={!value().trim()} click={() => run(async() => {
                              destination = location();
                              await load(root('shared'), {url: value().trim(), code: code()});
                            })} />
                          </div>
                        </Show>
                        <Show when={op === 'offline' && advancedLinks()}>
                          <input ref={torrent} type="file" hidden accept=".torrent" onChange={() => {
                            if(torrent.files.length) inspect('torrent', torrent.files[0]);
                            torrent.value = '';
                          }} />
                          <div class={driveStyles.inline}>
                            <Button label="Drive.Torrent" click={() => torrent.click()} />
                            <Button label="Drive.Resolve" disabled={!value().trim()} click={() => inspect('resolve')} />
                          </div>
                        </Show>

                      </div>
                      <div class={driveStyles.footer}>
                        <Button label="Cancel" click={dismiss} />
                        <Button
                          primary={!(op === 'clearTrash' || op === 'clearInvalidShares' || op === 'delete' || op === 'purge' || op === 'unshare' || op === 'deleteTask' || op === 'deleteRecent')}
                          danger={op === 'clearTrash' || op === 'clearInvalidShares' || op === 'delete' || op === 'purge' || op === 'unshare' || op === 'deleteTask' || op === 'deleteRecent'}
                          disabled={(op in fields && !value().trim()) || (op === 'batchRename' && !batchRenameReady())}
                          label={op === 'offline' ? 'Drive.Confirm' : labels[op]}
                          click={submit}
                        />
                      </div>
                    </div>
                    }>
                      <div class={driveStyles.mobileRenameBody}>
                        <h3 class={driveStyles.mobileSheetTitle}>{i18n('Drive.Rename')}</h3>
                        <input
                          type="text"
                          class={driveStyles.mobileRenameInput}
                          value={value()}
                          disabled={busy()}
                          onInput={(event) => setValue(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if(event.key === 'Enter' && value().trim()) {
                              event.preventDefault();
                              submit();
                            }
                          }}
                        />
                        <div class={driveStyles.mobileFilterActions}>
                          <button type="button" class={driveStyles.mobileFilterReset} disabled={busy()} onClick={dismiss}>
                            {i18n('Cancel')}
                          </button>
                          <button type="button" class={driveStyles.mobileFilterConfirm} disabled={busy() || !value().trim()} onClick={submit}>
                            {i18n('Drive.Confirm')}
                          </button>
                        </div>
                      </div>
                    </Show>
                    }>
                      <div class={driveStyles.mobileOfflinePage}>
                        <div class={`${driveStyles.mobileHeader} ${driveStyles.mobileHeaderCentered}`}>
                          <button type="button" class={driveStyles.mobileHeaderBtn} aria-label={uiText('返回', 'Back')} onClick={dismiss}>
                            <IconTsx icon="left" />
                          </button>
                          <span class={driveStyles.mobileHeaderTitle}>{i18n('Drive.BatchRename')}</span>
                          <div class={driveStyles.mobileHeaderActions} />
                        </div>
                        <div class={driveStyles.mobileSearchTabs} role="tablist">
                          <For each={batchRenameModes}>{(modeKey, idx) => (
                            <button type="button" role="tab" class={driveStyles.mobileSearchTab}
                              aria-selected={renameMode() === idx()}
                              onClick={() => {
                                setRenameMode(idx());
                                setRenameFirst('');
                                setRenameSecond('');
                              }}>
                              <span>{i18n(modeKey)}</span>
                            </button>
                          )}</For>
                        </div>
                        <div class={driveStyles.mobileBatchRenameSheet}>
                          <div class={driveStyles.mobileBatchRenameBody}>
                            <Show when={renameMode() === 0}>
                              <label class={driveStyles.mobileBatchField}>
                                <span>{i18n('Drive.BatchRenamePrefix')}</span>
                                <input type="text" class={driveStyles.mobileRenameInput} value={renameFirst()}
                                  placeholder={I18n.formatReactive('Drive.BatchRenamePrefix')}
                                  disabled={busy()} onInput={(e) => setRenameFirst(e.currentTarget.value)} />
                              </label>
                              <label class={driveStyles.mobileBatchField}>
                                <span>{i18n('Drive.BatchRenameSuffix')}</span>
                                <input type="text" class={driveStyles.mobileRenameInput} value={renameSecond()}
                                  placeholder={I18n.formatReactive('Drive.BatchRenameSuffix')}
                                  disabled={busy()} onInput={(e) => setRenameSecond(e.currentTarget.value)} />
                              </label>
                            </Show>
                            <Show when={renameMode() === 1}>
                              <label class={driveStyles.mobileBatchField}>
                                <span>{i18n('Drive.BatchRenameFind')}</span>
                                <input type="text" class={driveStyles.mobileRenameInput} value={renameFirst()}
                                  placeholder={uiText('输入要替换的文本', 'Text to find')}
                                  disabled={busy()} onInput={(e) => setRenameFirst(e.currentTarget.value)} />
                              </label>
                              <label class={driveStyles.mobileBatchField}>
                                <span>{i18n('Drive.BatchRenameWith')}</span>
                                <input type="text" class={driveStyles.mobileRenameInput} value={renameSecond()}
                                  placeholder={uiText('输入替换后的文本（不填则直接删除）', 'Replacement (empty to remove)')}
                                  disabled={busy()} onInput={(e) => setRenameSecond(e.currentTarget.value)} />
                              </label>
                            </Show>
                            <Show when={renameMode() === 2}>
                              <label class={driveStyles.mobileBatchField}>
                                <span>{i18n('Drive.BatchRenameBase')}</span>
                                <input type="text" class={driveStyles.mobileRenameInput} value={renameFirst()}
                                  placeholder={I18n.formatReactive('Drive.BatchRenameBase')}
                                  disabled={busy()} onInput={(e) => setRenameFirst(e.currentTarget.value)} />
                              </label>
                            </Show>
                            <div class={driveStyles.mobileBatchPreviewList}>
                              <For each={batchRenamePlan()}>{({item, next}) => (
                                <div class={driveStyles.mobileBatchPreviewItem}>
                                  <div class={driveStyles.mobileBatchPreviewIcon}><FileIcon item={item} /></div>
                                  <div class={driveStyles.mobileBatchPreviewNames}>
                                    <span class={driveStyles.mobileBatchPreviewOld}>{item.name}</span>
                                    <Show when={next !== item.name}>
                                      <span class={driveStyles.mobileBatchPreviewNew}>→ {next || '–'}</span>
                                    </Show>
                                  </div>
                                </div>
                              )}</For>
                            </div>
                          </div>
                          <div class={driveStyles.mobileBatchRenameFooter}>
                            <button type="button" class={driveStyles.mobileOfflineSubmit} disabled={busy() || !batchRenameReady()} onClick={submit}>
                              {i18n('Drive.Rename')}
                            </button>
                          </div>
                        </div>
                      </div>
                    </Show>
                    }>
                      <div class={driveStyles.mobileOfflinePage}>
                        <div class={`${driveStyles.mobileHeader} ${driveStyles.mobileHeaderCentered}`}>
                          <button type="button" class={driveStyles.mobileHeaderBtn} aria-label={uiText('返回', 'Back')} onClick={dismiss}>
                            <IconTsx icon="left" />
                          </button>
                          <span class={driveStyles.mobileHeaderTitle}>{i18n('Drive.AddLink')}</span>
                          <div class={driveStyles.mobileHeaderActions} />
                        </div>
                        <div class={driveStyles.mobileOfflineBody}>
                          <div class={driveStyles.mobileOfflineHintBar}>
                            <span>{uiText('云添加任务可在“传输-云添加”中查看', 'View cloud tasks in Transfers → Cloud')}</span>
                            <button type="button" class={driveStyles.mobileOfflineGoBtn} onClick={() => {
                              dismiss();
                              openMobileTab('tasks');
                              setTransfer('cloud');
                            }}>{uiText('去查看', 'View')}</button>
                          </div>
                          <textarea class={driveStyles.mobileOfflineTextarea} value={value()} disabled={busy()}
                            placeholder={I18n.formatReactive('Drive.Links')}
                            onInput={(event) => setValue(event.currentTarget.value)} />
                          <Show when={advancedLinks()}>
                            <input ref={torrent} type="file" hidden accept=".torrent" onChange={() => {
                              if(torrent.files.length) inspect('torrent', torrent.files[0]);
                              torrent.value = '';
                            }} />
                            <div class={driveStyles.inline}>
                              <Button label="Drive.Torrent" click={() => torrent.click()} />
                              <Button label="Drive.Resolve" disabled={!value().trim()} click={() => inspect('resolve')} />
                            </div>
                          </Show>
                          <button type="button" class={driveStyles.mobileOfflineSubmit} disabled={busy() || !value().trim()} onClick={submit}>
                            {uiText('立即添加', 'Add now')}
                          </button>
                        </div>
                      </div>
                    </Show>
                  )}
                </Show>
              </Show>
            </div>
          </div>
        </Show>
      </Show>
    </div>
  );
}
