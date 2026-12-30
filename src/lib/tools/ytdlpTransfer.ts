import Modes from '@config/modes';
import getFileMimeType from '@helpers/files/getFileMimeType';
import {randomLong} from '@helpers/random';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {readPreferences, uploadSettings} from '@lib/files/downloadPreferences';
import {orderFiles} from '@lib/files/exportSettings';
import {driveClient} from '@lib/files/guangya';
import {probeUploadVideo} from '@lib/files/telegramExportRunner';
import rootScope from '@lib/rootScope';
import {ytdlpClient, type TransferCommand, type YtDlpDestination, type YtDlpDownloadRequest, type YtDlpTask} from '@lib/tools/ytdlp';

const MiB = 1024 * 1024;
const running = new Map<string, AbortController>();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function transferAccount() {
  return (Modes.test ? 'test.' : '') + rootScope.myId;
}

export async function cancelYtDlpTask(id: string) {
  if((await ytdlpClient.cancel(id)).ok) running.get(id)?.abort();
}

// The app owns the upload, even after the tool window closes. A new batch captures
// the initiating session, destination and the same settings as a Telegram upload.
export async function startYtDlpTransfers(
  files: YtDlpDownloadRequest[], target: YtDlpDestination, stream: boolean, retry?: YtDlpTask
) {
  const session = getAccountSession();
  const user = rootScope.myId;
  const account = transferAccount();
  const active = () => !!user && rootScope.myId === user && !isSessionLeaving(session);
  const check = () => {
    if(!active() || retry && retry.request.transfer.account !== account) throw new Error('AccountChanged');
  };
  check();
  const managers = bindManagersToSession(rootScope.managers);
  const {apiFileManager: uploads, appMessagesManager: messages} = managers;
  const client = driveClient(active);
  const prefs = target.kind === 'telegram' ? await readPreferences(user) : undefined;
  const video = prefs?.uploadMedia && files[0].mode !== 'audio';
  let limit = 50000 * MiB;
  if(target.kind === 'telegram') {
    check();
    if(!await messages.canSendToPeer(target.peerId, target.threadId, video ? 'send_videos' : 'send_docs')) throw new Error('Permission');
    if(await managers.appPeersManager.getStarsAmount(target.peerId)) throw new Error('Paid');
    await uploads.configureUploads(uploadSettings(prefs));
    limit = await uploads.driveUploadLimit();
    files = orderFiles(files, prefs.uploadOrder, file => file.title || file.url);
  } else if((await client.call({op: 'ytDlpUpload'})).owner !== target.owner) {
    throw new Error('AccountChanged');
  }

  const settings = client.loadSettings();
  const slots = prefs ? prefs.fastUpload ? prefs.uploadFiles : 2 : settings.maxUploadTasks;
  const waiting: Array<() => void> = [];
  let free = slots;
  let previous = Promise.resolve();
  let nextPartAt = 0;
  async function run(task: YtDlpTask, before: Promise<void>, controller: AbortController) {
    const {id, request} = task;
    const uploadId = 'ytdlp-' + crypto.randomUUID();
    const guard = () => {
      check();
      if(controller.signal.aborted) throw new Error('Inactive');
    };
    const call = async(command: TransferCommand) => {
      guard();
      const result = await ytdlpClient.transfer(id, command);
      if(result.error) throw new Error(result.error);
      guard();
      return result;
    };
    let started = false;
    let committing = false;
    const abort = async() => {
      if(!started) return;
      started = false;
      if(target.kind === 'telegram') await uploads.cancelDriveUpload(uploadId);
      else await client.call({op: 'ytDlpUpload', owner: target.owner, id: uploadId, control: 'cancel'});
    };
    const onAbort = () => {
      void abort().catch(() => {});
    };
    controller.signal.addEventListener('abort', onAbort);
    if(free) free--;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      // Feed several 512 KiB Telegram parts per call so fast uploads can use the configured workers.
      const length = target.kind === 'drive' ? 5 * MiB : prefs.fastUpload ? 4 * MiB : 512 * 1024;
      let offset = 0;
      let prefixName: string, prefixSize: number;
      const hashes: Uint8Array[] = [];
      // Only provisional parts need a second read. If a finalizer rewrote the
      // container, abandon the provisional upload and feed the finished file.
      const digest = async(bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      for(;;) {
        const {ready, size, name, bytes} = await call({action: 'read', offset, length});
        if(ready && hashes.length) {
          let matches = name === prefixName && size === prefixSize;
          for(let i = 0; matches && i < hashes.length; ++i) {
            const part = await call({action: 'read', offset: i * length, length, verify: true});
            const hash = await digest(part.bytes);
            matches = hashes[i].every((value, j) => value === hash[j]);
          }
          hashes.length = 0;
          if(!matches) {
            await abort();
            offset = 0;
            continue;
          }
        }
        if(!bytes?.length) {
          if(ready) throw new Error('Storage');
          await wait(250);
          continue;
        }
        if(size > limit) throw new Error('tooLarge');
        if(!ready) {
          if(!offset) {
            prefixName = name;
            prefixSize = size;
          }
          hashes.push(await digest(bytes));
        }
        const last = offset + bytes.length === size;
        if(last && !ready) throw new Error('Storage');
        guard();
        started = true;
        if(target.kind === 'drive') {
          if(settings.uploadSpeedLimitEnabled && settings.uploadSpeedLimitKBps) {
            const at = Math.max(Date.now(), nextPartAt);
            nextPartAt = at + bytes.length * 1000 / (settings.uploadSpeedLimitKBps * 1024);
            await wait(at - Date.now());
            guard();
          }
          if(last) {
            await call({action: 'commit'});
            committing = true;
          }
          const result = await client.call({
            op: 'ytDlpUpload', owner: target.owner, id: uploadId, parentId: target.parentId, offset, size, name
          }, bytes);
          if(!!result.done !== last) throw new Error('Pending');
          if(last) client.saveUploadHistory(rows => [
            {id, name, size, status: 2, progress: 100, updated: Math.floor(Date.now() / 1000)}, ...rows
          ]);
        } else {
          const mime = getFileMimeType({file_name: name}) || 'application/octet-stream';
          const input = await uploads.feedDriveUpload(uploadId, size, mime, offset, bytes);
          if(last) {
            if(input?._ !== 'inputFile' && input?._ !== 'inputFileBig') throw new Error('Upload');
            input.name = name;
            const media = video ? {id, size, name, width: 0, height: 0, duration: 0} : undefined;
            const thumb = media ? await probeUploadVideo((await call({action: 'media'})).url, media, prefs.uploadPoster) : undefined;
            if(prefs.uploadOrder !== 'completion') await before;
            if(await managers.appPeersManager.getStarsAmount(target.peerId)) throw new Error('Paid');
            await call({action: 'commit'});
            committing = true;
            await messages.sendDriveVideo({
              peerId: target.peerId, threadId: target.threadId, file: input, mime, video: media, thumb,
              caption: prefs.uploadCaption ? name : '', randomId: request.transfer.randomId
            });
          }
        }
        offset += bytes.length;
        if(last) {
          await ytdlpClient.transfer(id, {action: 'complete'});
          return;
        }
      }
    } catch(caught) {
      const error = caught as Error & {type?: string};
      await abort().catch(() => {});
      if(!controller.signal.aborted && error.message !== 'Inactive') {
        await ytdlpClient.transfer(id, {action: 'fail', error: committing ? 'Unconfirmed' : error.type || error.message}).catch(() => {});
      }
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
      if(running.get(id) === controller) running.delete(id);
      if(waiting.length) waiting.shift()();
      else free++;
    }
  }

  for(const file of files) {
    check();
    const task = retry ? await ytdlpClient.retry(retry.id) : await ytdlpClient.download({
      ...file, transfer: {account, stream, target, randomId: randomLong()}
    });
    if(!('id' in task)) throw new Error(task.error);
    const controller = new AbortController();
    running.set(task.id, controller);
    const work = run(task, previous, controller);
    previous = Promise.all([previous, work]).then(() => {});
  }
}
