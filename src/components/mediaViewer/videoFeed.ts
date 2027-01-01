import type {MyMessage} from '@appManagers/appMessagesManager';
import type {MyDocument} from '@appManagers/appDocsManager';
import type {MediaSearchContext} from '@components/appMediaPlaybackController';
import FeedPreloader from '@components/mediaViewer/feedPreloader';
import rootScope from '@lib/rootScope';
import isMessageRestricted, {isMessageSensitive} from '@appManagers/utils/messages/isMessageRestricted';
import Button, {replaceButtonIcon} from '@components/button';
import Icon from '@components/icon';
import type {PlazaGestures} from '@lib/mediaPlayer/plazaGestures';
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
  private flash?: HTMLElement;
  private flashTimer: number;
  public readonly preloader = new FeedPreloader(() => this.user === rootScope.myId && apiManagerProxy.isServiceWorkerOnline());
  private current: number;
  private win: Window;
  public autoAdvance = true;

  constructor(
    host: HTMLElement,
    private user: PeerId,
    public readonly original: MediaSearchContext,
    public readonly reverse: boolean,
    public readonly step: (direction: number, bookmark?: number) => void,
    private plaza?: {toggle: () => void, bookmark: () => void, busy: () => boolean}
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
    this.notify(plaza ? 'VideoPlaza.Gestures' : 'VideoFeed.Hint');
  }

  public gestures(blocked: () => boolean): PlazaGestures | undefined {
    if(!this.plaza) return;
    return {
      blocked: () => this.user !== rootScope.myId || this.plaza.busy() || blocked(),
      bookmark: (x, y) => {
        if(!this.updateBookmark('save')) return;
        this.notify('VideoPlaza.Bookmarked');
        this.clearFlash();
        const flash = this.flash = Icon('star_filled', 'video-plaza-flash');
        flash.style.left = x + 'px';
        flash.style.top = y + 'px';
        this.rail.after(flash);
        this.flashTimer = this.win.setTimeout(() => this.clearFlash(), 650);
      },
      showSpeed: (rate) => {
        this.win.clearTimeout(this.timeout);
        this.status.classList.toggle('video-plaza-speed', !!rate);
        this.status.replaceChildren();
        if(rate) {
          const value = this.status.ownerDocument.createElement('bdi');
          value.dir = 'ltr';
          value.textContent = rate + '×';
          this.status.append(Icon('fast_forward_filled'), value);
        }
      }
    };
  }

  private clearFlash() {
    this.win.clearTimeout(this.flashTimer);
    this.flash?.remove();
    this.flash = undefined;
  }

  public notify(key: LangPackKey) {
    this.win.clearTimeout(this.timeout);
    this.status.classList.remove('video-plaza-speed');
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
    this.clearFlash();
    if(this.plaza && this.current !== undefined) this.status.textContent = '';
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
    this.updateBookmark(removeOnly === undefined ? 'toggle' : 'remove', removeOnly);
  }

  private updateBookmark(action: 'toggle' | 'save' | 'remove', mid = this.current) {
    const ids = this.read();
    const index = ids.indexOf(mid);
    if(action === 'save' && index !== -1) {
      if(!this.saved) this.show(mid);
      return true;
    }
    if(action === 'remove' && index === -1) return false;
    if(index === -1) ids.unshift(mid);
    else ids.splice(index, 1);
    try {
      if(ids.length) this.win.localStorage.setItem(this.storageKey, JSON.stringify(ids));
      else this.win.localStorage.removeItem(this.storageKey);
      this.show(this.current);
      this.plaza?.bookmark();
      return true;
    } catch{
      this.notify('VideoFeed.StorageError');
      return false;
    }
  }

  public destroy() {
    this.clearFlash();
    this.preloader.destroy();
    this.win.clearTimeout(this.timeout);
    this.rail.remove();
    this.status.remove();
  }
}
