import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {desktopKey, driveClient} from '@lib/files/guangya';
import {readPreferences} from '@lib/files/downloadPreferences';
import {parallelism} from '@appManagers/utils/download/parallelDownload';
import rootScope from '@lib/rootScope';
import type {TransferFile} from '@appManagers/utils/messages/telegramTransfer';

export type TransferRow = TransferFile & {
  fast?: boolean, part?: number, started?: boolean, priority?: number, retryAt?: number, attempt?: number, speed?: number, destination?: string,
  reason?: string, flash?: boolean, fileId?: string, id: string, status: string, phase: string, offset: number, uploaded: number, date?: number, error?: string
};
type Command = {
  fast?: boolean, part?: number, destination?: string, uploads?: number, action: 'priority' | 'clearRecent' | 'plan' | 'check' | 'add' | 'list' | 'step' | 'clear' | 'pause' | 'resume' | 'cancel',
  jobsOnly?: boolean, files?: TransferFile[], force?: boolean, parentId?: string, ids?: string[], id?: string, offset?: number, failed?: boolean
};
type Result = {
  reasons?: string[], recent?: TransferRow[], next?: TransferRow, count?: number, owner?: string, jobs?: TransferRow[], records?: TransferRow[], read?: TransferRow, active: boolean, skipped?: number,
  delay?: number, error?: string, duplicate?: boolean
};
type Invoke = (key: string, args: Command & {op: string, owner?: string}, bytes?: Uint8Array) => Promise<Result>;
const running = new WeakSet<object>();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function transferCommands() {
  const session = getAccountSession();
  const user = rootScope.myId;
  const key = desktopKey(user);
  let owner: string;
  const invoke = (window as Window & {guangya?: Invoke}).guangya;
  return async(command: Command, bytes?: Uint8Array) => {
    for(;;) {
      if(!user || user !== rootScope.myId || isSessionLeaving(session)) throw new Error('Expired');
      if(command.action === 'add' || command.action === 'resume') localStorage.setItem('guangya.pending.' + key, '1');
      const result = await invoke(key, {...command, owner, op: 'telegramTransfer'}, bytes);
      if(user !== rootScope.myId || isSessionLeaving(session)) throw new Error('Expired');
      if(result.error === 'Busy') {
        await wait(300);
        continue;
      }
      if(result.error) throw new Error(result.error);
      owner = result.owner;
      if(result.active && command.action !== 'step' && command.action !== 'plan') startTransfers(true);
      return result;
    }
  };
}

// The current Telegram session supplies bytes. SQLite owns the cursor, so a
// renderer restart or an interrupted account switch can safely replay a read.
export function startTransfers(wake = false) {
  const session = getAccountSession();
  if(!rootScope.myId || running.has(session)) return;
  const marker = 'guangya.pending.' + desktopKey(rootScope.myId);
  if(wake) localStorage.setItem(marker, '1');
  if(!localStorage.getItem(marker)) return;
  const managers = bindManagersToSession(rootScope.managers);
  const call = transferCommands();
  running.add(session);
  const client = driveClient(() => !isSessionLeaving(session));
  const preferences = readPreferences(rootScope.myId);
  const tasks = new Map<string, {lane: string, promise: Promise<void>}>();
  // Keep reads that cross a scheduling boundary only while their job owns a slot.
  const prefetched = new Map<string, Map<number, Promise<Uint8Array>>>();
  const nextAt = {download: 0, upload: 0};
  let settings = client.loadSettings();
  let failure: Error;

  async function processJob(job: TransferRow, depth: number) {
    const prefs = await preferences;
    const part = job.part || 524288;
    const fast = job.fast !== false;
    depth = fast ? Math.min(depth, parallelism(job.size, prefs.threads)) : 1;
    const reads = prefetched.get(job.id) || new Map<number, Promise<Uint8Array>>();
    prefetched.delete(job.id);
    // Limit each burst so a new priority or pause can be picked up promptly.
    for(let step = 0; step < 8 && job && !isSessionLeaving(session); step++) {
      const {id, peerId, mid, source, size, offset, phase} = job;
      if(phase === 'download' || phase === 'upload') {
        const limit = phase === 'download' ?
          settings.downloadSpeedLimitEnabled && settings.downloadSpeedLimitKBps :
          settings.uploadSpeedLimitEnabled && settings.uploadSpeedLimitKBps;
        if(limit) {
          const now = Date.now();
          if(now < nextAt[phase]) return;
          const amount = phase === 'download' ? Math.min(part, size - offset) : Math.min(5242880, size - job.uploaded);
          nextAt[phase] = now + amount / (limit * 1024) * 1000;
        }
      }
      const command: Command = {action: 'step', id, offset};
      let bytes: Uint8Array;
      if(phase === 'download') {
        try {
          // Pipeline reads, but persist strictly in offset order. An abandoned
          // prefetch never advances the cursor after pause, cancel or restart.
          for(let i = 0; i < depth; i++) {
            const position = offset + i * part;
            if(position >= size || reads.has(position)) continue;
            reads.set(position, managers.appMessagesManager.readTelegramTransfer(peerId, mid, source, size, position, part, fast ? prefs.pool : undefined).catch((): Uint8Array => undefined));
          }
          bytes = await reads.get(offset);
          reads.delete(offset);
          if(!bytes?.length) command.failed = true;
        } catch{
          command.failed = true;
        }
      }
      const result = await call(command, bytes);
      job = result.read || result.next;
      if(step === 7 && job?.phase === 'download' && reads.has(job.offset)) prefetched.set(job.id, reads);
    }
  }

  async function pump() {
    try {
      while(!isSessionLeaving(session)) {
        if(failure) throw failure;
        settings = client.loadSettings();
        const result = await call({action: 'plan', uploads: settings.maxUploadTasks});
        if(!result.active && !tasks.size) {
          localStorage.removeItem(marker);
          return;
        }
        const slots = {download: Math.min(settings.maxDownloadTasks, (await preferences).tasks), upload: settings.maxUploadTasks, hash: 1};
        const downloads = result.jobs.filter(job => job.phase === 'download').length;
        const depth = settings.downloadSpeedLimitEnabled ? 1 : Math.max(1, Math.min(8, Math.floor(16 / Math.max(1, Math.min(downloads, slots.download)))));
        for(const row of tasks.values()) slots[row.lane as keyof typeof slots]--;
        for(const job of result.jobs) {
          const lane = job.phase === 'download' || job.phase === 'hash' ? job.phase : 'upload';
          if(tasks.has(job.id) || slots[lane] <= 0) continue;
          if(lane === 'download' && settings.downloadSpeedLimitEnabled && Date.now() < nextAt.download) continue;
          if(lane === 'upload' && settings.uploadSpeedLimitEnabled && Date.now() < nextAt.upload) continue;
          slots[lane]--;
          const promise = processJob(job, depth).catch(error => {failure = error;}).finally(() => tasks.delete(job.id));
          tasks.set(job.id, {lane, promise});
        }
        // Paused, cancelled or displaced by a higher priority transfer.
        for(const id of prefetched.keys()) if(!tasks.has(id)) prefetched.delete(id);
        await Promise.race([wait(tasks.size ? 800 : 200), ...Array.from(tasks.values(), task => task.promise)]);
      }
    } finally {
      await Promise.all(Array.from(tasks.values(), task => task.promise));
    }
  }
  void pump().catch(error => {
    if(!isSessionLeaving(session) && !['Expired', 'AccountChanged'].includes(error.message)) {
      setTimeout(() => {
        if(!isSessionLeaving(session)) startTransfers();
      }, 15000);
    }
  }).finally(() => running.delete(session));
}
