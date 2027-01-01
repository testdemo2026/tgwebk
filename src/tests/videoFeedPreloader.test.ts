import type {MyDocument} from '@appManagers/appDocsManager';
import FeedPreloader from '@components/mediaViewer/feedPreloader';

const doc = (id: string, size = 100) => ({id, size, mime_type: 'video/mp4', supportsStreaming: true} as MyDocument);
const a = doc('1'), b = doc('2'), c = doc('3'), d = doc('4');
const response = (): Response => new Response(null, {status: 204});
const fetchPart = vi.fn(async(_url: string, _options: RequestInit) => response());
const ids = () => fetchPart.mock.calls.map(([url]) => JSON.parse(decodeURIComponent(url.split('/')[1])).location.id);
let loader: FeedPreloader;
let video: HTMLVideoElement;
let connection: EventTarget & {effectiveType: string, saveData: boolean};
let online: boolean;
const original = Object.getOwnPropertyDescriptor(navigator, 'connection');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchPart);
  connection = Object.assign(new EventTarget(), {effectiveType: '4g', saveData: false});
  Object.defineProperty(navigator, 'connection', {configurable: true, value: connection});
  online = true;
  video = document.createElement('video');
  Object.defineProperty(video, 'paused', {value: false});
  loader = new FeedPreloader(() => online);
  loader.attach(video, a.id);
});

afterEach(() => {
  loader.destroy();
  if(original) Object.defineProperty(navigator, 'connection', original);
  else Reflect.deleteProperty(navigator, 'connection');
  fetchPart.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('waits for playback, takes the latest priority order and deduplicates a direction change', async() => {
  loader.plan([b, c], 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual([]);
  video.dispatchEvent(new Event('playing'));
  loader.plan([c, b, c], 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(['3', '2']);
  expect(new Headers(fetchPart.mock.calls[0][1].headers).get('X-Tweb-Index')).toBe('mp4');
  loader.plan([a, b, d], 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(['3', '2', '4']);
});

test('respects the size limit, disabled downloads, network budget, visibility and the active session', async() => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  video.dispatchEvent(new Event('playing'));
  loader.plan([b, c], 0);
  await vi.advanceTimersByTimeAsync(700);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(700);
  loader.plan([doc('5', 101), {...a, supportsStreaming: false}, b, c], 100);
  online = false;
  await vi.advanceTimersByTimeAsync(700);
  online = true;
  connection.saveData = true;
  connection.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(700);
  connection.saveData = false;
  connection.effectiveType = 'slow-2g';
  connection.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(700);
  expect(ids()).toEqual([]);
  connection.effectiveType = '3g';
  connection.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(2000);
  expect(ids()).toEqual(['2']);
  expect(new Headers(fetchPart.mock.calls[0][1].headers).has('X-Tweb-Index')).toBe(false);
});

test('suspends on stalls, aborts obsolete requests and releases listeners on exit', async() => {
  fetchPart.mockImplementationOnce(() => new Promise<Response>(() => {}));
  loader.plan([b, c], 100);
  video.dispatchEvent(new Event('playing'));
  await vi.advanceTimersByTimeAsync(600);
  expect(ids()).toEqual(['2']);
  video.dispatchEvent(new Event('waiting'));
  expect(fetchPart.mock.calls[0][1].signal.aborted).toBe(true);
  loader.plan([d], 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(['2']);
  video.dispatchEvent(new Event('playing'));
  await vi.advanceTimersByTimeAsync(200);
  expect(ids()).toEqual(['2', '4']);
  loader.plan([c], 100);
  loader.destroy();
  video.dispatchEvent(new Event('playing'));
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(['2', '4']);
});

test('a new slide must start playing before prefetch resumes, even if the old player emits late events', async() => {
  loader.plan([b, c], 100);
  video.dispatchEvent(new Event('playing'));
  const incoming = document.createElement('video');
  Object.defineProperty(incoming, 'paused', {value: false});
  loader.attach(incoming, b.id);
  loader.plan([a, c], 100);
  video.dispatchEvent(new Event('playing'));
  await vi.advanceTimersByTimeAsync(600);
  expect(ids()).toEqual([]);
  incoming.dispatchEvent(new Event('playing'));
  await vi.advanceTimersByTimeAsync(400);
  expect(ids()).toEqual(['3']);
});

test('failed requests have a short cooldown and can be retried after a new plan', async() => {
  fetchPart.mockRejectedValueOnce(new Error('offline'));
  video.dispatchEvent(new Event('playing'));
  loader.plan([b, c], 100);
  await vi.advanceTimersByTimeAsync(4000);
  expect(ids()).toEqual(['2', '3']);
  loader.plan([b, c], 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(['2', '3', '2']);
});
