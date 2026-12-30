import type {DownloadMediaOptions} from '@appManagers/apiFileManager';
import getDownloadMediaDetails from '@appManagers/utils/download/getDownloadMediaDetails';
import {desktopDownloads, type DownloadPreferences} from '@lib/files/downloadPreferences';
import type {DownloadBlob} from '@lib/appDownloadManager';
import noop from '@helpers/noop';
import makeError from '@helpers/makeError';
import createDownloadAnchor from '@helpers/dom/createDownloadAnchor';

// Limit whole files separately from the worker's per-DC byte budget.
export class DownloadQueue {
  private active = 0;
  private pending: {limit: number, delay: number, start: () => void, signal?: AbortSignal}[] = [];
  private lastStart = -Infinity;
  private timer: ReturnType<typeof setTimeout>;

  public first(signal: AbortSignal) {
    const index = this.pending.findIndex((entry) => entry.signal === signal);
    if(index < 0) return;
    this.pending.unshift(...this.pending.splice(index, 1));
    this.drain();
  }

  public async run<T>(limit: number, task: () => Promise<T>, delay = 0, signal?: AbortSignal) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        const index = this.pending.indexOf(entry);
        if(index >= 0) this.pending.splice(index, 1);
        reject(makeError('DOWNLOAD_CANCELED'));
        this.drain();
      };
      const entry = {limit, delay, signal, start: () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }};
      if(signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, {once: true});
      this.pending.push(entry);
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
    clearTimeout(this.timer);
    while(this.pending.length && this.active < this.pending[0].limit) {
      const wait = this.lastStart + this.pending[0].delay * 1000 - performance.now();
      if(wait > 0) {
        this.timer = setTimeout(() => this.drain(), wait);
        return;
      }
      this.lastStart = performance.now();
      ++this.active;
      this.pending.shift().start();
    }
  }
}

export const queue = new DownloadQueue();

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
    return target.name;
  } catch(error) {
    await target.getFile().then(async(file) => {
      if(file.size) return;
      const current = await findFile(directory, target.name);
      if(current && await current.isSameEntry(target)) await directory.removeEntry(target.name);
    }).catch(noop);
    throw error;
  }
}

export function matchExtension(name: string, list: string, exclude: boolean) {
  const extensions = list.toLowerCase().split(/[,，\s]+/).map((s) => s.replace(/^\./, '')).filter(Boolean);
  if(!extensions.length) return true;
  const dot = name.lastIndexOf('.');
  return (dot >= 0 && extensions.includes(name.slice(dot + 1).toLowerCase())) !== exclude;
}

// Only correct known, unambiguous formats. Keep unknown containers and executable names untouched.
export function correctExtension(name: string, bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  let ext: string;
  if(head.startsWith('\x89PNG\r\n\x1a\n')) ext = 'png';
  else if(head.startsWith('\xff\xd8\xff')) ext = 'jpg';
  else if(/^GIF8[79]a/.test(head)) ext = 'gif';
  else if(head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') ext = 'webp';
  else if(head.startsWith('%PDF-')) ext = 'pdf';
  else if(head.startsWith('fLaC')) ext = 'flac';
  else if(head.startsWith('ftyp', 4) && /^(isom|mp4[12]|avc1)$/.test(head.slice(8, 12))) ext = 'mp4';
  if(!ext || (ext === 'jpg' && /\.jpeg$/i.test(name)) || (ext === 'mp4' && /\.m4[av]$/i.test(name))) return name;
  return name.replace(/\.[^.]+$/, '') + '.' + ext;
}

export async function sameFile(directory: FileSystemDirectoryHandle, name: string, size: number, path?: string) {
  if(!size) return false;
  if(!directory) return desktopDownloads?.exists(name, size, path);
  const stem = (s: string) => s.replace(/\.[^.]*$/, '').toLowerCase();
  const base = stem(name);
  for await (const handle of directory.values()) {
    if(handle.kind === 'file' && stem(handle.name) === base && (await handle.getFile()).size === size) return true;
  }
  return false;
}

export function saveParallel(
  options: DownloadMediaOptions,
  prefs: DownloadPreferences,
  fileName: string,
  check: () => void,
  start: (options: DownloadMediaOptions) => DownloadBlob,
  signal?: AbortSignal,
  header?: () => Promise<Uint8Array>,
  saved?: (name: string, url?: string) => void | Promise<void>,
  started?: () => void
) {
  return queue.run(prefs.tasks, async() => {
    check();
    started?.();
    const {cache, destination, threads, partSize} = prefs;
    if(prefs.rewrite && header) {
      fileName = correctExtension(fileName, await header());
      check();
    }
    const parallel = {threads, partSize, pool: prefs.pool, outputName: fileName, resume: prefs.resume};
    if(!cache && !destination) return start({...options, parallel});

    const download = (target: FileSystemFileHandle) => {
      check();
      return start({...options, parallel: {...parallel, target, externalCache: !!cache}});
    };
    if(!cache) {
      const actual = await writeNewFile(destination, fileName, download);
      await saved?.(actual);
      return;
    }

    // Only reuse complete raw files in this account's own cache namespace.
    const {fileName: key, downloadOptions: {size, cacheCategory, mimeType}} = getDownloadMediaDetails(options);
    let directory = cache;
    if(import.meta.env.VITE_DESKTOP_VERSION) {
      const group = cacheCategory || (mimeType === 'image/gif' ? 'GIFs' :
        mimeType?.startsWith('image/') ? 'Images' : mimeType?.startsWith('audio/') ? 'Audio' :
        mimeType?.startsWith('video/') ? 'Videos' : 'Documents');
      const root = await cache.getDirectoryHandle('tgwebk', {create: true});
      directory = await root.getDirectoryHandle(group, {create: true});
    }
    const name = 'tweb-' + prefs.cacheId + '-' + key + '.cache';
    const target = await directory.getFileHandle(name, {create: true});
    const cached = await target.getFile();
    const file = size && cached.size === size ? cached : await download(target);
    check();
    if(!file || (size && file.size !== size)) throw makeError('DOWNLOAD_SIZE_MISMATCH');
    if(destination) {
      const actual = await writeNewFile(destination, fileName, async(output) => {
        check();
        await file.stream().pipeTo(await output.createWritable(), {signal});
      });
      await saved?.(actual);
    } else {
      const url = URL.createObjectURL(file);
      try {
        await saved?.(fileName, url);
      } catch(error) {
        URL.revokeObjectURL(url);
        throw error;
      }
      createDownloadAnchor(url, fileName, () => URL.revokeObjectURL(url));
    }
  }, prefs.delay, signal);
}
