import {importSettingsFor} from '@lib/files/exportSettings';
import {batch} from 'solid-js';
import {finishLinkedDownload, syncLinkedDownloads, type TransferControl} from '@lib/files/activeDownloads';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {desktopKey, driveClient, type DriveItem} from '@lib/files/guangya';
import {readPreferences} from '@lib/files/downloadPreferences';
import {transferReads, transferReadWindow} from '@lib/files/transferReads';
import {parallelism} from '@appManagers/utils/download/parallelDownload';
import rootScope from '@lib/rootScope';
import type {TransferFile} from '@appManagers/utils/messages/telegramTransfer';

export type TransferRow = TransferFile & {
  stream?: boolean, prefix?: boolean, deferred?: boolean, uploadSpeed?: number, aheadParts?: number,
  fast?: boolean, part?: number, started?: boolean, priority?: number, retryAt?: number, attempt?: number, speed?: number, destination?: string,
  id: string, status: string, phase: string, offset: number, uploaded: number, error?: string
};
type Command = {
  keepCache?: boolean, organize?: boolean, path?: DriveItem[],
  stream?: boolean, downloading?: boolean, uploaded?: number, partConcurrency?: number,
  fast?: boolean, part?: number, destination?: string, uploads?: number, action: 'identity' | 'root' | 'prefix' | 'priority' | 'plan' | 'check' | 'add' | 'list' | 'step' | 'pause' | 'resume' | 'cancel',
  files?: TransferFile[], force?: boolean, parentId?: string, ids?: string[], id?: string, offset?: number, failed?: boolean
};
type Result = {
  path?: DriveItem[], completed?: string, finished?: Parameters<typeof finishLinkedDownload>[1],
  reasons?: string[], next?: TransferRow, owner?: string, jobs?: TransferRow[], read?: TransferRow, active: boolean, skipped?: number,
  delay?: number, error?: string, duplicate?: boolean
};
type Invoke = (key: string, args: Command & {op: string, owner?: string}, bytes?: Uint8Array) => Promise<Result>;
const running = new WeakSet<object>();
const uploadPart = 5 * 1024 * 1024;
const uploadWidth = 4;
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
      const result = await invoke(key, {...command, owner, op: 'telegramTransfer'}, bytes);
      if(user !== rootScope.myId || isSessionLeaving(session)) throw new Error('Expired');
      if(result.error === 'Busy') {
        await wait(300);
        continue;
      }
      if(result.error) throw new Error(result.error);
      owner = result.owner;
      if(command.action === 'add') void restoreTransfers();
      if(result.active && (command.action === 'add' || command.action === 'resume')) startTransfers();
      return result;
    }
  };
}

let revision = 0;

// Both lists use the same job ID and owner-bound command channel. The
// scheduler alone reads Telegram bytes and owns the two progress cursors.
export async function restoreTransfers(call = transferCommands(), wake = true) {
  const session = getAccountSession();
  const user = rootScope.myId;
  if(!user || !('guangya' in window)) return;
  const request = ++revision;
  const client = driveClient(() => !isSessionLeaving(session));
  try {
    const {jobs, active} = await call({action: 'list'});
    if(active && wake) startTransfers();
    if(request !== revision || isSessionLeaving(session) || !jobs) return;
    const pending = new Map<Parameters<TransferControl>[0], Set<string>>();
    const control = (id: string, action: Parameters<TransferControl>[0]) => {
      if(!pending.has(action)) {
        const ids = new Set<string>();
        pending.set(action, ids);
        queueMicrotask(async() => {
          pending.delete(action);
          try {
            await call({action, ids: [...ids]});
          } catch{
            const {toast} = await import('@components/toast');
            if(!isSessionLeaving(session)) toast('操作失败，请检查光鸭登录状态');
          }
          if(!isSessionLeaving(session)) void restoreTransfers();
        });
      }
      pending.get(action).add(id);
    };
    batch(() => {
      syncLinkedDownloads(user, jobs, control);
      client.setLinkedUploads(jobs.map<DriveItem>(job => ({
        fromTelegram: true, id: job.id, name: job.name, size: job.size, position: job.uploaded,
        status: job.status === 'paused' ? 0 : job.status === 'failed' ? 3 : 1,
        speed: job.status !== 'running' ? 0 : job.phase === 'upload' ? job.speed : job.uploadSpeed,
        checking: job.phase === 'hash' || job.phase === 'verify',
        detail: [job.error, job.phase === 'download' && (job.stream && !job.deferred ? '边下边传' : '等待下载'), job.destination].filter(Boolean).join(' · '),
        canControl: true, control: action => control(job.id, action)
      })));
    });
  } catch(error) {
    if(request === revision && !isSessionLeaving(session) && ['Expired', 'AccountChanged'].includes((error as Error).message)) {
      syncLinkedDownloads(user, [], () => {});
      client.setLinkedUploads([]);
    }
  }
}

