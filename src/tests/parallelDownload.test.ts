import {webcrypto} from 'node:crypto';
import type {Document} from '@layer';
import {describe, expect, it, vi} from 'vitest';
import deferredPromise from '@helpers/cancellablePromise';
import pause from '@helpers/schedulers/pause';
import readBlobAsUint8Array from '@helpers/blob/readBlobAsUint8Array';
import {MIB, parallelism} from '@appManagers/utils/download/parallelDownload';
import {defaults as prefs} from '@lib/files/downloadPreferences';
import {DownloadQueue, newFile, saveParallel, matchExtension, sameFile, correctExtension} from '@lib/files/saveParallel';
import makeDownloadingFileManager from '@/tests/helpers/downloadingFileManager';
import type {MyUploadFile} from '@appManagers/apiFileManager';
import noop from '@helpers/noop';

const media = {
  _: 'document', id: '91', dc_id: 2, file_name: 'song.mp3', size: 5 * MIB + 3,
  mime_type: 'audio/mpeg', file_reference: new Uint8Array([1]), access_hash: '2'
} as Document.document;

function transfer(target?: FileSystemFileHandle, size = media.size) {
  const source = {...media, size};
  const requests: {offset: number, limit: number, part: ReturnType<typeof deferredPromise<MyUploadFile>>}[] = [];
  const manager = makeDownloadingFileManager({
    appDocsManager: {getDoc: () => source},
    requestFilePart({offset, limit}: {offset: number, limit: number}) {
      const part = deferredPromise<MyUploadFile>();
      requests.push({offset, limit, part});
      return part;
    }
  });
  const result = manager.downloadMedia({
    media: source, downloadId: target && 'directory', parallel: {...prefs, target}
  });
  const answer = async(index: number, length = Math.min(MIB, size - index * MIB)) => {
    requests[index].part.resolve({
      _: 'upload.file', bytes: new Uint8Array(length).fill(index + 1),
      mtime: 0, type: {_: 'storage.fileUnknown'}
    });
    await pause(0);
  };
  return {result, requests, answer};
}

