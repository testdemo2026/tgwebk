import {orderFiles as sortFiles, sendOrder, type SendOrder, type ExportOptions, type ExportTarget} from '@lib/files/exportSettings';
import {readPreferences, uploadSettings} from '@lib/files/downloadPreferences';
import {batch} from 'solid-js';
import {DownloadTask, syncExportUploads} from '@lib/files/activeDownloads';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {desktopKey, driveClient, type DriveItem, previewKind} from '@lib/files/guangya';
import rootScope from '@lib/rootScope';
import getFileMimeType from '@helpers/files/getFileMimeType';
import {createPosterFromMedia} from '@helpers/createPoster';
import type {InputFile} from '@layer';

export const exportLabels: Record<string, string> = {
  uncertain: '发送结果待确认，请先检查目标聊天',
  batch: '本次重复', saved: '已转存', Empty: '没有可转存的视频', Permission: '没有发送权限，请检查目标和话题',
  tooLarge: '超过当前账号上传上限', Paid: '此聊天需要付费，请选择免费发送的目标',
  PendingDuplicate: '有相同内容的任务待确认，请先处理该任务',
  Space: '临时磁盘空间不足', Video: '无法读取视频属性，请改用文件模式', Checksum: '文件校验失败',
  Restart: '服务器不支持续传，重试将重新下载', Changed: '源文件已变化，请取消后重新选择',
  Expired: '请重新登录光鸭云盘', AccountChanged: '账号已切换，请重新打开窗口', Unconfirmed: '暂时无法核实目标消息，请重试'
};

export type ExportFile = {id: string, name: string, size: number, tooLarge?: boolean, width: number, height: number, duration: number};
export type {ExportTarget, ExportOptions} from '@lib/files/exportSettings';
export function orderFiles(files: ExportFile[], order: SendOrder) {
  return sortFiles(files, order, file => file.name);
}

export type ExportJob = {
  id: string, batch: string, file: ExportFile, target: ExportTarget, options: ExportOptions,
  fast?: boolean, sha?: string, uploadStarted?: boolean, downloadCleared?: boolean, uploadCleared?: boolean,
  state: string, offset: number, uploaded: number, error?: string, randomId: string, mid?: number
};
type Receipt = {mid: number, doc: string};
type Reply = {
  owner: string, error?: string, jobs?: ExportJob[], file?: ExportFile, bytes?: Uint8Array,
  candidates?: Receipt[], reasons?: string[], wait?: boolean, url?: string
};
type Invoke = (key: string, args: Record<string, unknown>) => Promise<Reply>;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const runners = new WeakMap<object, ReturnType<typeof createRunner>>();

export async function probeUploadVideo(url: string, file: ExportFile, poster: boolean) {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  let thumb: Blob;
  let timer: ReturnType<typeof setTimeout>;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(reject, 12000);
      video.onloadeddata = () => resolve();
      video.onerror = () => reject();
      video.src = location.protocol === 'tweb:' ? 'https://tweb-media.invalid' + url : url;
    });
    if(video.videoWidth && video.videoHeight && Number.isFinite(video.duration)) {
      file.width = video.videoWidth;
      file.height = video.videoHeight;
      file.duration = video.duration;
      if(poster) {
        // Skip the opening black frame when the container supports seeking.
        clearTimeout(timer);
        await new Promise<void>(resolve => {
          video.onseeked = () => resolve();
          timer = setTimeout(resolve, 3000);
          video.currentTime = Math.min(1, video.duration / 2);
        });
        thumb = (await createPosterFromMedia(video, 'image/jpeg', 320)).blob;
      }
    }
  } catch{
    // Original provider metadata is still usable when this device lacks the codec.
  } finally {
    clearTimeout(timer);
    video.removeAttribute('src');
    video.load();
  }
  if(!(file.width > 0 && file.height > 0 && file.duration > 0)) throw new Error('Video');
  return thumb;
}

