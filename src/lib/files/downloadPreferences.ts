import IDBStorage from '@lib/files/idb';
import {MIB} from '@appManagers/utils/download/parallelDownload';

export const tuning = {
  threads: [1, 2, 4, 8, 16],
  tasks: [1, 2, 3, 4],
  partSize: [MIB / 4, MIB / 2, MIB]
};

export type DownloadPreferences = Record<keyof typeof tuning, number> & {
  destination?: FileSystemDirectoryHandle,
  cache?: FileSystemDirectoryHandle,
  cacheId?: string
};

export const defaults: DownloadPreferences = {threads: 4, tasks: 2, partSize: MIB};

const storage = new IDBStorage({name: 'tweb-downloads', version: 1, stores: [{name: 'preferences'}]}, 'preferences');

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
