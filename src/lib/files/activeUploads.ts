import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {downloads, registerDownload, type DownloadTask} from '@lib/files/activeDownloads';
import noop from '@helpers/noop';

export function initUploads() {
  const current = new Map<string, DownloadTask>();
  function configure() {
    const user = rootScope.myId;
    const managers = bindManagersToSession(rootScope.managers);
    if(!user) return;
    void import('@lib/files/downloadPreferences').then(async({readPreferences, uploadSettings}) => {
      const prefs = await readPreferences(user);
      await managers.apiFileManager.configureUploads(uploadSettings(prefs));
    }).catch(noop);
  }
  configure();
  rootScope.addEventListener('account_switched', configure);

  function finish(task: DownloadTask, phase: 'completed' | 'failed' | 'cancelled') {
    current.delete(task.data.mediaId);
    task.control = undefined;
    if(phase === 'cancelled') task.remove();
    else {
      if(phase === 'completed') task.sync(phase, task.data.size, 0);
      task.set(phase);
    }
  }

  rootScope.addEventListener('upload_state', ({id, name, size, fast, phase, peerId, mid}) => {
    const user = rootScope.myId;
    if(!user) return;
    let task = current.get(id);
    if(phase === 'cancelled' || phase === 'failed') {
      if(task?.user === user) finish(task, phase);
      return;
    }
    if(phase === 'sending') {
      if(task?.user === user) {
        task.control = undefined;
        task.sync('active', size, 0);
      }
      return;
    }
    if(!task) {
      task = registerDownload(user, {upload: true, name, size, fast, mediaId: id, source: {peerId, mid}});
      current.set(id, task);
      task.control = action => {
        if(action === 'priority' || rootScope.myId !== user) return;
        void rootScope.managers.apiFileManager.controlUpload(id, action).catch(noop);
      };
    }
    if(task.user !== user || task.phase() === phase) return;
    if(phase === 'active') task.start(task.progress().done);
    else task.set(phase);
  });
  rootScope.addEventListener('download_progress', progress => {
    const task = current.get(progress.fileName);
    if(task && task.user === rootScope.myId) task.update(progress);
  });
  // Acknowledging the last slice does not guarantee that Telegram accepted
  // the message. Use the final message id for the jump link, also for albums.
  rootScope.addEventListener('message_sent', ({tempMessage, mid}) => {
    for(const id of tempMessage?.uploadingFileName || []) {
      const task = current.get(id);
      if(!task || task.user !== rootScope.myId) continue;
      task.data.source.mid = mid;
      finish(task, 'completed');
    }
  });
  rootScope.addEventListener('message_error', ({peerId, tempId}) => {
    for(const task of current.values()) {
      const source = task.data.source;
      if(task.user === rootScope.myId && source.peerId === peerId && source.mid === tempId) finish(task, 'failed');
    }
  });
  rootScope.addEventListener('logging_out', () => {
    for(const task of current.values()) {
      if(!downloads(task.user).includes(task)) current.delete(task.data.mediaId);
    }
  });
}