describe('parallel downloads', () => {
  it('uses the desktop defaults and bounds prefetch even if the first part stalls', async() => {
    expect(prefs).toMatchObject({
      threads: 4, tasks: 2, pool: 8, partSize: MIB, delay: 0,
      uploadThreads: 4, uploadFiles: 2, uploadPool: 8, uploadRate: 0
    });
    const {requests, answer, result} = transfer(undefined, 24 * MIB);
    await pause(0);
    for(let i = 1; i < 8; ++i) await answer(i);
    expect(requests).toHaveLength(8);
    await answer(0);
    expect(requests).toHaveLength(12);
    for(let i = 8; i < 24; ++i) await answer(i);
    expect((await result).size).toBe(24 * MIB);
  });

  it('refills the high-speed request window while resume storage is still writing', async() => {
    const writes = deferredPromise<void>();
    const requests: number[] = [];
    const manager = makeDownloadingFileManager({
      rootScope: {myId: 123, dispatchEvent: noop},
      appDocsManager: {getDoc: () => media},
      async requestFilePart({offset, limit}: {offset: number, limit: number}) {
        requests.push(offset);
        return {_: 'upload.file', bytes: new Uint8Array(Math.min(limit, media.size - offset))};
      }
    });
    Object.assign((manager as any).cacheStorage, {
      getFile: async() => {throw new Error('Missing');},
      saveFile: async() => writes,
      delete: async() => true
    });
    vi.stubGlobal('crypto', webcrypto);
    try {
      const result = manager.downloadMedia({media, parallel: {...prefs, threads: 2}});
      await vi.waitFor(() => expect(requests).toEqual([0, MIB, 2 * MIB, 3 * MIB]));
      writes.resolve();
      expect((await result).size).toBe(media.size);
    } finally {
      writes.resolve();
      vi.unstubAllGlobals();
    }
  });

  it('resumes after cancellation, refetches a damaged part and commits the exact bytes', async() => {
    const cache = new Map<string, Blob>();
    const requests: number[] = [];
    const gate = deferredPromise<void>();
    const source = new Uint8Array(media.size);
    for(let i = 0; i < source.length; ++i) source[i] = i % 251;
    const start = (pauseAfterTwo: boolean) => {
      const manager = makeDownloadingFileManager({
        rootScope: {myId: 123, dispatchEvent: noop},
        appDocsManager: {getDoc: () => media},
        async requestFilePart({offset, limit}: {offset: number, limit: number}) {
          requests.push(offset);
          if(pauseAfterTwo && offset >= 2 * MIB) await gate;
          return {_: 'upload.file', bytes: source.slice(offset, offset + limit)};
        }
      });
      Object.assign((manager as any).cacheStorage, {
        getFile: async(key: string) => {
          if(!cache.has(key)) throw new Error('Missing');
          return cache.get(key);
        },
        saveFile: async(key: string, blob: Blob) => cache.set(key, blob),
        delete: async(key: string) => cache.delete(key)
      });
      return manager.downloadMedia({media, parallel: prefs});
    };
    vi.stubGlobal('crypto', webcrypto);
    try {
      const first = start(true);
      await vi.waitFor(() => expect(cache.size).toBe(2));
      const cancelled = expect(first).rejects.toMatchObject({type: 'DOWNLOAD_CANCELED'});
      first.cancel();
      gate.resolve();
      await cancelled;
      const damaged = [...cache.keys()].find((key) => key.endsWith('_' + MIB));
      expect(damaged).toBeDefined();
      cache.set(damaged, new Blob([new Uint8Array(MIB + 32)]));
      requests.length = 0;
      const bytes = await readBlobAsUint8Array(await start(false));
      expect(requests.sort((a, b) => a - b)).toEqual([MIB, 2 * MIB, 3 * MIB, 4 * MIB, 5 * MIB]);
      expect(bytes.length).toBe(source.length);
      expect(bytes.every((value, i) => value === source[i])).toBe(true);
      await vi.waitFor(() => expect(cache.size).toBe(0));
    } finally {
      gate.resolve();
      vi.unstubAllGlobals();
    }
  });

  it('corrects known headers without guessing ambiguous containers', () => {
    expect(correctExtension('a.bin', new Uint8Array([255, 216, 255]))).toBe('a.jpg');
    expect(correctExtension('a.apk', new TextEncoder().encode('PK'))).toBe('a.apk');
    expect(correctExtension('a', new TextEncoder().encode('0000ftypisom'))).toBe('a.mp4');
    expect(correctExtension('a.jpeg', new Uint8Array([255, 216, 255]))).toBe('a.jpeg');
  });

  it('filters extensions and compares both stem and size', async() => {
    expect(matchExtension('a.MP4', '.mp4, zip', false)).toBe(true);
    expect(matchExtension('a.mp4', 'zip，MP4', true)).toBe(false);
    expect(matchExtension('a', '', false)).toBe(true);
    const folder = {async *values() {
      yield {kind: 'file', name: 'Clip.mp4', getFile: async() => ({size: 15})};
    }} as any;
    expect(await sameFile(folder, 'clip.mov', 15)).toBe(true);
    expect(await sameFile(folder, 'clip.mov', 14)).toBe(false);
    expect(await sameFile(folder, 'other.mp4', 15)).toBe(false);
  });

  it('promotes a queued file and removes a cancelled pending transfer before allocating a slot', async() => {
    const queue = new DownloadQueue();
    const gate = deferredPromise<void>();
    const first = queue.run(1, () => gate);
    const controllers = [0, 1, 2].map(() => new AbortController());
    const order: number[] = [];
    const pending = controllers.map(({signal}, i) => queue.run(1, async() => order.push(i), 0, signal));
    queue.first(controllers[2].signal);
    controllers[1].abort();
    await expect(pending[1]).rejects.toMatchObject({type: 'DOWNLOAD_CANCELED'});
    gate.resolve();
    await Promise.all([first, pending[0], pending[2]]);
    expect(order).toEqual([2, 0]);
  });

  it('spaces starts even when two slots are available', async() => {
    vi.useFakeTimers();
    try {
      const queue = new DownloadQueue();
      const run = vi.fn(async() => 42);
      const a = queue.run(2, run, 1);
      const b = queue.run(2, run, 1);
      await vi.advanceTimersByTimeAsync(999);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await Promise.all([a, b])).toEqual([42, 42]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scales up by file size within the configured cap', () => {
    expect([0, 1, 5, 20, 50].map((n) => parallelism(n * MIB, 16))).toEqual([1, 2, 4, 8, 16]);
    expect([1, 5, 20, 50].map(n => parallelism(n * MIB - 1, 16))).toEqual([1, 2, 4, 8]);
    expect(parallelism(50 * MIB, 4)).toBe(4);
  });

  it('bounds the reorder buffer and preserves every offset including the tail', async() => {
    const {requests, answer, result} = transfer();
    await pause(0);
    expect(requests.map(({limit}) => limit)).toEqual([MIB, MIB, MIB, MIB]);
    for(const index of [3, 2, 1]) await answer(index);
    expect(requests).toHaveLength(6);
    await answer(0);
    expect(requests.map(({offset}) => offset)).toEqual([0, MIB, 2 * MIB, 3 * MIB, 4 * MIB, 5 * MIB]);
    await answer(5);
    await answer(4);
    const bytes = await readBlobAsUint8Array(await result);
    expect(bytes.length).toBe(media.size);
    expect(requests.map(({offset}) => bytes[offset])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(bytes[media.size - 1]).toBe(6);
  });

  it('aborts a custom writer on an incomplete part or cancellation', async() => {
    for(const cancel of [false, true]) {
      const stream = {abort: vi.fn(), close: vi.fn(), write: vi.fn()};
      const {answer, result} = transfer({createWritable: async() => stream} as any);
      await pause(0);
      const rejected = expect(result).rejects.toMatchObject({type: cancel ? 'DOWNLOAD_CANCELED' : 'DOWNLOAD_SIZE_MISMATCH'});
      if(cancel) result.cancel();
      else await answer(0, 15);
      await rejected;
      await pause(0);
      expect(stream.abort).toHaveBeenCalledOnce();
      expect(stream.close).not.toHaveBeenCalled();
    }
  });

  it('writes to disk by offset and commits after all writes', async() => {
    const positions: number[] = [];
    const stream = {write: ({position}: {position: number}) => positions.push(position), close: vi.fn()};
    const {answer, result} = transfer({createWritable: async() => stream} as any);
    await pause(0);
    for(const index of [1, 0, 3, 2, 5, 4]) await answer(index);
    await result;
    expect(positions).toEqual([0, MIB, 2 * MIB, 3 * MIB, 4 * MIB, 5 * MIB]);
    expect(stream.close).toHaveBeenCalledOnce();
  });

  it('releases a file slot even when the previous file failed', async() => {
    const queue = new DownloadQueue();
    const gate = deferredPromise<void>();
    const first = queue.run(1, () => gate).catch(noop);
    const start = vi.fn(async() => 2);
    const second = queue.run(1, start);
    await pause(0);
    expect(start).not.toHaveBeenCalled();
    gate.reject();
    await first;
    expect(await second).toBe(2);
  });

  it('reserves distinct names and reuses an intact external cache', async() => {
    const files = new Set(['song.mp3']);
    const destination = {
      getFileHandle: async(name: string, options?: {create: boolean}) => {
        if(options?.create) files.add(name);
        if(!files.has(name)) throw new DOMException('', 'NotFoundError');
        return {name};
      }
    } as FileSystemDirectoryHandle;
    vi.stubGlobal('navigator', {locks: {request: (_: string, cb: () => void) => cb()}});
    try {
      expect((await newFile(destination, media.file_name)).name).toBe('song (1).mp3');
    } finally {
      vi.unstubAllGlobals();
    }
    const pipeTo = vi.fn();
    const cached = {size: media.size, stream: () => ({pipeTo})};
    const cache = {getFileHandle: async() => ({getFile: async() => cached})} as any;
    const start = vi.fn();
    const output = {getFileHandle: async(_: string, options?: {create: boolean}) => {
      if(!options?.create) throw new DOMException('', 'NotFoundError');
      return {createWritable: async() => 'output'};
    }} as any;
    vi.stubGlobal('navigator', {locks: {request: (_: string, cb: () => void) => cb()}});
    try {
      await saveParallel({media}, {...prefs, destination: output, cache, cacheId: 'test'}, media.file_name, noop, start);
      expect(start).not.toHaveBeenCalled();
      expect(pipeTo).toHaveBeenCalledWith('output', {signal: undefined});
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
