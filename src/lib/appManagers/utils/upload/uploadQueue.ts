export const uploadDefaults = {fastUpload: false, uploadFiles: 2, uploadThreads: 4, uploadPool: 8, uploadRate: 0, uploadRetries: 3};
export type UploadSettings = typeof uploadDefaults;

type Job = {
  id: string,
  parts: number,
  partSize: number,
  size: number,
  ready?: (part: number) => boolean,
  run: (part: number) => Promise<void>,
  complete: () => void,
  fail: (error: unknown) => void,
  state?: (phase: 'waiting' | 'active' | 'paused') => void
};

type Pending = Job & {
  next: number,
  active: number,
  paused: boolean,
  window: number,
  good: number,
  started: boolean,
  delayed: number,
  retries: {part: number, attempt: number}[]
};

// One queue per account. Read a slice only when both the file and the part
// have a slot. A large file cannot enqueue thousands of requests ahead of a photo.
export default class UploadQueue {
  public settings = {...uploadDefaults};
  private jobs = new Map<string, Pending>();
  private active = 0;
  private nextStart = 0;
  private timer: ReturnType<typeof setTimeout>;

  public configure(settings: UploadSettings) {
    if((Object.keys(uploadDefaults) as (keyof UploadSettings)[]).every(key => settings[key] === this.settings[key])) return;
    this.settings = {...settings};
    clearTimeout(this.timer);
    this.timer = undefined;
    this.nextStart = 0;
    this.pump();
  }

  public add(job: Job) {
    const initialWindow = this.settings.fastUpload ? Math.min(8, this.settings.uploadThreads) : 4;
    this.jobs.set(job.id, {...job, next: 0, active: 0, paused: false, window: initialWindow, good: 0, started: false, delayed: 0, retries: []});
    job.state?.('waiting');
    this.pump();
  }

  public control(id: string, action: 'pause' | 'resume' | 'cancel') {
    const job = this.jobs.get(id);
    if(!job) return;
    if(action === 'cancel') this.jobs.delete(id);
    else {
      job.paused = action === 'pause';
      job.started = !job.paused && !!job.active;
      job.state?.(job.paused ? 'paused' : job.started ? 'active' : 'waiting');
      this.finish(job);
    }
    this.pump();
  }

  private finish(job: Pending) {
    if(!job.paused && !job.active && !job.delayed && !job.retries.length &&
      job.next === job.parts && this.jobs.get(job.id) === job) {
      this.jobs.delete(job.id);
      job.complete();
    }
  }

  public wake() {
    this.pump();
  }

  private pump() {
    if(this.timer) return;
    const {fastUpload, uploadRate} = this.settings;
    const uploadFiles = fastUpload ? this.settings.uploadFiles : 10;
    const uploadThreads = fastUpload ? this.settings.uploadThreads : 8;
    const files: Pending[] = [];
    for(const job of this.jobs.values()) {
      if(job.paused || !job.active && !job.retries.length && job.ready && !job.ready(job.next)) continue;
      files.push(job);
      if(files.length >= uploadFiles) break;
    }

    while(this.active < 32) {
      const job = files.filter(j => (j.retries.length || j.next < j.parts && (!j.ready || j.ready(j.next))) && j.active < Math.min(j.window, uploadThreads))
      .sort((a, b) => a.active - b.active)[0];
      if(!job) return;
      const now = performance.now();
      if(uploadRate && now < this.nextStart) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.pump();
        }, this.nextStart - now);
        return;
      }
      const {part, attempt} = job.retries.shift() || {part: job.next++, attempt: 0};
      if(uploadRate) {
        const bytes = Math.min(job.partSize, job.size - part * job.partSize);
        this.nextStart = now + bytes * 1000 / (uploadRate * 1024 * 1024);
      }
      if(!job.started) {
        job.started = true;
        job.state?.('active');
      }
      ++job.active;
      ++this.active;
      void this.send(job, part, attempt);
    }
  }

  private async send(job: Pending, part: number, attempt: number) {
    try {
      await job.run(part);
      if(++job.good >= job.window) {
        job.good = 0;
        job.window = Math.min(32, job.window + 2);
      }
    } catch(error) {
      if(this.jobs.get(job.id) !== job) return;
      const apiError = error as ApiError;
      // apiManager owns FLOOD_WAIT. A retry re-enters the same byte and
      // concurrency limits, without occupying a slot during the backoff.
      if(attempt < this.settings.uploadRetries && (apiError?.code >= 500 || apiError?.type === 'TIMEOUT')) {
        job.window = Math.max(1, job.window >> 1);
        job.good = 0;
        ++job.delayed;
        setTimeout(() => {
          if(this.jobs.get(job.id) !== job) return;
          --job.delayed;
          job.retries.push({part, attempt: attempt + 1});
          this.pump();
        }, 500 * 2 ** attempt);
      } else {
        this.jobs.delete(job.id);
        job.fail(error);
      }
    } finally {
      --this.active;
      --job.active;
      this.finish(job);
      this.pump();
    }
  }
}
