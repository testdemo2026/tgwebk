import type {DownloadMediaOptions} from '@appManagers/apiFileManager';
import getDownloadMediaDetails from '@appManagers/utils/download/getDownloadMediaDetails';
import type {DownloadPreferences} from '@lib/files/downloadPreferences';
import type {DownloadBlob} from '@lib/appDownloadManager';
import noop from '@helpers/noop';
import makeError from '@helpers/makeError';
import createDownloadAnchor from '@helpers/dom/createDownloadAnchor';

// Limit whole files separately from the worker's per-DC byte budget.
export class DownloadQueue {
  private active = 0;
  private pending: {limit: number, start: () => void}[] = [];

  public async run<T>(limit: number, task: () => Promise<T>) {
    await new Promise<void>((start) => {
      this.pending.push({limit, start});
      this.drain();
    });
    try {
      return await task();
    } finally {
      --this.active;
      this.drain();
    }
  }

  private drain() {
    while(this.pending.length && this.active < this.pending[0].limit) {
      ++this.active;
      this.pending.shift().start();
    }
  }
}

const queue = new DownloadQueue();

async function findFile(directory: FileSystemDirectoryHandle, name: string) {
  try {
    return await directory.getFileHandle(name);
  } catch(error) {
    if(!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
  }
}

// Serialize name allocation across tabs. Never truncate an existing download.
export function newFile(directory: FileSystemDirectoryHandle, fileName: string) {
  return navigator.locks.request('tweb-download-name', async() => {
    const name = fileName.replace(/[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '_').replace(/[. ]+$/, '') || 'download';
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    let candidate = name;
    for(let i = 1; await findFile(directory, candidate); ++i) {
      candidate = base + ' (' + i + ')' + extension;
    }
    return directory.getFileHandle(candidate, {create: true});
  });
}

// create:true reserves an empty entry. A failed or cancelled save must not leave it behind.
async function writeNewFile(directory: FileSystemDirectoryHandle, name: string, write: (target: FileSystemFileHandle) => Promise<unknown>) {
  const target = await newFile(directory, name);
  try {
    await write(target);
  } catch(error) {
    await target.getFile().then(async(file) => {
      if(file.size) return;
      const current = await findFile(directory, target.name);
      if(current && await current.isSameEntry(target)) await directory.removeEntry(target.name);
    }).catch(noop);
    throw error;
  }
}

export function saveParallel(
  options: DownloadMediaOptions,
  prefs: DownloadPreferences,
  fileName: string,
  check: () => void,
  start: (options: DownloadMediaOptions) => DownloadBlob,
  signal?: AbortSignal
) {
  return queue.run(prefs.tasks, async() => {
    check();
    const {cache, destination, threads, partSize} = prefs;
    const parallel = {threads, partSize};
    if(!cache && !destination) return start({...options, parallel});

    const download = (target: FileSystemFileHandle) => {
      check();
      return start({...options, parallel: {...parallel, target, externalCache: !!cache}});
    };
    if(!cache) {
      await writeNewFile(destination, fileName, download);
      return;
    }

    // Only reuse complete raw files in this account's own cache namespace.
    const {fileName: key, downloadOptions: {size}} = getDownloadMediaDetails(options);
    const name = 'tweb-' + prefs.cacheId + '-' + key + '.cache';
    const target = await cache.getFileHandle(name, {create: true});
    const cached = await target.getFile();
    const file = size && cached.size === size ? cached : await download(target);
    check();
    if(!file || (size && file.size !== size)) throw makeError('DOWNLOAD_SIZE_MISMATCH');
    if(destination) {
      await writeNewFile(destination, fileName, async(output) => {
        check();
        await file.stream().pipeTo(await output.createWritable(), {signal});
      });
    } else {
      const url = URL.createObjectURL(file);
      createDownloadAnchor(url, fileName, () => URL.revokeObjectURL(url));
    }
  });
}
