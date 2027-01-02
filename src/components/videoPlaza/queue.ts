import type {MyDocument} from '@appManagers/appDocsManager';
import type {MyMessage} from '@appManagers/appMessagesManager';
import type {Message} from '@layer';
import type DialogsStorage from '@lib/storages/dialogs';
import type {WatchStats} from '@components/videoPlaza/watch';

export const PAGE = 12;
const CONCURRENCY = 3;

export type Sources = Awaited<ReturnType<DialogsStorage['getVideoPlazaSources']>>;
export type Source = Sources['peers'][number];
// The existing "all" preference continues to mean all channels only.
export type Selection = {all: boolean, allGroups: boolean, folders: number[], channels: PeerId[], groups: PeerId[]};
export type Filters = {
  random: boolean,
  unseen: boolean,
  vertical: boolean,
  maxDuration: number,
  maxSize: number,
  days: number
};
export type VideoRef = {peerId: PeerId, mid: number};
export type Viewed = VideoRef & {id: DocId, watch?: WatchStats};
export type RecommendationReason = 'VideoPlaza.SavedChannel' | 'VideoPlaza.WatchedChannel' |
  'VideoPlaza.SimilarTopic' | 'VideoPlaza.SimilarFormat' | 'VideoPlaza.Discover';
export type Clip = {message: Message.message, doc: MyDocument, reason?: RecommendationReason};
export type PlazaFeedback = {
  ignored: (clip: Clip) => boolean;
  toggle: (clip: Clip) => void;
  update: (clip: Clip, saved: boolean, stats?: WatchStats) => void;
};
export type Page = {messages: MyMessage[], next?: number};
export type ReadPage = (peerId: PeerId, offsetId: number, limit: number) => Promise<Page>;

export function selectSources(sources: Sources, selection: Selection) {
  const channels = new Set(selection.channels);
  const groups = new Set(selection.groups);
  const folders = new Set(selection.folders);
  return sources.peers.filter(({peerId, kind, folders: membership}) =>
    (kind === 'groups' ? selection.allGroups || groups.has(peerId) : selection.all || channels.has(peerId)) ||
    membership.some((id) => folders.has(id))
  ).map(({peerId}) => peerId);
}

export function matches(clip: Clip, filters: Filters, seen: Set<DocId>, now: number) {
  const {message, doc} = clip;
  return !(filters.unseen && seen.has(doc.id)) &&
    (!filters.vertical || doc.h > doc.w) &&
    (!filters.maxDuration || doc.duration <= filters.maxDuration) &&
    (!filters.maxSize || doc.size <= filters.maxSize * 1024 * 1024) &&
    (!filters.days || message.date >= now - filters.days * 86400);
}

export function remember(history: Viewed[], clip: Clip): Viewed[] {
  const {message: {peerId, mid}, doc: {id}} = clip;
  return [{peerId, mid, id}, ...history.filter((item) => item.id !== id &&
    (item.peerId !== peerId || item.mid !== mid))].slice(0, 200);
}

