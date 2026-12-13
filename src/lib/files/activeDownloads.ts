import {createSignal} from 'solid-js';
import type {DownloadBlob, Progress} from '@lib/appDownloadManager';
import type {DownloadMediaOptions} from '@appManagers/apiFileManager';
import {downloadModeKey} from '@lib/files/downloadMode';
import noop from '@helpers/noop';

type Phase = 'waiting' | 'active' | 'paused' | 'failed' | 'completed';
type RecordData = {
  name: string,
  size: number,
  mediaId: string,
  source?: DownloadMediaOptions['source'],
  prefix?: string,
  fast: boolean,
  partSize?: number,
  directory?: string,
  done: number,
  phase: Phase
};

const [tasks, setTasks] = createSignal<DownloadTask[]>([]);
const histories = new Map<PeerId, Promise<void>>();
const pending = new Map<PeerId, ReturnType<typeof setTimeout>>();
const historyKey = (user: PeerId) => 'history-' + downloadModeKey(user);

export function downloads(user: PeerId) {
  return tasks().filter((task) => task.user === user);
}

export function loadDownloads(user: PeerId) {
  if(!user || histories.has(user)) return histories.get(user);
  const loading = import('@lib/files/downloadPreferences').then(async({downloadHistory}) => {
    const rows = await downloadHistory.read<RecordData>(historyKey(user));
    if(!rows || histories.get(user) !== loading) return;
    const restored = rows.map((row) => new DownloadTask(user, {
      ...row, phase: row.phase === 'completed' ? 'completed' : 'paused'
    }));
    setTasks((list) => [...restored, ...list]);
  }).catch(noop);
  histories.set(user, loading);
  return loading;
}

function persist(user: PeerId, delay = 0) {
  if(!user || (delay && pending.has(user))) return;
  clearTimeout(pending.get(user));
  pending.set(user, setTimeout(async() => {
    pending.delete(user);
    const loading = loadDownloads(user);
    await loading;
    const {downloadHistory} = await import('@lib/files/downloadPreferences');
    if(histories.get(user) !== loading) return;
    // Never serialize Telegram media, access hashes, message bodies or directory handles.
    const rows = downloads(user).map((task) => task.record());
    await downloadHistory.write(historyKey(user), rows).catch(noop);
  }, delay));
}

export function cancelDownloads(user: PeerId, selection: DownloadTask[]) {
  // A transfer may have completed while the confirmation was open.
  const cancelled = new Set(selection.filter((task) => task.user === user && task.phase() !== 'completed'));
  for(const task of cancelled) task.pause();
  setTasks((list) => list.filter((task) => !cancelled.has(task)));
  persist(user);
}

export function forgetDownloads(user: PeerId, logout = false) {
  if(logout) {
    downloads(user).forEach((task) => task.pause());
    clearTimeout(pending.get(user));
    pending.delete(user);
    histories.delete(user);
    import('@lib/files/downloadPreferences').then(({downloadHistory}) =>
      downloadHistory.write(historyKey(user), [])).catch(noop);
  }
  setTasks((list) => list.filter((task) => task.user !== user || (!logout && task.phase() !== 'completed')));
  if(!logout) persist(user);
}

export class DownloadTask {
  private state = createSignal<Phase>('waiting');
  private stats = createSignal({done: 0, total: 0, speed: 0, at: 0});
  public phase = this.state[0];
  public progress = this.stats[0];
  public transfer?: DownloadBlob;
  public retry?: () => void;
  public prioritize?: () => void;
  private lastTime = 0;
  private previous = 0;
  private rate = 0;

  constructor(public user: PeerId, public data: RecordData) {
    this.state[1](data.phase);
    this.stats[1]({done: data.done, total: data.size, speed: 0, at: 0});
  }

  public record(): RecordData {
    const {done, total} = this.progress();
    return {...this.data, phase: this.phase(), done, size: total};
  }

  public set(phase: Phase) {
    this.state[1](phase);
    if(phase === 'completed') {
      this.retry = undefined;
      this.prioritize = undefined;
      this.transfer = undefined;
      setTasks((list) => {
        const other = list.filter((task) => task !== this);
        const expired = new Set(other.filter((task) => task.user === this.user && task.phase() === 'completed').slice(0, -99));
        return [...other.filter((task) => !expired.has(task)), this];
      });
    }
    persist(this.user);
  }

  public start() {
    this.lastTime = performance.now();
    this.previous = this.rate = 0;
    this.stats[1]({done: 0, total: this.data.size, speed: 0, at: this.lastTime});
    this.set('active');
  }

  public update({done, total, reused}: Progress, at = performance.now()) {
    if(this.phase() !== 'active') return;
    const received = done - (reused || 0);
    const elapsed = at - this.lastTime;
    if(elapsed >= 400) {
      const rate = Math.max(0, (received - this.previous) * 1000 / elapsed);
      this.rate = this.rate ? this.rate * .6 + rate * .4 : rate;
      this.previous = received;
      this.lastTime = at;
    }
    this.stats[1]({done, total, speed: Math.round(this.rate), at});
    persist(this.user, 1500);
  }

  public pause() {
    if(this.phase() !== 'active' && this.phase() !== 'waiting') return;
    this.set('paused');
    this.transfer?.cancel?.();
    this.transfer = undefined;
    this.prioritize = undefined;
  }

  public remove() {
    this.pause();
    setTasks((list) => list.filter((task) => task !== this));
    persist(this.user);
  }

  public first() {
    this.prioritize?.();
    setTasks((list) => [this, ...list.filter((task) => task !== this)]);
  }
}

export function registerDownload(user: PeerId, data: Omit<RecordData, 'phase' | 'done'>) {
  void loadDownloads(user);
  const interrupted = downloads(user).find((task) =>
    (task.phase() === 'paused' || task.phase() === 'failed') &&
    task.data.mediaId === data.mediaId && task.data.fast === data.fast &&
    task.data.source?.peerId === data.source?.peerId && task.data.source?.mid === data.source?.mid);
  if(interrupted) {
    Object.assign(interrupted.data, data);
    return interrupted;
  }
  const task = new DownloadTask(user, {...data, done: 0, phase: 'waiting'});
  setTasks((list) => [...list, task]);
  persist(user);
  return task;
}
