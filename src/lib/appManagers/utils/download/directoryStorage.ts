import deferredPromise from '@helpers/cancellablePromise';
import makeError from '@helpers/makeError';
import noop from '@helpers/noop';
import type FileStorage from '@lib/files/fileStorage';
import type StreamWriter from '@lib/files/streamWriter';

// File handles are structured-cloned to the worker. Only close commits the new contents.
export default class DirectoryStorage implements FileStorage {
  constructor(private target: FileSystemFileHandle, private returnFile: boolean) {}

  public getFile(): Promise<never> {
    return Promise.reject(makeError('NO_ENTRY_FOUND'));
  }

  public prepareWriting() {
    const deferred = deferredPromise<Blob>();
    return {
      deferred,
      getWriter: (): StreamWriter => {
        const stream = this.target.createWritable();
        stream.catch(noop);
        return {
          write: async(bytes, offset = 0) => {
            await (await stream).write({type: 'write', position: offset, data: bytes as Uint8Array<ArrayBuffer>});
          },
          truncate: () => {
            stream.then((writer) => writer.abort()).catch(noop);
          },
          finalize: async() => {
            await (await stream).close();
            return this.returnFile ? this.target.getFile() : undefined;
          }
        };
      }
    };
  }
}