function shuffle<T>(items: T[]) {
  for(let i = items.length - 1; i > 0; --i) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export type Batch = {messages: MyMessage[], more: boolean, failed: boolean};

// Each source has its own Telegram cursor. Move unfinished sources to the
// back, so even a large folder starts playing after three requests.
export function channelPages(ids: PeerId[], read: ReadPage, random: boolean) {
  const pending = Array.from(new Set(ids), (peerId) => ({peerId, offset: 0}));
  if(random) shuffle(pending);
  return async(): Promise<Batch> => {
    const sources = pending.splice(0, CONCURRENCY);
    const limit = Math.ceil(PAGE / (sources.length || 1));
    const pages = await Promise.allSettled(sources.map(({peerId, offset}) => read(peerId, offset, limit)));
    const rows: MyMessage[][] = [];
    let failed = false;
    pages.forEach((result, index) => {
      if(result.status === 'rejected') {
        failed = true;
        return;
      }
      const {peerId, offset} = sources[index];
      const {messages, next} = result.value;
      rows.push(messages.filter((message) => message?.peerId === peerId));
      if(next && (!offset || next < offset)) pending.push({peerId, offset: next});
    });
    const messages: MyMessage[] = [];
    for(let i = 0; rows.some((row) => i < row.length); i++) {
      for(const row of rows) if(row[i]) messages.push(row[i]);
    }
    return {messages: random ? shuffle(messages) : messages, more: !!pending.length, failed};
  };
}

// Bookmarks and history are local references only. Resolve a page on demand,
// preserving its order even if the individual channels respond out of order.
export function savedPages(refs: VideoRef[], resolve: (ref: VideoRef) => Promise<MyMessage>) {
  let cursor = 0;
  return async(): Promise<Batch> => {
    const slice = refs.slice(cursor, cursor + PAGE);
    cursor += slice.length;
    const messages: MyMessage[] = [];
    let failed = false;
    for(let i = 0; i < slice.length; i += CONCURRENCY) {
      const results = await Promise.allSettled(slice.slice(i, i + CONCURRENCY).map(resolve));
      for(const result of results) {
        if(result.status === 'rejected') failed = true;
        else if(result.value) messages.push(result.value);
      }
    }
    return {messages, more: cursor < refs.length, failed};
  };
}

export class PlazaQueue {
  public readonly items: Clip[] = [];
  public more = true;
  public failed = false;
  private ids = new Set<DocId>();
  private loading?: Promise<void>;
  private disposed = false;
  private frontier = -1;

  constructor(
    private batch: () => Promise<Batch>,
    private toClip: (message: MyMessage) => Clip | undefined,
    private change: () => void,
    public played: (clip: Clip) => void,
    public preloadLimit: (peerId: PeerId) => number,
    private rank?: (clips: Clip[], previous?: PeerId, existing?: boolean) => Clip[],
    public feedback?: PlazaFeedback
  ) {}

  public get busy() {
    return !!this.loading;
  }

  public dispose() {
    this.disposed = true;
  }

  public visit(index: number) {
    this.frontier = Math.max(this.frontier, index);
  }

  public rerank() {
    if(!this.rank || this.disposed || this.frontier < 0) return;
    // Keep back/forward navigation stable. Bound work even after a long session.
    const start = this.frontier + 1;
    const upcoming = this.items.slice(start, start + PAGE * 2);
    if(!upcoming.length) return;
    const ordered = this.rank(upcoming, this.items[this.frontier].message.peerId, true);
    if(ordered.every((clip, index) => clip === upcoming[index])) return;
    this.items.splice(start, upcoming.length, ...ordered);
    this.change();
  }

  public leaveViewer() {
    if(!this.rank || this.disposed || !this.feedback) return;
    // Disliked clips remain reachable for undo by stepping back until close.
    for(let i = this.frontier; i >= 0; --i) {
      if(this.feedback.ignored(this.items[i])) this.items.splice(i, 1);
    }
    this.frontier = -1;
    this.change();
  }

  public load(): Promise<void> {
    if(this.loading) return this.loading;
    if(this.disposed || !this.more) return Promise.resolve();
    this.loading = this.extend().catch(() => {
      this.failed = true;
    }).finally(() => {
      this.loading = undefined;
      if(!this.disposed) this.change();
    });
    this.change();
    return this.loading;
  }

  private async extend() {
    const start = this.items.length;
    // Bound scans when filters match nothing. A further explicit step can continue.
    for(let n = 0; n < 4 && this.more && this.items.length === start; n++) {
      const page = await this.batch();
      if(this.disposed) return;
      this.failed ||= page.failed;
      this.more = page.more;
      const clips = page.messages.map(this.toClip).filter((clip) => clip && !this.ids.has(clip.doc.id));
      // Only rank incoming clips. Never move a card or the viewer's current position.
      const ordered = this.rank ? this.rank(clips, this.items[start - 1]?.message.peerId) : clips;
      for(const clip of ordered) {
        if(this.ids.has(clip.doc.id)) continue;
        this.ids.add(clip.doc.id);
        this.items.push(clip);
      }
      if(page.failed) break;
    }
  }
}
