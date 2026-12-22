import {afterEach, describe, expect, it, vi} from 'vitest';
import UploadQueue, {uploadDefaults} from '@appManagers/utils/upload/uploadQueue';
import {downloads, forgetDownloads, registerDownload} from '@lib/files/activeDownloads';

const job = (id: string, parts = 3) => ({
  id, parts, size: parts * 524288, partSize: 524288,
  run: vi.fn(async(_part: number) => {}),
  complete: vi.fn(),
  fail: vi.fn(),
  state: vi.fn()
});

describe('upload scheduling', () => {
  afterEach(() => vi.useRealTimers());

  it('bounds reads and frees a file slot on pause without sending a paused file', async() => {
    vi.useFakeTimers();
    const queue = new UploadQueue();
    queue.configure({...uploadDefaults, fastUpload: true, uploadFiles: 1, uploadThreads: 2});
    const first = job('a', 2), next = job('b');
    queue.add(first);
    queue.add(next);
    expect(first.run).toHaveBeenCalledTimes(2);
    expect(next.run).not.toHaveBeenCalled();
    queue.control('a', 'pause');
    await vi.advanceTimersByTimeAsync(0);
    expect(next.complete).toHaveBeenCalledOnce();
    expect(first.complete).not.toHaveBeenCalled();
    queue.control('a', 'resume');
    expect(first.complete).toHaveBeenCalledOnce();
    expect(first.run).toHaveBeenCalledTimes(2);
  });

  it('retries only the failed slice and stops after cancellation', async() => {
    vi.useFakeTimers();
    const queue = new UploadQueue();
    const retry = job('retry'), cancelled = job('cancel');
    for(const item of [retry, cancelled]) {
      item.run.mockRejectedValueOnce({code: 500});
      queue.add(item);
    }
    await vi.advanceTimersByTimeAsync(10);
    queue.control('cancel', 'cancel');
    await vi.advanceTimersByTimeAsync(1000);
    expect(retry.run.mock.calls.flat()).toEqual([0, 1, 2, 0]);
    expect(retry.complete).toHaveBeenCalledOnce();
    expect(cancelled.run).toHaveBeenCalledTimes(3);
    expect(cancelled.complete).not.toHaveBeenCalled();
  });

  it('paces the account across files and rejects permanent errors', async() => {
    vi.useFakeTimers();
    const queue = new UploadQueue();
    queue.configure({...uploadDefaults, uploadRate: 1});
    const first = job('a', 1), second = job('b', 1);
    first.run.mockRejectedValueOnce({code: 400});
    queue.add(first);
    queue.add(second);
    await vi.advanceTimersByTimeAsync(490);
    expect(first.fail).toHaveBeenCalledOnce();
    expect(second.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(second.complete).toHaveBeenCalledOnce();
  });

  it('clears only completed records in the chosen direction', () => {
    const user = 935 as PeerId;
    const data = {name: 'a.mp4', mediaId: 'a', size: 10, fast: true};
    const down = registerDownload(user, data);
    const up = registerDownload(user, {...data, upload: true});
    down.set('completed');
    up.set('completed');
    forgetDownloads(user, false, true);
    expect(downloads(user)).toEqual([down]);
    forgetDownloads(user);
  });
});
