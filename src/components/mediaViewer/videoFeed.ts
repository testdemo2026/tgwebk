import type {MyMessage} from '@appManagers/appMessagesManager';
import type {MyDocument} from '@appManagers/appDocsManager';
import type {MediaSearchContext} from '@components/appMediaPlaybackController';
import getDocumentURL from '@appManagers/utils/docs/getDocumentURL';
import isMessageRestricted, {isMessageSensitive} from '@appManagers/utils/messages/isMessageRestricted';
import Button, {replaceButtonIcon} from '@components/button';
import I18n, {LangPackKey} from '@lib/langPack';
import apiManagerProxy from '@lib/apiManagerProxy';
import type {Clip} from '@components/videoPlaza/queue';

export function plazaClip(message: MyMessage): Clip | undefined {
  if(message?._ !== 'message' || message.media?._ !== 'messageMediaDocument' || message.media.pFlags?.spoiler) return;
  const doc = feedVideo(message, {peerId: message.peerId, inputFilter: {_: 'inputMessagesFilterVideo'}, skipSensitive: true});
  if(doc) return {message, doc};
}

export function bookmarkKey(user: PeerId, peerId: PeerId, threadId?: number, monoforumThreadId?: PeerId) {
  return ['videoFeed', user, peerId, threadId, monoforumThreadId].join(':');
}

export function feedVideo(message: MyMessage, context: MediaSearchContext): MyDocument | undefined {
  if(!context?.peerId || context.folderId !== undefined || context.useSearch === false || context.isScheduled ||
    message?._ !== 'message' || message.peerId !== context.peerId || message.pFlags.sponsored ||
    message.media?._ !== 'messageMediaDocument' || message.media.ttl_seconds ||
    isMessageRestricted(message) || (context.skipSensitive && isMessageSensitive(message))) return;
  const doc = message.media.document as MyDocument;
  if(doc?.type === 'video') return doc;
}

// Keep inertia from a trackpad gesture from advancing several slides.
export function feedWheel() {
  let distance = 0, last = -Infinity, fired = false;
  return (event: WheelEvent) => {
    if(event.timeStamp - last > 180 || distance * event.deltaY < 0) {
      distance = 0;
      fired = false;
    }
    last = event.timeStamp;
    distance += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 600 : 1);
    if(fired || Math.abs(distance) < 36) return;
    fired = true;
    return distance > 0 ? 1 : -1;
  };
}

function label(button: HTMLButtonElement, key: LangPackKey) {
  button.title = I18n.format(key, true);
  button.setAttribute('aria-label', button.title);
}

export default class VideoFeed {
  public readonly wheel = feedWheel();
  public readonly rail = document.createElement('div');
  private readonly status = document.createElement('div');
  private readonly star: HTMLButtonElement;
  private readonly dislike?: HTMLButtonElement;
  private readonly bookmarks: HTMLButtonElement;
  private readonly auto: HTMLButtonElement;
  private storageKey: string;
  private timeout: number;
  private preloadTimer: number;
  private preloadId: DocId;
  private request: AbortController;
  private current: number;
  private win: Window;
  public autoAdvance = true;