function createRunner() {
  const session = getAccountSession();
  const user = rootScope.myId;
  const managers = bindManagersToSession(rootScope.managers);
  const {appMessagesManager: messages, apiFileManager: uploads} = managers;
  const key = desktopKey(user);
  let disposed = false;
  const active = () => !disposed && !isSessionLeaving(session) && rootScope.myId === user;
  const client = driveClient(active);
  const invoke = (window as Window & {guangya?: Invoke}).guangya;
  let owner: string;
  let running = false;
  let again = false;

  async function call(action: string, args: Record<string, unknown> = {}) {
    while(active()) {
      const result = await invoke(key, {...args, op: 'telegramTransfer', direction: 'toTelegram', action, owner});
      if(!active()) break;
      if(result.error === 'Busy') {
        await sleep(200);
        continue;
      }
      if(result.error) throw new Error(result.error);
      if(owner && owner !== result.owner) throw new Error('AccountChanged');
      owner = result.owner;
      return result;
    }
    throw new Error('Expired');
  }

  async function scan(items: DriveItem[], progress: (count: number) => boolean) {
    const queue = items.slice().reverse();
    const folders = new Set<string>();
    const files: ExportFile[] = [];
    await call('list');
    const limit = await uploads.driveUploadLimit();
    while(queue.length) {
      const item = queue.pop();
      if(!progress(files.length)) throw new Error('Cancelled');
      if(item.folder) {
        if(folders.has(item.id)) continue;
        folders.add(item.id);
        const children: DriveItem[] = [];
        for(let page = 0; ; page++) {
          const {items, hidden = 0, skipped = 0} = await client.call({op: 'files', parentId: item.id, page});
          children.push(...items);
          if(items.length + hidden + skipped < 50) break;
          if(!progress(files.length)) throw new Error('Cancelled');
        }
        for(let i = children.length - 1; i >= 0; --i) queue.push(children[i]);
      } else if(previewKind(item) === 'video') {
        const {file} = await call('describe', {id: item.id});
        files.push({...file, name: item.name, tooLarge: file.size > limit});
      }
    }
    if(!files.length) throw new Error('Empty');
    return files;
  }

  async function verify(target: ExportTarget, candidates: Receipt[]) {
    const mids: number[] = [];
    for(let i = 0; i < candidates.length; i += 100) {
      mids.push(...await messages.checkDriveReceipts(target.peerId, target.threadId, candidates.slice(i, i + 100)));
    }
    if(mids.length) await call('invalidate', {target, mids});
    return candidates.length > mids.length;
  }

  async function check(files: ExportFile[], target: ExportTarget, options: ExportOptions, add = false) {
    if(!await messages.canSendToPeer(target.peerId, target.threadId, options.video ? 'send_videos' : 'send_docs')) throw new Error('Permission');
    if(await managers.appPeersManager.getStarsAmount(target.peerId)) throw new Error('Paid');
    const reasons: string[] = [];
    for(let i = 0; i < files.length; i += 5000) {
      const page = files.slice(i, i + 5000);
      const args = {files: page.filter(file => !file.tooLarge), target, options};
      let result = await call('check', args);
      if(result.candidates.length) {
        await verify(target, result.candidates);
        result = await call('check', args);
      }
      if(add) result = await call('add', args);
      let position = 0;
      reasons.push(...page.map(file => file.tooLarge ? 'tooLarge' : result.reasons[position++]));
    }
    if(add) wake();
    return reasons;
  }

  // Pausing keeps the acknowledged block boundary while the worker session lives.
  // After a restart just the verified disk prefix survives.
  const checkpoints = new Map<string, {fast: boolean, offset: number, input?: InputFile}>();
  // IPC advances in bounded blocks. Display each smaller Telegram acknowledgement
  // immediately without turning partial blocks into durable restart offsets.
  const accepted = new Map<string, number>();
  const tasks = new Map<string, DownloadTask>();
  const samples = new Map<string, {at: number, down: number, up: number, downRate: number, upRate: number}>();

  function operate(job: ExportJob, action: string) {
    if(!active()) return;
    if(job.state === 'uncertain') {
      if(action === 'resume') {
        if(!confirm('请先检查目标聊天。确定没有发送成功？继续可能产生重复消息。')) return;
        action = 'retryUnconfirmed';
      } else if(action === 'cancel') {
        if(!confirm('放弃此任务并清理缓存？未核实的消息不会写入去重历史。')) return;
        action = 'discard';
      }
    }
    void control(action, job.id).catch(async(error: Error) => {
      const {toast} = await import('@components/toast');
      if(active()) toast(exportLabels[error.message] || '操作失败，请检查光鸭登录状态');
    });
  }

  // Both views follow one durable job. The downloaded prefix is provisional
  // until verification succeeds, and the upload ends only on a message receipt.
  function publish(rows: ExportJob[]) {
    const down: DriveItem[] = [];
    const up: DownloadTask[] = [];
    const now = performance.now();
    const ids = new Set<string>();
    for(const job of rows) {
      const {id, file: {name, size}, target, offset, uploaded, state} = job;
      const verified = !!job.sha;
      const complete = state === 'done' || state === 'duplicate';
      const failed = state === 'failed' || state === 'uncertain';
      const detail = state === 'uncertain' ? exportLabels.uncertain : failed ? exportLabels[job.error] || job.error : undefined;
      const last = samples.get(id);
      if(state !== 'running') samples.delete(id);
      else if(!last || now - last.at >= 400) {
        const rate = (bytes: number) => Math.max(0, Math.round(bytes * 1000 / (now - last.at)));
        samples.set(id, {at: now, down: offset, up: uploaded,
          downRate: last ? rate(offset - last.down) : 0, upRate: last ? rate(uploaded - last.up) : 0});
      }
      const speed = samples.get(id);
      if(!job.downloadCleared && (verified || state !== 'cancelled')) {
        down.push({
          id, name, size, toTelegram: true, detail: [!verified && detail, target.title].filter(Boolean).join(' · '),
          position: state === 'queued' && !offset ? undefined : offset,
          status: verified ? 2 : failed ? 3 : state === 'paused' ? 0 : 1,
          speed: speed?.downRate, checking: state === 'running' && !verified && offset === size,
          canControl: !verified, control: action => operate(job, verified ? 'clearDownload' : action)
        });
      }
      if(state === 'cancelled' || job.uploadCleared || !(job.uploadStarted || uploaded || verified || job.downloadCleared)) continue;
      ids.add(id);
      let task = tasks.get(id);
      if(!task || task.data.fast !== !!job.fast || task.exportInfo.detail !== detail || complete !== (task.phase() === 'completed')) {
        task = new DownloadTask(user, {
          name, size, mediaId: id, upload: true, fast: !!job.fast, done: uploaded, phase: 'waiting',
          source: job.mid ? {peerId: target.peerId, mid: job.mid} : undefined
        });
        task.exportInfo = {target: target.title, threadId: target.threadId, detail, skipped: state === 'duplicate'};
        tasks.set(id, task);
      }
      task.control = state === 'sending' ? undefined : action => operate(job, complete ? 'clearUpload' : action);
      const phase = complete ? 'completed' : failed ? 'failed' : state === 'paused' ? 'paused' :
        state === 'queued' || !job.uploadStarted && !uploaded ? 'waiting' : 'active';
      if(phase !== 'completed' || task.phase() !== 'completed') {
        task.sync(phase, uploaded, speed?.upRate || 0);
      }
      up.push(task);
    }
    for(const id of tasks.keys()) if(!ids.has(id)) tasks.delete(id);
    client.setLinkedDownloads(down.reverse());
    syncExportUploads(up);
  }

  let revision = 0;
  const list = async() => {
    const request = ++revision;
    const rows = (await call('list')).jobs;
    for(const row of rows) {
      if(row.state === 'running') row.uploaded = Math.max(row.uploaded, accepted.get(row.id) || 0);
    }
    if(request === revision) batch(() => publish(rows));
    return rows;
  };
  async function process(job: ExportJob, previous: Promise<void>, limit: number, fast: boolean) {
    const {id, target, options, file} = job;
    const mime = getFileMimeType({file_name: file.name}) || 'application/octet-stream';
    let sending = false;
    const progress = ({fileName, done}: {fileName: string, done: number}) => {
      if(fileName === 'drive-' + id && active()) accepted.set(id, done);
    };
    rootScope.addEventListener('download_progress', progress);
    try {
      if(!await messages.canSendToPeer(target.peerId, target.threadId, options.video ? 'send_videos' : 'send_docs')) throw new Error('Permission');
      if(await managers.appPeersManager.getStarsAmount(target.peerId)) throw new Error('Paid');
      if(file.size > await uploads.driveUploadLimit()) throw new Error('tooLarge');
      const checkpoint = checkpoints.get(id);
      let offset = checkpoint?.offset || 0;
      let feedOffset = offset;
      let input = checkpoint?.input;
      await call('start', {id, limit, offset, fast: checkpoint?.fast ?? fast});
      const inflight: Array<{end: number, promise: Promise<InputFile>, settled: boolean}> = [];
      const drainOldest = async() => {
        const doneBlock = inflight.shift();
        input = await doneBlock.promise;
        offset = doneBlock.end;
        checkpoints.set(id, {offset, input, fast: checkpoint?.fast ?? fast});
        await call('progress', {id, uploaded: offset});
      };
      while(offset < file.size) {
        let readWait = false;
        while(feedOffset < file.size && inflight.length < 2) {
          const {bytes} = await call('read', {id, offset: feedOffset});
          if(!bytes) {
            readWait = true;
            break;
          }
          const nextEnd = feedOffset + bytes.length;
          const entry = {end: nextEnd, promise: null as Promise<InputFile>, settled: false};
          const promise = uploads.feedDriveUpload(id, file.size, mime, feedOffset, bytes);
          promise.then(() => { entry.settled = true; }, () => { entry.settled = true; });
          entry.promise = promise;
          feedOffset = nextEnd;
          inflight.push(entry);
        }
        if(inflight.length >= 2 || (feedOffset >= file.size && inflight.length > 0)) {
          await drainOldest();
        } else if(readWait && inflight.length > 0) {
          await Promise.race([inflight[0].promise.catch(() => {}), sleep(180)]);
          if(inflight[0].settled) await drainOldest();
        } else if(readWait) {
          await sleep(180);
        }
      }
      if(input?._ !== 'inputFile' && input?._ !== 'inputFileBig') throw new Error('Upload');
      input.name = file.name;
      const thumb = options.video && (options.poster || !file.duration || !file.width || !file.height) ?
        await probeUploadVideo((await call('media', {id})).url, file, options.poster) : undefined;
      if(sendOrder(options) !== 'completion') {
        await previous;
        const rows = await list();
        if(rows.slice(0, rows.findIndex(j => j.id === id)).some(j => j.batch === job.batch && ['paused', 'queued', 'uncertain'].includes(j.state))) {
          await call('pause', {id});
          return;
        }
      }
      for(;;) {
        const {candidates, wait} = await call('prepare', {id});
        if(wait) {
          await sleep(500);
          continue;
        }
        if(!candidates) break;
        if(await verify(target, candidates)) {
          checkpoints.delete(id);
          await call('duplicate', {id});
          return;
        }
      }
      checkpoints.delete(id);
      sending = true;
      const receipt = await messages.sendDriveVideo({
        peerId: target.peerId, threadId: target.threadId, file: input, mime, thumb, randomId: job.randomId,
        video: options.video ? file : undefined, caption: options.caption ? file.name : ''
      });
      await call('complete', {id, ...receipt});
    } catch(caught) {
      const error = caught as ApiError & Error;
      const reason = error.type || error.message || 'Failed';
      if(reason === 'Inactive' && active() && (await list()).some(j => j.id === id && ['paused', 'queued'].includes(j.state))) return;
      checkpoints.delete(id);
      await uploads.cancelDriveUpload(id).catch(() => {});
      if(reason === 'Inactive') return;
      const rejected = reason === 'Permission' || error.code >= 400 && error.code < 500 && reason !== 'RANDOM_ID_DUPLICATE';
      await call(sending ? rejected ? 'rejected' : 'uncertain' : 'failed', {id, error: reason}).catch(() => {});
    } finally {
      rootScope.removeEventListener('download_progress', progress);
      accepted.delete(id);
    }
  }

  async function pump() {
    await call('recover');
    const prefs = await readPreferences(user);
    await uploads.configureUploads(uploadSettings(prefs));
    const settings = client.loadSettings();
    const limit = settings.downloadSpeedLimitEnabled ? settings.downloadSpeedLimitKBps * 1024 : 0;
    const slots = limit ? 1 : Math.min(settings.maxDownloadTasks, prefs.fastUpload ? prefs.uploadFiles : 2);
    const runningJobs = new Map<string, {batch: string, work: Promise<void>}>();
    while(active()) {
      const blocked = new Set<string>();
      const jobs = (await list()).filter(job => {
        if(sendOrder(job.options) !== 'completion' && ['paused', 'uncertain'].includes(job.state)) blocked.add(job.batch);
        return job.state === 'queued' && !blocked.has(job.batch) && !runningJobs.has(job.id);
      }).slice(0, slots - runningJobs.size);
      for(const job of jobs) {
        const previous = [...runningJobs.values()].reverse().find(entry => entry.batch === job.batch);
        const work = process(job, previous?.work || Promise.resolve(), limit, prefs.fastUpload)
        .finally(() => runningJobs.delete(job.id));
        runningJobs.set(job.id, {batch: job.batch, work});
      }
      if(!runningJobs.size) return;
      // Refill a slot as soon as its file finishes, even if the other file is large.
      await Promise.race([...runningJobs.values()].map(entry => entry.work));
    }
  }

  function wake() {
    if(running) {
      again = true;
      return;
    }
    running = true;
    let polling = false;
    const timer = setInterval(() => {
      if(!active() || polling) return;
      polling = true;
      void list().catch(() => {}).finally(() => polling = false);
    }, 600);
    void navigator.locks.request('telegram-export-' + key, async() => {
      try {
        await pump();
      } finally {
        if(!active() && owner) await invoke(key, {op: 'telegramTransfer', direction: 'toTelegram', action: 'suspend', owner});
      }
    }).catch(() => {}).finally(() => {
      clearInterval(timer);
      running = false;
      if(again && active()) {
        again = false;
        wake();
      }
    });
  }

  // Bulk actions issue one command per job. Refresh the two lists once
  // after the last command instead of rereading the whole queue for each.
  let pendingControls = 0;
  let needsWake = false;
  async function control(action: string, id: string) {
    ++pendingControls;
    try {
      await call(action, {id});
      if(['resume', 'cancel', 'discard', 'retryUnconfirmed'].includes(action)) needsWake = true;
      if(action === 'cancel') {
        checkpoints.delete(id);
        await uploads.cancelDriveUpload(id);
      }
    } finally {
      --pendingControls;
      if(!pendingControls && active()) {
        if(needsWake) {
          needsWake = false;
          wake();
        }
        await list();
      }
    }
  }
  function dispose() {
    disposed = true;
    publish([]);
  }
  return {scan, check, list, control, wake, active, dispose};
}

export function exportRunner() {
  const session = getAccountSession();
  if(!runners.has(session)) runners.set(session, createRunner());
  return runners.get(session);
}

export function resetExports(user: PeerId) {
  if(user !== rootScope.myId) return;
  const session = getAccountSession();
  runners.get(session)?.dispose();
  runners.delete(session);
}

export function restoreExports(newLogin = false) {
  if(!rootScope.myId || !('guangya' in window) || !navigator.locks) return;
  const session = getAccountSession();
  if(newLogin) resetExports(rootScope.myId);
  const runner = exportRunner();
  void runner.list().then(jobs => {
    if(jobs.some(job => ['running', 'queued', 'sending'].includes(job.state))) runner.wake();
  }).catch(() => {
    if(runner.active() && runners.get(session) === runner) resetExports(rootScope.myId);
  });
}
