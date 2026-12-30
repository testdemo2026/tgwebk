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
  upload?: boolean,
  guangyaId?: string,
  source?: DownloadMediaOptions['source'],
  prefix?: string,
  fast: boolean,
  partSize?: number,
  directory?: string,
  done: number,
  phase: Phase
};

export type TransferControl = (action: 'pause' | 'resume' | 'cancel' | 'priority') => void;
// Export checkpoints and both history flags are already durable in the desktop store.
const [exportsToTelegram, setExportsToTelegram] = createSignal<DownloadTask[]>([]);
export function syncExportUploads(rows: DownloadTask[]) {
  setExportsToTelegram(rows);
}

const [linked, setLinked] = createSignal<DownloadTask[]>([]);
const [tasks, setTasks] = createSignal<DownloadTask[]>([]);
const histories = new Map<PeerId, Promise<void>>();
const pending = new Map<PeerId, ReturnType<typeof setTimeout>>();
const historyKey = (user: PeerId) => 'history-' + downloadModeKey(user);

export function downloads(user: PeerId) {
  return [...tasks(), ...linked(), ...exportsToTelegram()].filter((task) => task.user === user);
}

export function activeDownloads(user: PeerId) {
  return downloads(user).filter(task => {
    const phase = task.phase();
    return phase === 'active' || phase === 'waiting';
  });
}

export function downloadIndicator(user: PeerId) {
  let count = 0, done = 0, total = 0;
  for(const task of activeDownloads(user)) {
    const progress = task.progress();
    ++count;
    done += progress.done;
    total += progress.total;
  }
  return {count, angle: total ? Math.round(360 * done / total) : 0};
}

export function totalDownloadSpeed(tasks: DownloadTask[], now: number) {
  return tasks.reduce((sum, task) => {
    if(task.phase() !== 'active') return sum;
    const {at, speed} = task.progress();
    return sum + (now - at < 4000 ? speed : 0);
  }, 0);
}

export function loadDownloads(user: PeerId) {
  if(!user || histories.has(user)) return histories.get(user);
  const loading = import('@lib/files/downloadPreferences').then(async({downloadHistory}) => {
    const rows = await downloadHistory.read<RecordData>(historyKey(user));
    if(!rows || histories.get(user) !== loading) return;
    const restored = rows.map((row) => new DownloadTask(user, {
      ...row, phase: row.phase === 'completed' ? 'completed' : row.upload ? 'failed' : 'paused'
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
    const rows = tasks().filter(task => task.user === user).map((task) => task.record());
    await downloadHistory.write(historyKey(user), rows).catch(noop);
  }, delay));
}

export function cancelDownloads(user: PeerId, selection: DownloadTask[]) {
  // A transfer may have completed while the confirmation was open.
  const cancelled = new Set(selection.filter((task) => task.user === user && task.phase() !== 'completed'));
  for(const task of cancelled) {
    if(task.control) task.control('cancel');
    else task.pause();
  }
  setTasks((list) => list.filter((task) => !cancelled.has(task)));
  persist(user);
}

export function forgetDownloads(user: PeerId, logout = false, upload?: boolean) {
  if(!logout && upload !== false) {
    for(const task of exportsToTelegram()) {
      if(task.user === user && task.phase() === 'completed') task.remove();
    }
  }
  if(logout) {
    setExportsToTelegram(list => list.filter(task => task.user !== user));
    setLinked(list => list.filter(task => task.user !== user));
    downloads(user).forEach((task) => task.pause());
    clearTimeout(pending.get(user));
    pending.delete(user);
    histories.delete(user);
    import('@lib/files/downloadPreferences').then(({downloadHistory}) =>
      downloadHistory.write(historyKey(user), [])).catch(noop);
  }
  setTasks(list => list.filter(task => {
    if(task.user !== user) return true;
    if(logout) return false;
    return task.phase() !== 'completed' || (upload !== undefined && !!task.data.upload !== upload);
  }));
  if(!logout) persist(user);
}

export class DownloadTask {
  private state = createSignal<Phase>('waiting');
  private stats = createSignal({done: 0, total: 0, speed: 0, at: 0});
  public phase = this.state[0];
  public progress = this.stats[0];
  public control?: TransferControl;
  public exportInfo?: {target: string, detail?: string, threadId?: number, skipped?: boolean};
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
        const expired = new Set(other.filter((task) => task.user === this.user && !!task.data.upload === !!this.data.upload && task.phase() === 'completed').slice(0, -99));
        return [...other.filter((task) => !expired.has(task)), this];
      });
    }
    persist(this.user);
  }

  public sync(phase: Phase, done: number, speed: number) {
    this.state[1](phase);
    this.stats[1]({done, total: this.data.size, speed, at: performance.now()});
  }

  public start(done = 0) {
    this.lastTime = performance.now();
    this.previous = done;
    this.rate = 0;
    this.stats[1]({done, total: this.data.size, speed: 0, at: this.lastTime});
    this.set('active');
  }

  public update({done, total, reused}: Progress, at = performance.now()) {
    if(this.phase() !== 'active') {
      if(this.data.upload && this.phase() === 'paused') this.sync('paused', done, 0);
      return;
    }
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
    if(this.control) return this.control('pause');
    if(this.data.upload) return;
    this.set('paused');
    this.transfer?.cancel?.();
    this.transfer = undefined;
    this.prioritize = undefined;
  }

  public remove() {
    if(this.control) return this.control('cancel');
    this.pause();
    setTasks((list) => list.filter((task) => task !== this));
    persist(this.user);
  }

  public first() {
    if(this.control) return this.control('priority');
    this.prioritize?.();
    setTasks((list) => [this, ...list.filter((task) => task !== this)]);
  }
}

// Active jobs already have durable checkpoints. Only completed downloads
// belong in downloadHistory, so restart never creates a second local download.
type LinkedFile = {id: string, peerId: PeerId, mid: number, name: string, size: number, fast?: boolean};

function linkedTask(user: PeerId, file: LinkedFile) {
  const {id, peerId, mid, name, size, fast} = file;
  return new DownloadTask(user, {
    name, size, fast: fast === true, mediaId: id, guangyaId: id, source: {peerId, mid}, done: 0, phase: 'waiting'
  });
}

export function syncLinkedDownloads(user: PeerId, rows: (LinkedFile & {
  status: string, phase: string, offset: number, started?: boolean, speed?: number
})[], control: (id: string, action: Parameters<TransferControl>[0]) => void) {
  setLinked(previous => {
    const existing = new Map(previous.filter(task => task.user === user).map(task => [task.data.guangyaId, task]));
    return rows.map(row => {
      const task = existing.get(row.id) || linkedTask(user, row);
      task.control = action => control(row.id, action);
      const phase = row.status === 'failed' || row.status === 'paused' ? row.status :
        !row.started && !row.offset ? 'waiting' : 'active';
      task.sync(phase, row.offset, row.phase === 'download' && phase === 'active' ? row.speed || 0 : 0);
      return task;
    });
  });
}

export function finishLinkedDownload(user: PeerId, file: LinkedFile) {
  setLinked(list => list.filter(task => task.data.guangyaId !== file.id));
  const task = linkedTask(user, file);
  task.sync('active', file.size, 0);
  task.set('completed');
}

export function registerDownload(user: PeerId, data: Omit<RecordData, 'phase' | 'done'>) {
  void loadDownloads(user);
  const interrupted = !data.upload && downloads(user).find((task) =>
    !task.data.upload &&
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
