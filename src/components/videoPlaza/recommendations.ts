import type {Clip, RecommendationReason, VideoRef, Viewed} from '@components/videoPlaza/queue';

const key = ({peerId, mid}: Partial<VideoRef>) => peerId + ':' + mid;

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

// Snapshot the account's signals on entry or refresh. The cache lookup is local:
// never fetch old messages just to learn their tags, length or orientation.
export function recommendations(
  channels: PeerId[],
  history: Viewed[],
  bookmarks: VideoRef[],
  cached: (ref: VideoRef) => Clip | undefined,
  now: number
) {
  const selected = new Set(channels);
  const seen = new Set(history.map(({id}) => id));
  const signals = new Map<string, number>();
  const saved = new Map<PeerId, number>();
  const affinity = new Map<PeerId, number>();
  const topics = new Map<string, number>();
  const formats = new Map<string, number>();
  const learned = new Set<string>();

  function learn(clip: Clip) {
    const ref = key(clip.message);
    const weight = signals.get(ref);
    if(!weight) return;
    seen.add(clip.doc.id);
    if(learned.has(ref)) return;
    learned.add(ref);
    const shape = format(clip);
    if(shape) formats.set(shape, (formats.get(shape) || 0) + weight);
    for(const tag of tags(clip)) topics.set(tag, (topics.get(tag) || 0) + weight);
  }

  function signal(ref: VideoRef, weight: number, useCache = true) {
    if(signals.has(key(ref))) return;
    signals.set(key(ref), weight);
    affinity.set(ref.peerId, (affinity.get(ref.peerId) || 0) + weight);
    if(!useCache) return;
    const clip = cached(ref);
    if(clip && key(clip.message) === key(ref)) learn(clip);
  }

  // A save outweighs a single play. Count a saved play only once. History is
  // newest-first, so its contribution halves every 20 distinct videos.
  let samples = 0;
  for(const ref of bookmarks) {
    if(!selected.has(ref.peerId)) continue;
    const count = saved.get(ref.peerId) || 0;
    // Bookmark lists are unbounded. Sample only recent saves for topic matching.
    const sample = count < 10 && samples < 200;
    if(sample) samples++;
    signal(ref, 4, sample);
    saved.set(ref.peerId, count + 1);
  }
  history.forEach((ref, index) => {
    if(selected.has(ref.peerId)) signal(ref, 2 ** (-index / 20));
  });

  const interest = (peerId: PeerId) => affinity.get(peerId) || 0;
  const ordered = channels.slice().sort((a, b) => interest(b) - interest(a));
  // Reserve a place in the first three reads for an unfamiliar channel.
  const discovery = ordered.findIndex((peerId) => !interest(peerId));
  if(discovery >= 3) ordered.splice(2, 0, ...ordered.splice(discovery, 1));

  function score(clip: Clip) {
    const {peerId, date} = clip.message;
    const topic = Math.max(0, ...Array.from(tags(clip), (tag) => topics.get(tag) || 0));
    const shape = formats.get(format(clip)) || 0;
    const freshness = 1 / (1 + Math.max(0, now - date) / (7 * 86400));
    const reason: RecommendationReason = topic ? 'VideoPlaza.SimilarTopic' :
      saved.has(peerId) ? 'VideoPlaza.SavedChannel' : interest(peerId) ? 'VideoPlaza.WatchedChannel' :
      shape ? 'VideoPlaza.SimilarFormat' : 'VideoPlaza.Discover';
    // Diminishing returns keep a large collection of saves from dominating.
    const value = Math.log1p(interest(peerId)) + 1.5 * Math.log1p(topic) + .35 * Math.log1p(shape) + freshness;
    return {clip: {...clip, reason}, value};
  }

  function rank(clips: Clip[], previous?: PeerId) {
    // A page may contain a bookmark whose message wasn't cached on entry.
    clips.forEach(learn);
    const candidates = clips.filter(({doc}) => !seen.has(doc.id)).map(score).sort((a, b) => b.value - a.value);
    const result: Clip[] = [];
    while(candidates.length) {
      const different = candidates.findIndex(({clip}) => clip.message.peerId !== previous);
      const [{clip}] = candidates.splice(Math.max(0, different), 1);
      if(result.some((item) => item.doc.id === clip.doc.id)) continue;
      result.push(clip);
      previous = clip.message.peerId;
    }
    return result;
  }

  return {channels: ordered, personalized: !!affinity.size, rank};
}
