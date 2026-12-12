import {describe, expect, it, vi} from 'vitest';
import {downloads, forgetDownloads, loadDownloads, registerDownload} from '@lib/files/activeDownloads';
import {downloadHistory} from '@lib/files/downloadPreferences';
import {downloadModeKey} from '@lib/files/downloadMode';
import deferredPromise from '@helpers/cancellablePromise';

describe('download center', () => {
  it('keeps separate account histories and restores interrupted work as paused', async() => {
    const user = 301 as PeerId;
    const key = 'history-' + downloadModeKey(user);
    const source = {peerId: -11 as PeerId, mid: 34};
    const row = {name: 'abc.mp4', size: 900, mediaId: '7', source, fast: true, partSize: 256};
    await downloadHistory.write(key, [{...row, phase: 'active', done: 250}]);
    await loadDownloads(user);
    expect(downloads(302 as PeerId)).toEqual([]);
    const [task] = downloads(user);
    expect(task.phase()).toBe('paused');
    expect(task.progress().done).toBe(250);
    expect(registerDownload(user, row)).toBe(task);
    task.start();
    const time = task.progress().at;
    task.update({done: 500, reused: 250, total: 900, offset: 0, fileName: row.name}, time + 500);
    expect(task.progress().speed).toBe(500);
    expect(task.progress().done).toBe(500);
    const promise = task.transfer = deferredPromise<Blob>();
    promise.cancel = vi.fn();
    task.pause();
    expect(promise.cancel).toHaveBeenCalledOnce();
    expect(task.phase()).toBe('paused');
    await vi.waitFor(async() => expect(await downloadHistory.read(key)).toEqual([{...row, phase: 'paused', done: 500}]));
    task.set('completed');
    await vi.waitFor(async() => expect(await downloadHistory.read(key)).toMatchObject([{phase: 'completed'}]));
    forgetDownloads(user);
    expect(downloads(user)).toEqual([]);
    await vi.waitFor(async() => expect(await downloadHistory.read(key)).toBeFalsy());
  });
});
