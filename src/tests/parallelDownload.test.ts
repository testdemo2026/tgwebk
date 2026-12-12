import type {Document} from '@layer';
import {describe, expect, it, vi} from 'vitest';
import deferredPromise from '@helpers/cancellablePromise';
import pause from '@helpers/schedulers/pause';
import readBlobAsUint8Array from '@helpers/blob/readBlobAsUint8Array';
import {MIB, parallelism} from '@appManagers/utils/download/parallelDownload';
import {DownloadQueue, newFile, saveParallel} from '@lib/files/saveParallel';
import makeDownloadingFileManager from '@/tests/helpers/downloadingFileManager';
import type {MyUploadFile} from '@appManagers/apiFileManager';
import noop from '@helpers/noop';

const media = {
  _: 'document', id: '91', dc_id: 2, file_name: 'song.mp3', size: 5 * MIB + 3,
  mime_type: 'audio/mpeg', file_reference: new Uint8Array([1]), access_hash: '2'
} as Document.document;
const prefs = {threads: 4, tasks: 2, partSize: MIB};

function transfer(target?: FileSystemFileHandle) {
  const requests: {offset: number, limit: number, part: ReturnType<typeof deferredPromise<MyUploadFile>>}[] = [];
  const manager = makeDownloadingFileManager({
    appDocsManager: {getDoc: () => media},
    requestFilePart({offset, limit}: {offset: number, limit: number}) {
      const part = deferredPromise<MyUploadFile>();
      requests.push({offset, limit, part});
      return part;
    }
  });
  const result = manager.downloadMedia({
    media, downloadId: target && 'directory', parallel: {...prefs, target}
  });
  const answer = async(index: number, length = Math.min(MIB, media.size - index * MIB)) => {
    requests[index].part.resolve({
      _: 'upload.file', bytes: new Uint8Array(length).fill(index + 1),
      mtime: 0, type: {_: 'storage.fileUnknown'}
    });
    await pause(0);
  };
  return {result, requests, answer};
}

describe('parallel downloads', () => {
  it('scales up by file size within the configured cap', () => {
    expect([0, 1, 5, 20, 50].map((n) => parallelism(n * MIB, 16))).toEqual([1, 2, 4, 8, 16]);
    expect(parallelism(50 * MIB, 4)).toBe(4);
  });

  it('bounds the reorder buffer and preserves every offset including the tail', async() => {
    const {requests, answer, result} = transfer();
    await pause(0);
    expect(requests.map(({limit}) => limit)).toEqual([MIB, MIB, MIB, MIB]);
    for(const index of [3, 2, 1]) await answer(index);
    expect(requests).toHaveLength(4);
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
