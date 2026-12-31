import {bookmarkKey} from '@components/mediaViewer/videoFeed';
import {remember, type Clip, type Selection, type Sources, type Viewed, type VideoRef} from '@components/videoPlaza/queue';

// No captions, thumbnails, file locations or media bytes in local preferences.
export default class PlazaLibrary {
  private key: string;
  public history: Viewed[];
  public selection: Selection;

  constructor(private user: PeerId, private onError: () => void) {
    this.key = 'videoPlaza:' + user;
    const selection = this.read('sources');
    this.selection = {
      all: selection?.all === true,
      folders: Array.isArray(selection?.folders) ? selection.folders.filter(Number.isSafeInteger) : [],
      channels: Array.isArray(selection?.channels) ? selection.channels.filter(Number.isSafeInteger) : []
    };
    const history = this.read('history');
    this.history = Array.isArray(history) ? history.filter((ref) =>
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

  public clear() {
    this.history = [];
    this.write('history', []);
  }

  public bookmarks(sources: Sources) {
    const refs: VideoRef[] = [];
    try {
      for(const {peerId} of sources.channels) {
        const raw = localStorage.getItem(bookmarkKey(this.user, peerId));
        if(!raw) continue;
        const ids = JSON.parse(raw);
        if(Array.isArray(ids)) {
          for(const mid of ids) if(Number.isSafeInteger(mid)) refs.push({peerId, mid});
        }
      }
    } catch{
      this.onError();
    }
    return refs;
  }
}
