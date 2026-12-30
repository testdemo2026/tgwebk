import {uploadDefaults, type UploadSettings} from '@appManagers/utils/upload/uploadQueue';
import {legacyUploadOptions, sendOrder, type SendOrder} from '@lib/files/exportSettings';
import {driveSettingsFor} from '@lib/files/driveSettings';
import {downloadModeKey} from '@lib/files/downloadMode';
import IDBStorage from '@lib/files/idb';
import {MIB} from '@appManagers/utils/download/parallelDownload';

export const tuning = {
  uploadFiles: [1, 2, 3, 4, 6, 8],
  uploadThreads: [1, 2, 4, 8, 12, 16, 24, 32],
  uploadPool: [1, 2, 3, 4, 6, 8],
  uploadRate: [0, 1, 2, 4, 8, 16, 32],
  uploadRetries: [0, 1, 2, 3, 5],
  threads: [1, 2, 4, 8, 16],
  tasks: [1, 2, 3, 4, 8],
  pool: [1, 2, 4, 8, 16],
  delay: [0, 1, 2, 5, 10, 30],
  partSize: [MIB / 4, MIB / 2, MIB]
};

export type DownloadPreferences = UploadSettings & Record<keyof typeof tuning, number> & {
  uploadMedia: boolean,
  uploadOrder: SendOrder,
  uploadCaption: boolean,
  uploadPoster: boolean,
  destination?: FileSystemDirectoryHandle,
  cache?: FileSystemDirectoryHandle,
  cacheId?: string,
  destinationPath?: string,
  cachePath?: string,
  resume: boolean,
  skipSame: boolean,
  newestFirst: boolean,
  group: boolean,
  rewrite: boolean,
  prefix: boolean,
  extensions: string,
  exclude: boolean
};

// Only pass numeric limits and flags across the worker boundary, never folder handles.
export function uploadSettings({fastUpload, uploadFiles, uploadThreads, uploadPool, uploadRate, uploadRetries}: UploadSettings): UploadSettings {
  return {fastUpload, uploadFiles, uploadThreads, uploadPool, uploadRate, uploadRetries};
}

export const uploadOptionDefaults = {...uploadDefaults, uploadMedia: true, uploadOrder: 'completion' as SendOrder, uploadCaption: false, uploadPoster: true};
export const downloadOptionDefaults = {
  threads: 4, tasks: 2, partSize: MIB, pool: 8, delay: 0,
  resume: true, skipSame: false, newestFirst: false, group: false, rewrite: false, prefix: true, extensions: '', exclude: false
};

export const defaults: DownloadPreferences = {...uploadOptionDefaults, ...downloadOptionDefaults};

export type DownloadPaths = {destination: string, cache: string};

export const desktopDownloads = (window as Window & {
  desktopDownloads?: {
    paths(): Promise<DownloadPaths>,
    saved(key: string): Promise<{name: string, size: number} | null>,
    show(name: string, size: number, directory: string, open: boolean): Promise<boolean>,
    selected(name: string): Promise<string | undefined>,
    folder(account: string, dir: string, mode: 'change' | 'once' | 'default'): Promise<string | undefined>,
    cacheFolder?(dir: string, mode: 'change' | 'reset' | 'get'): Promise<string | undefined>,
    target(key: string, dir: string): Promise<void>,
    exists(name: string, size: number, dir?: string): Promise<boolean>,
    saveStream?(url: string, fileName: string, directory?: string, key?: string): Promise<{name: string, size: number}>
  }
}).desktopDownloads;

export function formatFolderPath(raw?: string, chinese = false) {
  if(!raw || !raw.startsWith('content://')) return raw;
  const match = raw.match(/\/tree\/([^/?#]+)/);
  if(!match) return raw;
  try {
    const decoded = decodeURIComponent(match[1]);
    const colon = decoded.indexOf(':');
    if(colon >= 0) {
      const volume = decoded.slice(0, colon);
      const rel = decoded.slice(colon + 1).replace(/^\/+/, '');
      const root = volume === 'primary' ? (chinese ? '内部存储' : 'Internal Storage') : volume;
      return rel ? `${root}/${rel}` : root;
    }
    return decoded;
  } catch{
    return raw;
  }
}

// The two settings screens share a per-account path. A download only
// borrows its selection, including when a missing default needs a fallback.
export async function desktopDirectory(user: PeerId, change = false) {
  const {loadSettings, saveSettings} = driveSettingsFor(user);
  const {downloadDir, useDefaultDownloadDir} = loadSettings();
  const dir = await desktopDownloads.folder(downloadModeKey(user), downloadDir,
    change ? 'change' : useDefaultDownloadDir ? 'default' : 'once');
  if(dir && change) saveSettings({downloadDir: dir});
  return dir;
}

const storage = new IDBStorage({name: 'tweb-downloads', version: 1, stores: [{name: 'preferences'}]}, 'preferences');

export const downloadHistory = {
  read: <T>(key: string) => storage.get<T[]>(key),
  write: (key: string, rows: unknown[]) => rows.length ? storage.save(key, rows) : storage.delete(key)
};

export async function readPreferences(user: PeerId) {
  const prefs = {...defaults, ...legacyUploadOptions(user), ...await storage.get<DownloadPreferences>(String(user))};
  prefs.uploadOrder = sendOrder({order: prefs.uploadOrder});
  if(desktopDownloads?.folder && prefs.destination) {
    const settings = driveSettingsFor(user);
    if(prefs.destinationPath && !settings.loadSettings().downloadDir) {
      settings.saveSettings({downloadDir: prefs.destinationPath});
    }
    // Native desktop saves use one path for ordinary and parallel transfers.
    delete prefs.destination;
    delete prefs.destinationPath;
  }
  for(const key of Object.keys(tuning) as (keyof typeof tuning)[]) {
    if(!tuning[key].includes(prefs[key])) prefs[key] = defaults[key];
  }
  return prefs;
}

export function savePreferences(user: PeerId, prefs: DownloadPreferences) {
  return storage.save(String(user), prefs);
}

export const pickDirectory = (window as Window & {
  showDirectoryPicker?: (options: {mode: 'readwrite', id: string}) => Promise<FileSystemDirectoryHandle>
}).showDirectoryPicker?.bind(window);

export async function chooseFolder(key: keyof DownloadPaths) {
  const handle = await pickDirectory({mode: 'readwrite', id: key});
  const path = await desktopDownloads?.selected(handle.name);
  return key === 'cache' ? {cache: handle, cachePath: path, cacheId: crypto.randomUUID()} :
    {destination: handle, destinationPath: path};
}

export async function requestAccess(prefs: DownloadPreferences) {
  for(const directory of [prefs.destination, prefs.cache]) {
    if(!directory) continue;
    const handle = directory as FileSystemDirectoryHandle & {
      requestPermission(options: {mode: 'readwrite'}): Promise<PermissionState>
    };
    if(await handle.requestPermission({mode: 'readwrite'}) !== 'granted') {
      throw new DOMException('Directory permission denied', 'NotAllowedError');
    }
  }
}