// The current Telegram session supplies bytes. SQLite owns the cursor, so a
// renderer restart or an interrupted account switch can safely replay a read.
export function startTransfers() {
  const session = getAccountSession();
  if(!rootScope.myId || running.has(session)) return;
  const user = rootScope.myId;
  const managers = bindManagersToSession(rootScope.managers);
  const call = transferCommands();
  running.add(session);
  const client = driveClient(() => !isSessionLeaving(session));
  const preferences = readPreferences(rootScope.myId);
  const tasks = new Map<string, {lane: string, promise: Promise<void>}>();
  // Keep reads that cross a scheduling boundary only while their job owns a slot.
  const prefetched = new Map<string, ReturnType<typeof transferReads>>();
  const windows = new Map<string, ReturnType<typeof transferReadWindow>>();
  // The WebView also buffers each chunk on its way to the native bridge.
  const android = (globalThis as {__twebPlatform?: string}).__twebPlatform === 'android';
  const nextAt = {download: 0, upload: 0};
  let settings = client.loadSettings();
  let failure: Error;

  async function processJob(job: TransferRow, depth: number, through: number) {
    const prefs = await preferences;
    const part = job.part || 524288;
    const fast = job.fast === true;
    depth = fast ? Math.min(depth, parallelism(job.size, prefs.threads)) : 1;
    const {id, peerId, mid, source, size} = job;
    let reads = prefetched.get(id);
    if(job.phase === 'download' && !reads?.has(job.offset)) {
      reads = transferReads(job.offset, size, part,
        position => managers.appMessagesManager.readTelegramTransfer(peerId, mid, source, size, position, part, fast ? prefs.pool : undefined),
        () => prefetched.get(id) === reads && !isSessionLeaving(session), android ? 1 : undefined);
      prefetched.set(id, reads);
    }
    // Limit each burst so a new priority or pause can be picked up promptly.
    for(let step = 0; step < 8 && job && !isSessionLeaving(session); step++) {
      const {offset, phase} = job;
      if(phase === 'upload') {
        const limit = settings.uploadSpeedLimitEnabled && settings.uploadSpeedLimitKBps;
        if(limit) {
          const now = Date.now();
          if(now < nextAt[phase]) return;
          const amount = Math.min(uploadPart, size - job.uploaded);
          nextAt[phase] = now + amount / (limit * 1024) * 1000;
        }
      }
      const partConcurrency = fast && !settings.uploadSpeedLimitEnabled ? uploadWidth : 1;
      if(job.prefix) {
        await call({action: 'prefix', id, uploaded: job.uploaded, partConcurrency});
        return;
      }
      const command: Command = {action: 'step', id, offset, downloading: phase === 'download'};
      if(phase === 'upload') command.partConcurrency = partConcurrency;
      let bytes: Uint8Array;
      if(phase === 'download') {
        try {
          bytes = await reads.take(offset, depth, through);
          if(!bytes?.length) command.failed = true;
        } catch{
          command.failed = true;
        }
      }
      const result = await call(command, bytes);
      if(result.finished) {
        const {id, name, size} = result.finished;
        ++revision;
        batch(() => {
          finishLinkedDownload(user, result.finished);
          client.setLinkedUploads(rows => rows.filter(row => row.id !== id));
          client.saveUploadHistory(rows => [{fromTelegram: true, id, name, size, status: 2, progress: 100, updated: Math.floor(Date.now() / 1000)}, ...rows]);
        });
      }
      if(result.completed && importSettingsFor(user).read().telegramNotify) {
        const {toast} = await import('@components/toast');
        if(!isSessionLeaving(session)) toast('已转存到光鸭云盘 · ' + result.completed);
      }
      job = result.read || result.next;
      if(fast && phase === 'upload') return;
      if(job?.phase === 'download' && (phase !== 'download' || job.offset <= offset || job.offset >= through || job.stream && job.offset % uploadPart === 0)) {
        return;
      }
    }
  }

  async function pump() {
    try {
      while(!isSessionLeaving(session)) {
        if(failure) throw failure;
        settings = client.loadSettings();
        const result = await call({action: 'plan', uploads: settings.maxUploadTasks, partConcurrency: settings.uploadSpeedLimitEnabled ? 1 : uploadWidth});
        if(!result.active && !tasks.size) {
          return;
        }
        const prefs = await preferences;
        const slots = {download: prefs.tasks, upload: settings.maxUploadTasks, hash: 1};
        const downloads = result.jobs.filter(job => job.phase === 'download').length;
        const depth = Math.max(1, Math.floor(16 / Math.max(1, Math.min(downloads, slots.download))));
        const held = new Set<string>();
        // The native PUT pool shares connections across files as requests finish.
        for(const row of tasks.values()) slots[row.lane as keyof typeof slots]--;
        for(const job of result.jobs) {
          const lane = job.phase === 'download' || job.phase === 'hash' ? job.phase : 'upload';
          const taskId = job.prefix ? 'put:' + job.id : job.id;
          if(tasks.has(taskId) || slots[lane] <= 0) continue;
          if(lane === 'download' && job.fast && !job.offset) {
            if(Date.now() < nextAt.download) continue;
            nextAt.download = Date.now() + prefs.delay * 1000;
          }
          if(lane === 'upload' && settings.uploadSpeedLimitEnabled && Date.now() < nextAt.upload) continue;
          slots[lane]--;
          let through = job.size;
          if(lane === 'download' && job.fast && job.stream && !job.deferred && !settings.uploadSpeedLimitEnabled) {
            let limit = windows.get(job.id);
            if(!limit) windows.set(job.id, limit = transferReadWindow(uploadPart, uploadWidth));
            through = limit(job.uploaded || 0, performance.now(), job.aheadParts);
            if(job.offset >= through) {
              // Retain this download slot and its outstanding reads. Starting
              // another file here would just move the backlog to that file.
              held.add(job.id);
              continue;
            }
          }
          const promise = processJob(job, depth, through).catch(error => {failure = error;}).finally(() => tasks.delete(taskId));
          tasks.set(taskId, {lane, promise});
        }
        // Paused, cancelled or displaced by a higher priority transfer.
        for(const id of prefetched.keys()) if(!tasks.has(id) && !held.has(id)) prefetched.delete(id);
        for(const id of windows.keys()) if(!tasks.has(id) && !held.has(id)) windows.delete(id);
        // A rolling prefix can commit many parts before its promise settles.
        const delay = held.size ? 150 : tasks.size ? 800 : 200;
        await Promise.race([wait(delay), ...Array.from(tasks.values(), task => task.promise)]);
      }
    } finally {
      prefetched.clear();
      await Promise.all(Array.from(tasks.values(), task => task.promise));
    }
  }
  const timer = setInterval(() => {
    if(!isSessionLeaving(session)) void restoreTransfers(call, false);
  }, 900);
  void pump().catch(error => {
    failure = error;
    if(!isSessionLeaving(session) && !['Expired', 'AccountChanged'].includes(error.message)) {
      setTimeout(() => {
        if(!isSessionLeaving(session)) startTransfers();
      }, 15000);
    }
  }).finally(() => {
    clearInterval(timer);
    running.delete(session);
    if(!isSessionLeaving(session)) void restoreTransfers(transferCommands(), !failure);
  });
}
