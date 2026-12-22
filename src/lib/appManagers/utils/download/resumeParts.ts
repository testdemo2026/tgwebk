import type CacheStorageController from '@lib/files/cacheStorage';
import readBlobAsUint8Array from '@helpers/blob/readBlobAsUint8Array';
import noop from '@helpers/noop';

type PartStore = Pick<CacheStorageController, 'getFile' | 'saveFile' | 'delete'>;

async function digest(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

// Same encryption as media. Desktop keeps these parts outside media eviction.
// Each put commits one complete part. A crash cannot advance a separate cursor.
export default class ResumeParts {
  private written = new Set<number>();
  public unavailable = false;

  constructor(private storage: PartStore, private prefix: string) {}

  public async read(offset: number, length: number) {
    try {
      const blob: Blob = await this.storage.getFile(this.prefix + offset);
      if(blob.size !== length + 32) return;
      const entry = await readBlobAsUint8Array(blob);
      const bytes = entry.subarray(32);
      const hash = await digest(bytes);
      if(!hash.every((value, i) => value === entry[i])) return;
      this.written.add(offset);
      return bytes;
    } catch{
      // Missing, evicted or unreadable parts are fetched normally.
    }
  }

  public async save(offset: number, bytes: Uint8Array) {
    if(this.unavailable) return;
    try {
      const hash = await digest(bytes);
      await this.storage.saveFile(this.prefix + offset, new Blob([hash, bytes as Uint8Array<ArrayBuffer>]));
      this.written.add(offset);
    } catch{
      // A full cache must not prevent the destination file from finishing.
      this.unavailable = true;
    }
  }

  public async clear() {
    const offsets = Array.from(this.written);
    for(let i = 0; i < offsets.length; i += 16) {
      await Promise.all(offsets.slice(i, i + 16).map((offset) => this.storage.delete(this.prefix + offset).catch(noop)));
    }
  }
}
