import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {AppManagers} from '@lib/managers';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {ObjectURLScope} from '@helpers/objectUrlScope';
import createDownloadAnchor from '@helpers/dom/createDownloadAnchor';
import {i18n} from '@lib/langPack';
import type {ExportOptions} from '@appManagers/utils/messages/exportChat';

export async function collectChatJson(
  peerId: PeerId,
  options: ExportOptions,
  all: boolean,
  page: AppManagers['appMessagesManager']['getChatExportPage'],
  cancelled: () => boolean,
  progress: (count: number) => void
) {
  const chunks: BlobPart[] = ['{"id":' + Math.abs(peerId) + ',"messages":['];
  let offset = 0, count = 0;
  do {
    if(cancelled()) return;
    const {rows, next} = await page(peerId, offset, options);
    if(cancelled()) return;
    if(next && offset && next >= offset) throw new Error('History cursor did not advance');
    if(rows.length) {
      chunks.push(new Blob([(count ? ',' : '') + rows.map((row) => JSON.stringify(row)).join(',')]));
      count += rows.length;
      progress(count);
    }
    offset = next;
  } while(all && offset);
  chunks.push(']}');
  return {count, blob: new Blob(chunks, {type: 'application/json'})};
}

export default function showChatExport(managers: AppManagers, peerId: PeerId) {
  const session = getManagersSession(managers);
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  let stopped = false;
  const cancelled = () => stopped || isSessionLeaving(session);
  if(cancelled()) return;
  hotReloadGuard.showPeerPopup('popup-confirmation', {
    peerId,
    titleLangKey: 'Downloads.Export',
    descriptionLangKey: 'Downloads.ExportHint',
    content: status,
    checkboxes: [
      {text: 'Downloads.ExportAll'},
      {text: 'Downloads.ExportTextOnly'},
      {text: 'Downloads.ExportContent'}
    ],
    onClose: () => stopped = true,
    buttons: [{
      langKey: 'Downloads.ExportSave',
      preloader: true,
      callback: async(_, checked) => {
        try {
          const result = await collectChatJson(peerId, {
            mediaOnly: !checked.has('Downloads.ExportTextOnly'),
            withContent: checked.has('Downloads.ExportContent')
          }, checked.has('Downloads.ExportAll'), managers.appMessagesManager.getChatExportPage,
          cancelled, (count) => status.replaceChildren(i18n('Downloads.ExportProgress', [String(count)])));
          if(!result || cancelled()) return;
          if(!result.count) {
            status.replaceChildren(i18n('Downloads.ExportEmpty'));
            return false;
          }
          const urls = new ObjectURLScope();
          const url = urls.create(result.blob);
          createDownloadAnchor(url, 'tdl-export-' + Math.abs(peerId) + '.json', () => setTimeout(() => urls.dispose(), 10000));
        } catch{
          if(!cancelled()) status.replaceChildren(i18n('Downloads.ExportFailed'));
          return false;
        }
      }
    }, {langKey: 'Cancel', isCancel: true}]
  });
}
