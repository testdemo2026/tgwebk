import {bookmarkKey} from '@components/mediaViewer/videoFeed';
import {remember, type Clip, type Selection, type Viewed, type VideoRef} from '@components/videoPlaza/queue';
import type {WatchStats} from '@components/videoPlaza/watch';

// No captions, thumbnails, file locations or media bytes in local preferences.
export default class PlazaLibrary {
  private key: string;
  public history: Viewed[];
  public dismissed: Viewed[];
  public selection: Selection;

  constructor(private user: PeerId, private onError: () => void) {
    this.key = 'videoPlaza:' + user;
    const selection = this.read('sources');
    this.selection = {
      all: selection?.all === true,
      allGroups: selection?.allGroups === true,
      groups: Array.isArray(selection?.groups) ? selection.groups.filter(Number.isSafeInteger) : [],
      folders: Array.isArray(selection?.folders) ? selection.folders.filter(Number.isSafeInteger) : [],
      channels: Array.isArray(selection?.channels) ? selection.channels.filter(Number.isSafeInteger) : []
    };
    this.history = this.readRefs('history');
    this.dismissed = this.readRefs('dismissed');
  }

  private readRefs(name: string): Viewed[] {
    const history = this.read(name);
    return Array.isArray(history) ? history.filter((ref) =>
      Number.isSafeInteger(ref?.peerId) && Number.isSafeInteger(ref.mid) && !!ref.id
    ).slice(0, 200) : [];
  }

  private read(name: string) {
    try {
      return JSON.parse(localStorage.getItem(this.key + ':' + name));
    } catch{
      return undefined;
    }
  }

  private write(name: string, value: Selection | Viewed[]) {
    try {
      localStorage.setItem(this.key + ':' + name, JSON.stringify(value));
    } catch{
      this.onError();
    }
  }

  public select(selection: Selection) {
    this.selection = selection;
    this.write('sources', selection);
  }

  public record(clip: Clip) {
    this.history = remember(this.history, clip);
    this.write('history', this.history);
  }

  public progress(clip: Clip, watch: WatchStats) {
    const current = this.history[0];
    if(current?.id !== clip.doc.id || current.peerId !== clip.message.peerId || current.mid !== clip.message.mid) return;
    const old = current.watch;
    if(old?.seconds === watch.seconds && old.completion === watch.completion && old.skipped === watch.skipped) return;
    current.watch = watch;
    this.write('history', this.history);
  }

  public ignored(clip: Clip) {
    return this.dismissed.some(({id}) => id === clip.doc.id);
  }

  public toggle(clip: Clip) {
    this.dismissed = this.ignored(clip) ? this.dismissed.filter(({id}) => id !== clip.doc.id) : remember(this.dismissed, clip);
    this.write('dismissed', this.dismissed);
  }

  public restore() {
    this.dismissed = [];
    this.write('dismissed', []);
  }

  public clear() {
    this.history = [];
    this.write('history', []);
  }

  public bookmarks(channels: Iterable<PeerId>) {
    const refs: VideoRef[] = [];
    for(const peerId of channels) {
      try {
        const raw = localStorage.getItem(bookmarkKey(this.user, peerId));
        if(!raw) continue;
        const ids = JSON.parse(raw);
        if(Array.isArray(ids)) {
          for(const mid of ids) if(Number.isSafeInteger(mid)) refs.push({peerId, mid});
        }
      } catch{
        this.onError();
      }
    }
    return refs;
  }
}