  constructor(
    host: HTMLElement,
    private user: PeerId,
    public readonly original: MediaSearchContext,
    public readonly reverse: boolean,
    public readonly step: (direction: number, bookmark?: number) => void,
    private plaza?: {toggle: () => void, bookmark: () => void}
  ) {
    this.win = host.ownerDocument.defaultView;
    const {peerId, threadId, monoforumThreadId} = original;
    this.storageKey = bookmarkKey(user, peerId, threadId, monoforumThreadId);
    this.rail.className = 'video-feed-rail';
    this.status.className = 'video-feed-status';
    this.status.setAttribute('role', 'status');
    const action = (icon: Icon, key: LangPackKey, click: () => void) => {
      const button = Button('btn-icon', {icon, noRipple: true});
      label(button, key);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if(event.detail) button.blur();
        click();
      });
      this.rail.append(button);
      return button;
    };
    action('arrow_up', 'VideoFeed.Previous', () => step(-1));
    this.star = action('star', 'VideoFeed.Save', () => this.toggleBookmark());
    this.star.classList.add('video-feed-star');
    this.bookmarks = action('savedmessages', 'VideoFeed.Bookmarks', () => {
      const ids = this.read();
      const next = ids[ids.indexOf(this.current) + 1] ?? ids[0];
      if(next && next !== this.current) step(1, next);
    });
    if(plaza) {
      this.bookmarks.remove();
      this.dislike = action('dislike', 'VideoPlaza.NotInterested', plaza.toggle);
      this.dislike.classList.add('video-feed-dislike');
    }
    this.auto = action('play_filled', 'VideoFeed.Auto', () => {
      this.autoAdvance = !this.autoAdvance;
      this.auto.setAttribute('aria-pressed', String(this.autoAdvance));
      this.notify(this.autoAdvance ? 'VideoFeed.AutoOn' : 'VideoFeed.AutoOff');
    });
    this.auto.setAttribute('aria-pressed', 'true');
    action('arrow_down', 'VideoFeed.Next', () => step(1));
    host.append(this.rail, this.status);
    this.notify('VideoFeed.Hint');
  }

  public notify(key: LangPackKey) {
    this.win.clearTimeout(this.timeout);
    this.status.textContent = I18n.format(key, true);
    this.timeout = this.win.setTimeout(() => this.status.textContent = '', 2200);
  }

  public get saved() {
    return this.star.getAttribute('aria-pressed') === 'true';
  }

  public setIgnored(ignored: boolean) {
    this.dislike.setAttribute('aria-pressed', String(ignored));
    label(this.dislike, ignored ? 'VideoPlaza.UndoDismiss' : 'VideoPlaza.NotInterested');
  }

  private read(): number[] {
    try {
      const ids = JSON.parse(this.win.localStorage.getItem(this.storageKey) || '[]');
      if(Array.isArray(ids)) return ids.filter(Number.isSafeInteger);
    } catch{}
    return [];
  }

  public show(mid: number, peerId?: PeerId) {
    if(peerId) this.storageKey = bookmarkKey(this.user, peerId);
    this.current = mid;
    const ids = this.read();
    const saved = ids.includes(mid);
    replaceButtonIcon(this.star, saved ? 'star_filled' : 'star');
    label(this.star, saved ? 'VideoFeed.Remove' : 'VideoFeed.Save');
    this.star.setAttribute('aria-pressed', String(saved));
    this.bookmarks.disabled = !ids.some((id) => id !== mid);
  }

  public toggleBookmark(removeOnly?: number) {
    const mid = removeOnly ?? this.current;
    const ids = this.read();
    const index = ids.indexOf(mid);
    if(removeOnly !== undefined && index === -1) return;
    if(index === -1) ids.unshift(mid);
    else ids.splice(index, 1);
    try {
      if(ids.length) this.win.localStorage.setItem(this.storageKey, JSON.stringify(ids));
      else this.win.localStorage.removeItem(this.storageKey);
      this.show(this.current);
      this.plaza?.bookmark();
    } catch{
      this.notify('VideoFeed.StorageError');
    }
  }

  public preload(doc?: MyDocument, limit = 0) {
    if(doc && (!doc.supportsStreaming || !limit || doc.size > limit)) doc = undefined;
    if(this.preloadId === doc?.id) return;
    this.win.clearTimeout(this.preloadTimer);
    this.request?.abort();
    this.preloadId = doc?.id;
    if(!doc) return;
    this.preloadTimer = this.win.setTimeout(() => {
      if(!apiManagerProxy.isServiceWorkerOnline() || this.win.document.hidden) return;
      this.request = new AbortController();
      void fetch(getDocumentURL(doc), {
        signal: this.request.signal,
        headers: {'X-Tweb-Preload': 'start', Range: 'bytes=0-'},
        mode: 'same-origin'
      }).catch(() => {});
    }, 450);
  }

  public destroy() {
    this.preload();
    this.win.clearTimeout(this.timeout);
    this.rail.remove();
    this.status.remove();
  }
}
