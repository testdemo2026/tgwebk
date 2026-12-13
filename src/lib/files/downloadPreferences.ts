import IDBStorage from '@lib/files/idb';
import {MIB} from '@appManagers/utils/download/parallelDownload';

export const tuning = {
  threads: [1, 2, 4, 8, 16],
  tasks: [1, 2, 3, 4, 8],
  pool: [1, 2, 4, 8, 16],
  delay: [0, 1, 2, 5, 10, 30],
  partSize: [MIB / 4, MIB / 2, MIB]
};

export type DownloadPreferences = Record<keyof typeof tuning, number> & {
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

export const defaults: DownloadPreferences = {
  threads: 4, tasks: 2, partSize: MIB, pool: 8, delay: 0,
  resume: true, skipSame: false, newestFirst: false, group: false, rewrite: false, prefix: true, extensions: '', exclude: false
};

export type DownloadPaths = {destination: string, cache: string};

export const desktopDownloads = (window as Window & {
  desktopDownloads?: {
    paths(): Promise<DownloadPaths>,
    saved(key: string): Promise<{name: string, size: number}>,
    show(name: string, size: number, directory: string, open: boolean): Promise<boolean>,
    selected(name: string): Promise<string | undefined>,
    exists(name: string, size: number): Promise<boolean>
  }
}).desktopDownloads;

const storage = new IDBStorage({name: 'tweb-downloads', version: 1, stores: [{name: 'preferences'}]}, 'preferences');

export const downloadHistory = {
  read: <T>(key: string) => storage.get<T[]>(key),
  write: (key: string, rows: unknown[]) => rows.length ? storage.save(key, rows) : storage.delete(key)
};

export async function readPreferences(user: PeerId) {
  const prefs = {...defaults, ...await storage.get<DownloadPreferences>(String(user))};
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
