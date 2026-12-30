import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {AppManagers} from '@lib/managers';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {ObjectURLScope} from '@helpers/objectUrlScope';
import createDownloadAnchor from '@helpers/dom/createDownloadAnchor';
import {i18n} from '@lib/langPack';
import formatBytes from '@helpers/formatBytes';
import styles from '@components/chat/exportJson.module.scss';
import exportFilters from '@components/chat/exportFilters';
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
  const seen = new Set<string>();
  let offset = 0, count = 0, bytes = 0, unknown = 0;
  do {
    if(cancelled()) return;
    const {rows: candidates, files, next} = await page(peerId, offset, options);
    if(cancelled()) return;
    if(next && offset && next >= offset) throw new Error('History cursor did not advance');
    const rows = candidates.filter((row) => {
      const file = files?.[row.id];
      if(!file) return true;
      if(options.unique) {
        if(seen.has(file.id)) return false;
        seen.add(file.id);
      }
      if(file.size == null) ++unknown;
      else bytes += file.size;
      return true;
    });
    if(rows.length) {
      chunks.push(new Blob([(count ? ',' : '') + rows.map((row) => JSON.stringify(row)).join(',')]));
      count += rows.length;
      progress(count);
    }
    offset = next;
  } while(all && offset);
  chunks.push(']}');
  return {count, bytes, unknown, blob: new Blob(chunks, {type: 'application/json'})};
}

export default function showChatExport(managers: AppManagers, peerId: PeerId) {
  const session = getManagersSession(managers);
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  let stopped = false;
  const cancelled = () => stopped || isSessionLeaving(session);
  if(cancelled()) return;
  let revision = 0;
  const {form, read, dispose} = exportFilters(invalidate);
  form.append(status);
  function invalidate() {
    status.replaceChildren();
    ++revision;
  }
  let popup: Element;
  let scanning = false;
  async function scan(checked: Set<string>, preview: boolean) {
    if(scanning) return false;
    if(!popup) {
      popup = form.closest('.popup');
      popup?.addEventListener('input', invalidate);
      popup?.addEventListener('change', invalidate);
    }
    const version = revision;
    const interrupted = () => cancelled() || version !== revision;
    const filters = read();
    if(!filters) {
      status.replaceChildren(i18n('Downloads.InvalidRange'));
      status.scrollIntoView({block: 'nearest'});
      return false;
    }
    scanning = true;
    try {
      status.replaceChildren(i18n('Downloads.ExportProgress', ['0']));
      const result = await collectChatJson(peerId, {
        ...filters,
        mediaOnly: !checked.has('Downloads.ExportTextOnly'),
        withContent: checked.has('Downloads.ExportContent')
      }, checked.has('Downloads.ExportAll'), managers.appMessagesManager.getChatExportPage,
      interrupted, (count) => status.replaceChildren(i18n('Downloads.ExportProgress', [String(count)])));
      if(interrupted() || !result) return false;
      if(!result.count) {
        status.replaceChildren(i18n('Downloads.ExportEmpty'));
        return false;
      }
      if(preview) {
        status.replaceChildren(i18n('Downloads.Matches', [String(result.count)]), ' · ', formatBytes(result.bytes));
        if(result.unknown) status.append(' + ', i18n('Downloads.UnknownSize', [String(result.unknown)]));
        return false;
      }
      const urls = new ObjectURLScope();
      const url = urls.create(result.blob);
      createDownloadAnchor(url, 'tdl-export-' + Math.abs(peerId) + '.json', () => setTimeout(() => urls.dispose(), 10000));
    } catch{
      if(!interrupted()) status.replaceChildren(i18n('Downloads.ExportFailed'));
      return false;
    } finally {
      if(!interrupted() && status.isConnected) status.scrollIntoView({block: 'nearest'});
      scanning = false;
    }
  }
  hotReloadGuard.showPeerPopup('popup-confirmation ' + styles.popup, {
    peerId,
    titleLangKey: 'Downloads.Export',
    descriptionLangKey: 'Downloads.ExportHint',
    content: form,
    scrollable: true,
    checkboxes: [
      {text: 'Downloads.ExportAll'},
      {text: 'Downloads.ExportTextOnly'},
      {text: 'Downloads.ExportContent'}
    ],
    onCloseAfterTimeout: dispose,
    onClose: () => {
      stopped = true;
      popup?.removeEventListener('input', invalidate);
      popup?.removeEventListener('change', invalidate);
    },
    buttons: [{
      langKey: 'Downloads.ExportSave',
      preloader: true,
      callback: (_, checked) => scan(checked, false)
    }, {
      langKey: 'Downloads.Preview',
      preloader: true,
      callback: (_, checked) => scan(checked, true)
    }, {langKey: 'Cancel', isCancel: true}]
  });
}
