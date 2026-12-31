import {createDialogsStorage} from '@/tests/helpers/dialogsStorage';
import deferredPromise from '@helpers/cancellablePromise';
import {
  channelPages, matches, PlazaQueue, remember, savedPages, selectChannels, type Batch, type Clip, type Filters, type Sources, type Viewed
} from '@components/videoPlaza/queue';

const a = (-11) as PeerId, b = (-12) as PeerId, c = (-13) as PeerId, d = (-14) as PeerId;
const message = (peerId: PeerId, mid: number, file = peerId + '-' + mid): any =>
  ({peerId, mid, date: 100000, media: {document: {id: file, w: 400, h: 600, size: 1048576, duration: 20}}});
const toClip = (value: any): Clip => ({message: value, doc: value.media.document});
const queue = (batch: () => Promise<Batch>, change = vi.fn()) => new PlazaQueue(batch, toClip, change, vi.fn(), () => 0);

test('catalog only exposes joined broadcast channels and uses the folder membership rules', async() => {
  const storage = createDialogsStorage({
    appMessagesManager: {fillConversations: vi.fn()},
    appPrivacyManager: {getIgnoredRestrictionReasons: () => new Set()},
    appChatsManager: {
      getChat: (id: number) => ({
        _: 'channel', pFlags: {broadcast: id !== 12, left: id === 13}, title: String(id),
        restriction_reason: id === 14 ? [{reason: 'blocked', platform: 'all'}] : []
      })
    },
    filtersStorage: {
      getDialogFiltersToStart: () => [0, 1, 3, 4].map((id) => ({id, title: {text: 'F' + id}})),
      testDialogForFilter: (_: unknown, filter: {id: number}) => filter.id === 4
    }
  });
  vi.spyOn(storage, 'getCachedDialogs').mockReturnValue([a, b, c, d, 15 as PeerId].map((peerId) => ({peerId})) as any);
  expect(await storage.getVideoPlazaSources()).toEqual({
    channels: [{peerId: a, title: '11', folders: [4]}],
    folders: [{id: 3, title: 'F3'}, {id: 4, title: 'F4'}]
  });
});

test('overlapping folders, individually picked channels and removed peers form one live selection', () => {
  const sources: Sources = {folders: [], channels: [
    {peerId: a, title: 'a', folders: [3, 4]}, {peerId: b, title: 'b', folders: [4]}, {peerId: c, title: 'c', folders: []}
  ]};
  expect(selectChannels(sources, {all: false, channels: [a, c, d], folders: [3, 4]})).toEqual([a, b, c]);
  expect(selectChannels(sources, {all: false, channels: [], folders: [3]})).toEqual([a]);
  expect(selectChannels(sources, {all: true, channels: [], folders: []})).toEqual([a, b, c]);
});

test('interleaves channels, rotates bounded batches, and advances each independent cursor even with duplicate files', async() => {
  const read = vi.fn(async(peerId: PeerId, offset: number) => ({
    messages: offset ? [message(peerId, 2)] : [message(peerId, 5), message(peerId, 4, 'shared')],
    next: 4
  }));
  const feed = queue(channelPages([a, b, c, d, a], read, false));
  await feed.load();
  expect(read).toHaveBeenCalledTimes(3);
  expect(feed.items.map((item) => item.doc.id)).toEqual(['-11-5', '-12-5', '-13-5', 'shared']);
  await feed.load();
  expect(read.mock.calls.slice(3).map(([peer, offset]) => [peer, offset])).toEqual([[d, 0], [a, 4], [b, 4]]);
  await feed.load();
  expect(feed.more).toBe(false);
  expect(feed.items).toHaveLength(9);
});

test('a rejected or malformed source cannot inject another channel or block healthy ones', async() => {
  const feed = queue(channelPages([a, b, c], async(peerId) => {
    if(peerId === a) throw Error('unavailable');
    return {messages: [message(peerId === c ? d : b, 2)]};
  }, false));
  await feed.load();
  expect(feed.items.map((item) => item.message.peerId)).toEqual([b]);
  expect(feed.failed).toBe(true);
  expect(feed.more).toBe(false);
});

test('a shuffled page shares twelve slots between sources and never loses a clip', async() => {
  const read = vi.fn(async(peerId: PeerId, offset: number, limit: number) => ({
    messages: Array.from({length: limit}, (_, i) => message(peerId, offset + i + 1))
  }));
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    const feed = queue(channelPages([a, b, c, d], read, true));
    await feed.load();
    expect(read.mock.calls).toEqual([[b, 0, 4], [c, 0, 4], [d, 0, 4]]);
    expect(feed.items).toHaveLength(12);
    expect(feed.items[0].message.peerId).toBe(c);
    await feed.load();
    expect(read).toHaveBeenLastCalledWith(a, 0, 12);
    expect(feed.items).toHaveLength(24);
  } finally {
    random.mockRestore();
  }
});

test('prefetch and manual paging share a request, disposed queues ignore late pages', async() => {
  const pending = deferredPromise<Batch>();
  const change = vi.fn();
  const batch = vi.fn(() => pending);
  const feed = queue(batch, change);
  const request = feed.load();
  expect(feed.load()).toBe(request);
  feed.dispose();
  pending.resolve({messages: [message(a, 2)], more: true, failed: false});
  await request;
  expect(feed.items).toHaveLength(0);
  expect(batch).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledOnce();
});

test('empty filtered pages stop scanning until the next request', async() => {
  const batch = vi.fn(async() => ({messages: [], more: true, failed: false}));
  const feed = queue(batch);
  await feed.load();
  expect(batch).toHaveBeenCalledTimes(4);
  expect(feed.more).toBe(true);
});

test('portrait, age, size, duration and watched filters compose', () => {
  const clip = toClip(message(a, 5));
  const filters: Filters = {vertical: true, maxDuration: 20, days: 1, maxSize: 1, unseen: true, random: false};
  expect(matches(clip, filters, new Set(), 186400)).toBe(true);
  expect(matches(clip, filters, new Set(), 186401)).toBe(false);
  expect(matches(clip, filters, new Set([clip.doc.id]), 100000)).toBe(false);
  for(const field of [{w: 600}, {size: 1048577}, {duration: 21}]) {
    expect(matches({...clip, doc: {...clip.doc, ...field}}, filters, new Set(), 100000)).toBe(false);
  }
});

test('local history stores only 200 references, moves repeat views to the front and resolves them in order', async() => {
  let history: Viewed[] = [];
  for(let i = 1; i <= 210; i++) history = remember(history, toClip(message(a, i)));
  history = remember(history, toClip(message(b, 1, '-11-20')));
  expect(history).toHaveLength(200);
  expect(history[0]).toEqual({peerId: b, mid: 1, id: '-11-20'});
  const batch = savedPages(history, async({peerId, mid}) => message(peerId, mid));
  const page = await batch();
  expect(page.messages.map((m) => m.mid)).toEqual(history.slice(0, 12).map((ref) => ref.mid));
  expect(page.more).toBe(true);
});
