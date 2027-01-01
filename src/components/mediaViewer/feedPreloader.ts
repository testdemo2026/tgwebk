import type {MyDocument} from '@appManagers/appDocsManager';
import getDocumentURL from '@appManagers/utils/docs/getDocumentURL';

type Connection = EventTarget & {saveData?: boolean, effectiveType?: string};

// One speculative read at a time. Only keep recent IDs here: the service worker
// owns the media bytes, account isolation, encryption and cache eviction.
export default class FeedPreloader {
  private candidates: MyDocument[] = [];
  private recent = new Map<DocId, number>();
  private request?: {id: DocId, controller: AbortController};
  private timer?: number;
  private video?: HTMLVideoElement;
  private listeners?: AbortController;
  private win: Window;
  private connection?: Connection;
  private ready = false;
  private disposed = false;

  constructor(private available: () => boolean) {}

  public attach(video: HTMLVideoElement, id: DocId) {
    if(this.disposed) return;
    this.listeners?.abort();
    this.stop();
    this.ready = false;
    this.video = video;
    this.win = video.ownerDocument.defaultView;
    this.connection = (this.win.navigator as Navigator & {connection?: Connection}).connection;
    this.listeners = new AbortController();
    const options = {signal: this.listeners.signal};
    const playing = () => {
      this.ready = true;
      this.remember(id);
      this.schedule();
    };
    const suspend = () => {
      this.ready = false;
      this.stop();
    };
    video.addEventListener('playing', playing, options);
    for(const event of ['pause', 'waiting', 'seeking', 'ended', 'error']) video.addEventListener(event, suspend, options);
    video.ownerDocument.addEventListener('visibilitychange', this.schedule, options);
    this.connection?.addEventListener('change', this.schedule, options);
    this.win.addEventListener('online', this.schedule, options);
    this.win.addEventListener('offline', this.schedule, options);
    if(!video.paused && video.readyState >= video.HAVE_FUTURE_DATA) playing();
  }

  public plan(docs: MyDocument[], limit: number) {
    if(this.disposed) return;
    this.candidates = docs.filter((doc) => doc?.supportsStreaming && doc.size > 0 && doc.size <= limit);
    this.schedule();
  }

  private remember(id: DocId, ttl = 60000) {
    this.recent.delete(id);
    this.recent.set(id, Date.now() + ttl);
    if(this.recent.size > 8) this.recent.delete(this.recent.keys().next().value);
  }

  private stop() {
    this.win?.clearTimeout(this.timer);
    this.timer = undefined;
    this.request?.controller.abort();
    this.request = undefined;
  }

  private canLoad() {
    const network = this.connection;
    return !this.disposed && this.ready && !this.video.paused && !this.video.ownerDocument.hidden &&
      this.win.navigator.onLine !== false && !network?.saveData && !network?.effectiveType?.includes('2g') && this.available();
  }

  private nearby() {
    return this.candidates.slice(0, this.connection?.effectiveType === '3g' ? 1 : 3);
  }

  private next() {
    const now = Date.now();
    return this.nearby().find(({id}) => !(this.recent.get(id) > now));
  }

  private schedule = () => {
    if(!this.canLoad()) return this.stop();
    const slow = this.connection?.effectiveType === '3g';
    if(this.request && !this.nearby().some(({id}) => id === this.request.id)) this.stop();
    if(this.request || this.timer !== undefined || !this.next()) return;
    this.timer = this.win.setTimeout(async() => {
      this.timer = undefined;
      if(!this.canLoad()) return;
      // The feed may have reranked or the connection changed during the delay.
      if(slow !== (this.connection?.effectiveType === '3g')) return this.schedule();
      const doc = this.next();
      if(!doc) return;
      const request = this.request = {id: doc.id, controller: new AbortController()};
      let warmed = false;
      try {
        const headers = new Headers({'X-Tweb-Preload': 'start', Range: 'bytes=0-'});
        if(!slow && doc.mime_type === 'video/mp4') headers.set('X-Tweb-Index', 'mp4');
        const response = await this.win.fetch(getDocumentURL(doc), {
          signal: request.controller.signal, headers, mode: 'same-origin'
        });
        warmed = response.status === 204;
        if(!warmed) await response.body?.cancel();
      } catch{
        // Playback remains independent of speculative requests.
      } finally {
        if(this.request === request) {
          this.request = undefined;
          this.remember(doc.id, warmed ? 60000 : 3000);
          this.schedule();
        }
      }
    }, slow ? 500 : 120);
  };

  public destroy() {
    this.disposed = true;
    this.listeners?.abort();
    this.stop();
    this.candidates = [];
    this.recent.clear();
    this.video = undefined;
  }
}
