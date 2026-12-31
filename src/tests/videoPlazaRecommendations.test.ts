import {recommendations} from '@components/videoPlaza/recommendations';
import {channelPages, PlazaQueue, type Clip} from '@components/videoPlaza/queue';

const a = -11 as PeerId, b = -12 as PeerId, c = -13 as PeerId, d = -14 as PeerId;
const now = 1700000000;
const ref = (peerId: PeerId, mid = 1) => ({peerId, mid, id: String(peerId) + '-' + mid as DocId});
function clip(peerId: PeerId, mid: number, tag = '', duration = 20): Clip {
  const {id} = ref(peerId, mid);
  return {
    doc: {id, duration, w: 360, h: 640},
    message: {
      peerId, mid, date: now, message: tag,
      entities: tag ? [{_: 'messageEntityHashtag', offset: 0, length: tag.length}] : []
    }
  } as Clip;
}
const peers = (items: Clip[]) => items.map(({message}) => message.peerId);
const emptyCache = (): Clip | undefined => undefined;

test('cold start favors recent videos and breaks up consecutive channels, even across batches', () => {
  const profile = recommendations([a, b], [], [], emptyCache, now);
  const stale = clip(b, 5);
  stale.message.date -= 86400 * 30;
  const batch = [stale, clip(a, 1), clip(a, 2)];
  expect(profile.personalized).toBe(false);
  expect(peers(profile.rank(batch))).toEqual([a, b, a]);
  expect(peers(profile.rank(batch, a))).toEqual([b, a, a]);
  expect(batch[0].reason).toBeUndefined();
});

test('saves outweigh a single play and recent history outweighs older history without a warm cache', () => {
  const profile = recommendations([a, b, c], [ref(b), ref(a)], [ref(c)], emptyCache, now);
  expect(profile.channels).toEqual([c, b, a]);
  const ranked = profile.rank([clip(a, 2), clip(b, 2), clip(c, 2)]);
  expect(peers(ranked)).toEqual([c, b, a]);
  expect(ranked.map(({reason}) => reason)).toEqual([
    'VideoPlaza.SavedChannel', 'VideoPlaza.WatchedChannel', 'VideoPlaza.WatchedChannel'
  ]);
  expect(recommendations([a, b, c], [], [], emptyCache, now).channels).toEqual([a, b, c]);
});

test('ignored sources never trigger lookups and an unfamiliar channel gets a slot among the first three', () => {
  const cache = vi.fn(emptyCache);
  const profile = recommendations([a, b, c, d], [ref(c), ref(b), ref(a)], [ref(-42 as PeerId), ref(a)], cache, now);
  expect(profile.channels).toEqual([a, c, d, b]);
  expect(cache).toHaveBeenCalledTimes(3);
  expect(cache).not.toHaveBeenCalledWith(ref(-42 as PeerId));
});

test('a saved topic can promote videos from another channel, with similar formats as a weaker signal', () => {
  const profile = recommendations([a, b, c, d], [], [ref(a)], () => clip(a, 1, '#Music'), now);
  const ranked = profile.rank([clip(d, 4, '', 240), clip(b, 2), clip(c, 3, '#music'), clip(a, 5)]);
  expect(peers(ranked)).toEqual([c, a, b, d]);
  expect(ranked[0].reason).toBe('VideoPlaza.SimilarTopic');
  expect(ranked[2].reason).toBe('VideoPlaza.SimilarFormat');
  expect(ranked[3].reason).toBe('VideoPlaza.Discover');
});

test('uncached saves are recognized in the page and seen files are suppressed across channels', () => {
  const profile = recommendations([a, b, c], [ref(a)], [ref(b)], emptyCache, now);
  const saved = clip(b, 1, '#旅行');
  const same = clip(c, 1);
  same.doc.id = saved.doc.id;
  const watched = clip(b, 4);
  watched.doc.id = ref(a).id;
  const other = clip(c, 2, '#旅行');
  const ranked = profile.rank([same, watched, other, saved, other]);
  expect(ranked).toEqual([{...other, reason: 'VideoPlaza.SimilarTopic'}]);
  expect(profile.rank([same, watched])).toEqual([]);
});

