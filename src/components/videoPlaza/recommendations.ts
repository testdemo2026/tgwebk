import type {Clip, RecommendationReason, VideoRef, Viewed} from '@components/videoPlaza/queue';
import type {WatchStats} from '@components/videoPlaza/watch';

const key = ({peerId, mid}: Partial<VideoRef>) => peerId + ':' + mid;
const compress = (weight: number) => Math.sign(weight) * Math.log1p(Math.abs(weight));
const SAVE_WEIGHT = 4;
const DISMISS_WEIGHT = -6;

function watchWeight(watch?: WatchStats) {
  // Existing histories have no playback measurements.
  if(!watch || !Number.isFinite(watch.seconds) || !Number.isFinite(watch.completion)) return 1;
  if(watch.skipped) return -1.5;
  const ratio = Math.min(1, Math.max(0, watch.completion));
  return Math.min(1.25, Math.max(0, watch.seconds) / 20) + 1.5 * ratio ** 2 + (ratio >= .9 ? 1 : 0);
}

function tags({message}: Clip) {
  const result = new Set<string>();
  for(const entity of message.entities || []) {
    if(entity._ !== 'messageEntityHashtag') continue;
    const tag = message.message.slice(entity.offset, entity.offset + entity.length).toLowerCase();
    if(tag.length > 1) result.add(tag);
    if(result.size === 5) break;
  }
  return result;
}

function format({doc}: Clip) {
  if(!doc.duration || !doc.w || !doc.h) return;
  const length = doc.duration <= 30 ? 'short' : doc.duration <= 180 ? 'medium' : 'long';
  return (doc.h > doc.w ? 'vertical-' : 'horizontal-') + length;
}

// Seed the live ranking on entry or refresh. The cache lookup is local:
// never fetch old messages just to learn their tags, length or orientation.
export function recommendations(
  channels: PeerId[],
  history: Viewed[],
  bookmarks: VideoRef[],
  cached: (ref: VideoRef) => Clip | undefined,
  now: number,
  dismissed: Viewed[] = []
) {
  const selected = new Set(channels);
  const seen = new Set(history.map(({id}) => id));
  const signals = new Map<string, number>();
  const saved = new Map<PeerId, number>();
  const affinity = new Map<PeerId, number>();
  const topics = new Map<string, number>();
  const formats = new Map<string, number>();
  const learned = new Map<string, number>();

  function learn(clip: Clip) {
    const ref = key(clip.message);
    const weight = signals.get(ref);
    if(weight === undefined) return;
    seen.add(clip.doc.id);
    const delta = weight - (learned.get(ref) || 0);
    if(!delta) return;
    learned.set(ref, weight);
    const shape = format(clip);
    if(shape) formats.set(shape, (formats.get(shape) || 0) + delta);
    for(const tag of tags(clip)) topics.set(tag, (topics.get(tag) || 0) + delta);
  }

  function signal(ref: VideoRef, weight: number, useCache = true) {
    if(signals.has(key(ref))) return;
    signals.set(key(ref), weight);
    affinity.set(ref.peerId, (affinity.get(ref.peerId) || 0) + weight);
    if(!useCache) return;
    const clip = cached(ref);
    if(clip && key(clip.message) === key(ref)) learn(clip);
  }

  // Explicit disinterest takes priority without changing the user's bookmarks.
  for(const ref of dismissed) {
    seen.add(ref.id);
    if(selected.has(ref.peerId)) signal(ref, DISMISS_WEIGHT);
  }
  // A save outweighs a single play. Count a saved play only once. History is
  // newest-first, so its contribution halves every 20 distinct videos.
  let samples = 0;
  for(const ref of bookmarks) {
    if(!selected.has(ref.peerId) || signals.has(key(ref))) continue;
    const count = saved.get(ref.peerId) || 0;
    // Bookmark lists are unbounded. Sample only recent saves for topic matching.
    const sample = count < 10 && samples < 200;
    if(sample) samples++;
    signal(ref, SAVE_WEIGHT, sample);
    saved.set(ref.peerId, count + 1);
  }
  history.forEach((ref, index) => {
    if(selected.has(ref.peerId)) signal(ref, watchWeight(ref.watch) * 2 ** (-index / 20));
  });

  const interest = (peerId: PeerId) => affinity.get(peerId) || 0;

  // Replace this video's contribution instead of accumulating timeupdate events.
  function update(clip: Clip, ignored: boolean, bookmarked: boolean, watch?: WatchStats) {
    const {peerId} = clip.message;
    if(!selected.has(peerId)) return;
    const ref = key(clip.message);
    const weight = ignored ? DISMISS_WEIGHT : bookmarked ? SAVE_WEIGHT : watchWeight(watch);
    const old = signals.get(ref) || 0;
    if(weight === old && signals.has(ref)) return;
    saved.set(peerId, (saved.get(peerId) || 0) + Number(weight === SAVE_WEIGHT) - Number(old === SAVE_WEIGHT));
    signals.set(ref, weight);
    affinity.set(peerId, interest(peerId) + weight - old);
    learn(clip);
  }

  const ordered = channels.slice().sort((a, b) => interest(b) - interest(a));
  // Reserve a place in the first three reads for an unfamiliar channel.
  const discovery = ordered.findIndex((peerId) => !interest(peerId));
  if(discovery >= 3) ordered.splice(2, 0, ...ordered.splice(discovery, 1));

  function score(clip: Clip) {
    const {peerId, date} = clip.message;
    const weights = Array.from(tags(clip), (tag) => topics.get(tag) || 0);
    const topic = Math.max(0, ...weights) + Math.min(0, ...weights);
    const shape = formats.get(format(clip)) || 0;
    const freshness = 1 / (1 + Math.max(0, now - date) / (7 * 86400));
    const reason: RecommendationReason = topic > 0 ? 'VideoPlaza.SimilarTopic' :
      saved.get(peerId) > 0 ? 'VideoPlaza.SavedChannel' : interest(peerId) > 0 ? 'VideoPlaza.WatchedChannel' :
      shape > 0 ? 'VideoPlaza.SimilarFormat' : 'VideoPlaza.Discover';
    // Diminishing returns keep a large collection of saves from dominating.
    const value = compress(interest(peerId)) + 1.5 * compress(topic) + .35 * compress(shape) + freshness;
    return {clip: clip.reason === reason ? clip : {...clip, reason}, value};
  }

  function rank(clips: Clip[], previous?: PeerId, existing = false) {
    // A page may contain a bookmark whose message wasn't cached on entry.
    clips.forEach(learn);
    const candidates = clips.filter(({doc}) => existing || !seen.has(doc.id)).map(score).sort((a, b) => b.value - a.value);
    const result: Clip[] = [];
    while(candidates.length) {
      const different = candidates.findIndex(({clip, value}) => clip.message.peerId !== previous && value >= candidates[0].value - 1.5);
      const [{clip}] = candidates.splice(Math.max(0, different), 1);
      if(result.some((item) => item.doc.id === clip.doc.id)) continue;
      result.push(clip);
      previous = clip.message.peerId;
    }
    return result;
  }

  return {channels: ordered, personalized: !!affinity.size, rank, update};
}
