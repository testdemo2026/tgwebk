import {expect, it, vi} from 'vitest';
import {transferReads, transferReadWindow} from '@lib/files/transferReads';

it('paces each file from contiguous receipts and bounds bursts after a stalled part', () => {
  const limit = transferReadWindow(5, 4);
  const other = transferReadWindow(5, 4);
  expect(limit(0, 0)).toBe(25);
  expect(limit(10, 1000)).toBe(45);
  expect(limit(10, 5000)).toBe(30);
  expect(limit(10, 5001, 2)).toBe(40);
  expect(limit(10, 5002, 10)).toBe(45);
  expect(other(0, 5000)).toBe(25);
  expect(limit(110, 5100)).toBe(145);
  expect(limit(0, 5200)).toBe(25);
  expect(limit(5, 7200)).toBe(30);
});

it('does not fetch beyond the cloud window and resumes in order without refetching', async() => {
  const read = vi.fn(async(offset: number) => Uint8Array.of(offset));
  const reads = transferReads(0, 13, 1, read, () => true);
  for(let i = 0; i < 4; ++i) await reads.take(i, 4, 5);
  expect(read.mock.calls.flat()).toEqual([0, 1, 2, 3, 4]);
  for(let i = 4; i < 13; ++i) expect(await reads.take(i, 4, 15)).toEqual(Uint8Array.of(i));
  expect(read.mock.calls.flat()).toEqual(Array.from({length: 13}, (_, i) => i));
});

it('limits the WebView backlog to one extra part without reducing the initial concurrency', async() => {
  let release: () => void;
  const first = new Promise<void>(resolve => release = resolve);
  const read = vi.fn(async(offset: number) => {
    if(!offset) await first;
    return Uint8Array.of(offset);
  });
  const reads = transferReads(0, 12, 1, read, () => true, 1);
  const head = reads.take(0, 4);
  expect(read).toHaveBeenCalledTimes(4);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(5));
  release();
  await head;
  for(let i = 1; i < 12; i++) expect(await reads.take(i, 4)).toEqual(Uint8Array.of(i));
  expect(read).toHaveBeenCalledTimes(12);
});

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
