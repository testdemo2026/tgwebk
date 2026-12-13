import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import createSerializedQueue from '@helpers/createSerializedQueue';
import bytesToHex from '@helpers/bytes/bytesToHex';
import {fileKind} from '@appManagers/utils/messages/exportChat';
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
  size?: number,
  folder?: boolean,
  fileType?: number,
  updated?: number,
  status?: number,
  progress?: number,
  url?: string,
  code?: string
};

// Numeric file types are supplied by Guangya. Search results can omit them.
const typeIcons: Record<number, Icon> = {
  1: 'image', 2: 'videocamera', 3: 'note', 5: 'archive_box', 6: 'stories_caption',
  7: 'fontframe', 8: 'devices', 9: 'clouddownload', 10: 'monospace'
};
const fallbackIcons = {Image: typeIcons[1], Video: typeIcons[2], Audio: typeIcons[3], Archive: typeIcons[5]};
const textPattern = /\.(txt|log|md|rtf|srt|vtt|ass|ssa|lrc|json|csv|xml|js|jsx|mjs|cjs|tsx|css|scss|html|py|java|go|rs|c|cpp|h|sh|ini|toml|conf|cfg|sql|yaml|yml)$/i;

export function driveIcon(item: DriveItem): Icon {
  if(item.folder) return 'folder';
  if(typeIcons[item.fileType]) return typeIcons[item.fileType];
  const name = item.name;
  if(/\.(xlsx?|ods|csv)$/i.test(name)) return 'table';
  if(/\.(pptx?|odp|key)$/i.test(name)) return 'statistics_chart';
  if(/\.(txt|md|rtf|log)$/i.test(name)) return 'text';
  if(/\.(srt|ass|vtt|ssa|lrc)$/i.test(name)) return 'stories_caption';
  if(/\.(ttf|otf|woff2?)$/i.test(name)) return 'fontframe';
  if(/\.(exe|apk|dmg|msi|pkg)$/i.test(name)) return 'devices';
  if(/\.torrent$/i.test(name)) return 'clouddownload';
  if(/\.(js|jsx|mjs|cjs|tsx|py|html|css|scss|java|go|rs|c|cpp|h|json|xml|sh|yaml|yml|toml|sql)$/i.test(name)) return 'monospace';
  const kind = fileKind(name);
  return kind === 'Document' || kind === 'Other' ? 'document' : fallbackIcons[kind];
}

export function previewKind(item: DriveItem) {
  if(item.folder) return;
  if(item.fileType === 1) return 'image';
  if(item.fileType === 2) return 'video';
  if(item.fileType === 3) return 'audio';
  if(/\.pdf$/i.test(item.name)) return 'pdf';
  if(textPattern.test(item.name) || ((item.fileType === 4 || item.fileType === 10) && /\.ts$/i.test(item.name))) return 'text';
  const icon = driveIcon(item);
  if(icon === 'image') return 'image';
  if(icon === 'videocamera') return 'video';
  if(icon === 'note') return 'audio';
}

export type DriveProfile = {name?: string, used?: number, total?: number, vip?: boolean, expiry?: number};
export type DriveView = 'files' | 'search' | 'trash' | 'shares' | 'tasks' | 'vault' | 'shared';
export type DriveAction = 'mkdir' | 'rename' | 'delete' | 'recycle' | 'copy' | 'move' | 'share' | 'unshare' | 'import' | 'offline' |
  'clearTrash' | 'updateShare' | 'restoreShare' | 'unlock' | 'moveIn' | 'moveOut' | 'retryTask' | 'deleteTask';
type Args = {
  op: DriveView | DriveAction | 'status' | 'send' | 'login' | 'logout' | 'profile' | 'upload' | 'download' | 'qrStart' | 'qrPoll' |
    'preview' | 'detail' | 'taskStatus' | 'cloudTask' | 'resolve' | 'torrent' | 'summary' | 'shareSize' | 'lock',
  password?: string, vault?: string, ref?: string, kind?: ReturnType<typeof previewKind>, raw?: boolean, deleteFile?: boolean,
  category?: number, orderBy?: number, sortType?: number, confirm?: boolean, ids?: string[], options?: ShareOptions,
  cursor?: string, completed?: boolean,
  parentId?: string, id?: string, phone?: string, code?: string, name?: string, url?: string,
  page?: number, offset?: number, size?: number, gcid?: string
};
export type DriveResult = DriveProfile & {
  root?: string, ref?: string, taskId?: string, status?: number, progress?: number,
  size?: number, count?: number, created?: number, updated?: number, duration?: number, width?: number, height?: number, hash?: string,
  hidden?: number, skipped?: number, providerCode?: number,
  cursor?: string, interval?: number,
  error?: string, signedIn?: boolean, items?: DriveItem[], url?: string, code?: string, done?: boolean
};
type Invoke = (key: string, args: Args, bytes?: Uint8Array) => Promise<DriveResult>;
const sessions = new WeakMap<object, string>();

// Only a random lookup ID is kept here. The desktop main process encrypts the
// provider session separately. A Telegram account can change its slot on logout.
function desktopKey(user: PeerId) {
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
  const lock = () => {
    if(!vault) return;
    const ref = vault;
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
    const result = await invoke(key, vault && args.op !== 'logout' ? {...args, vault} : args, bytes);
    if(args.op === 'unlock' && result.ref) {
      vault = result.ref;
      if(!active() || isSessionLeaving(session) || user !== rootScope.myId) lock();
    }
    check();
    if(before && before !== vault) throw new Error('Locked');
    if(result.error) throw Object.assign(new Error(result.error), {providerCode: result.providerCode});
    return result;
  }

  // Guangya GCID is SHA-1 over the ordered binary SHA-1 digests of the file blocks.
  async function upload(file: File, parentId: string, progress: (checking: boolean, percent: number) => void) {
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
        checkUpload();
        const bytes = await file.slice(i, i + block).arrayBuffer();
        hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)), i / block * 20);
        progress(true, Math.floor((i + bytes.byteLength) / size * 100));
      }
      gcid = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-1', hashes)), '', true);
    }
    for(let offset = 0; offset < size; offset += partSize) {
      checkUpload();
      progress(false, Math.floor(offset / size * 100));
      const bytes = new Uint8Array(await file.slice(offset, offset + partSize).arrayBuffer());
      checkUpload();
      const result = await call({op: 'upload', name, parentId, size, gcid, offset}, bytes);
      if(result.done) return;
    }
    throw new Error('Pending');
  }

  return {call, upload, lock, persistent: !!desktop && !!user};
}
