import {focusMainAppWindow} from '@components/mediaViewer/viewerWindow';
import {showSharingPicker2Popup} from '@components/popups/pickUser';
import getPeerTitleText from '@components/wrappers/getPeerTitleText';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {readPreferences} from '@lib/files/downloadPreferences';
import {exportDestination, exportSettingsFor, type ExportTarget} from '@lib/files/exportSettings';
import {exportRunner, exportLabels, orderFiles} from '@lib/files/telegramExportRunner';
import type {DriveItem} from '@lib/files/guangya';
import rootScope from '@lib/rootScope';

export {exportLabels};

export async function pickExportTarget(doc: Document, video: boolean): Promise<ExportTarget | undefined> {
  const session = getAccountSession();
  focusMainAppWindow();
  try {
    const picked = await showSharingPicker2Popup({
      chatRightsActions: [video ? 'send_videos' : 'send_docs'], useTopics: true,
      excludeMonoforums: true, excludeBotforums: true
    }).catch((error): undefined => {
      if(error) throw error;
      return undefined;
    });
    if(!picked || isSessionLeaving(session)) return;
    const {peerId, threadId} = picked;
    const name = await getPeerTitleText({peerId, plainText: true});
    const topic = threadId && await getPeerTitleText({peerId, threadId, plainText: true});
    if(!isSessionLeaving(session)) return {peerId, threadId, title: name + (topic ? ' / ' + topic : '')};
  } finally {
    doc.defaultView?.focus();
  }
}

export default async function driveToTelegram(doc: Document, items: DriveItem[], active: () => boolean) {
  const runner = exportRunner();
  const user = rootScope.myId;
  const current = () => active() && runner.active();
  const prefs = await readPreferences(user);
  if(!current()) return;
  const options = {
    ...exportSettingsFor(user).read(), video: prefs.uploadMedia, order: prefs.uploadOrder,
    caption: prefs.uploadCaption, poster: prefs.uploadPoster
  };
  const files = await runner.scan(items, current);
  if(!current()) return;
  if(files.every(file => file.tooLarge)) throw new Error('tooLarge');
  const target = exportDestination(user).read() || await pickExportTarget(doc, options.video);
  if(!target || !current()) return;
  const reasons = await runner.check(orderFiles(files, options.order), target, options, true);
  const queued = reasons.filter(reason => !reason).length;
  const skipped = reasons.length - queued;
  const summary = queued ? '已加入转存队列 ' + queued + ' 项 · ' + target.title : '';
  if(!skipped) return summary;
  const details = [...new Set(reasons.filter(Boolean))].map(reason =>
    reason === 'queued' ? '已在队列' : exportLabels[reason] || reason);
  return [summary, '已跳过 ' + skipped + ' 项（' + details.join('、') + '）'].filter(Boolean).join(' · ');
}