test('large collections limit cache lookups without recommending older saves', () => {
  const cache = vi.fn(emptyCache);
  const bookmarks = Array.from({length: 500}, (_, i) => ref(a, 500 - i));
  const profile = recommendations([a], [], bookmarks, cache, now);
  expect(cache).toHaveBeenCalledTimes(10);
  expect(profile.rank([clip(a, 1), clip(a, 501)]).map(({message}) => message.mid)).toEqual([501]);
});

test('time and completion each promote clips while skips and explicit disinterest demote them', () => {
  const watched = (peerId: PeerId, seconds: number, completion: number, skipped = false) =>
    ({...ref(peerId), watch: {seconds, completion, skipped}});
  const profile = recommendations([a, b, c, d], [
    watched(a, 1, .02, true), watched(b, 3, .1), watched(c, 20, .1), watched(d, 20, .98)
  ], [], emptyCache, now);
  expect(profile.channels).toEqual([d, c, b, a]);
  const dismissed = recommendations([a, b], [], [ref(a)], () => clip(a, 1, '#music'), now, [ref(a)]);
  const duplicate = clip(b, 4);
  duplicate.doc.id = ref(a).id;
  const ranked = dismissed.rank([duplicate, clip(a, 2), clip(b, 2, '#music'), clip(b, 3)]);
  expect(ranked).toHaveLength(3);
  expect(ranked[0].message.mid).toBe(3);
  expect(dismissed.channels).toEqual([b, a]);
});

test('live feedback replaces previous milestones, moves upcoming clips and preserves the back stack', () => {
  const profile = recommendations([a, b, c], [], [], emptyCache, now);
  const current = clip(a, 1, '#travel');
  const ignored = vi.fn<(item: Clip) => boolean>(() => false);
  const queue = new PlazaQueue(vi.fn(), vi.fn(), vi.fn(), vi.fn(), () => 0, profile.rank,
    {ignored, toggle: vi.fn(), update: vi.fn()});
  queue.items.push(clip(b, 1), current, clip(b, 2), clip(c, 2, '#travel'));
  queue.visit(1);
  const complete = {seconds: 20, completion: 1, skipped: false};
  for(let i = 0; i < 10; ++i) profile.update(current, false, false, complete);
  queue.rerank();
  expect(peers(queue.items)).toEqual([b, a, c, b]);
  queue.visit(0);
  profile.update(current, true, false, complete);
  queue.rerank();
  expect(peers(queue.items)).toEqual([b, a, b, c]);
  expect(queue.items[1]).toBe(current);
  ignored.mockImplementation((item: Clip) => item === current);
  queue.leaveViewer();
  expect(peers(queue.items)).toEqual([b, b, c]);
});

test('recommendations skip known batches, honor eligibility, and only append to the playback queue', async() => {
  const profile = recommendations([a], [ref(a, 4)], [ref(a, 3)], emptyCache, now);
  const read = vi.fn(async(peerId: PeerId, offset: number) => {
    const mid = offset ? offset - 1 : 4;
    return {messages: [clip(peerId, mid).message], next: mid > 1 ? mid : undefined};
  });
  const queue = new PlazaQueue(channelPages(profile.channels, read, false),
    ({peerId, mid}) => mid === 4 ? undefined : clip(peerId, mid), vi.fn(), vi.fn(), () => 0, profile.rank);
  await queue.load();
  expect(read).toHaveBeenCalledTimes(3);
  const first = queue.items[0];
  expect(first.message.mid).toBe(2);
  await queue.load();
  expect(queue.items[0]).toBe(first);
  expect(queue.items.map(({message}) => message.mid)).toEqual([2, 1]);
  expect(queue.more).toBe(false);
});
