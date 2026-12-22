import {expect, it, vi} from 'vitest';
import {transferReads} from '@lib/files/transferReads';

it('refills behind a slow first part but bounds the ordered write backlog', async() => {
  let release: () => void;
  const first = new Promise<void>(resolve => release = resolve);
  const read = vi.fn(async(offset: number) => {
    if(!offset) await first;
    return Uint8Array.of(offset);
  });
  const reads = transferReads(0, 7, 1, read, () => true);
  const head = reads.take(0, 2);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  release();
  expect(await head).toEqual(Uint8Array.of(0));
  for(let i = 1; i < 7; i++) expect(await reads.take(i, 2)).toEqual(Uint8Array.of(i));
  expect(read.mock.calls.flat()).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

it('does not prefetch in normal mode or refill a displaced job', async() => {
  let active = true;
  const read = vi.fn(async() => Uint8Array.of(1));
  const reads = transferReads(0, 100, 1, read, () => active);
  await reads.take(0, 1);
  expect(read).toHaveBeenCalledTimes(1);
  const next = reads.take(1, 2);
  active = false;
  await next;
  expect(read).toHaveBeenCalledTimes(3);
});
