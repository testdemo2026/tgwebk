import {createSignal} from 'solid-js';
import {i18n} from '@lib/langPack';
import formatBytes from '@helpers/formatBytes';
import {IconTsx} from '@components/iconTsx';
import PopupElement, {createPopup, usePopupContext} from '@components/popups/indexTsx';
import {DownloadList} from '@components/sidebarLeft/tabs/downloadCenter';
import Provider from '@lib/solidjs/hotReloadGuardProvider';
import type {AppManagers} from '@lib/managers';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';

const kind = Symbol('downloads');

function Content() {
  const popup = usePopupContext();
  const [speed, setSpeed] = createSignal(0);
  const [up, setUp] = createSignal(0);
  return <>
    <PopupElement.Header>
      <PopupElement.Title title="Downloads.Center" />
      <span class={styles.speed}><IconTsx icon="arrow_down" />{i18n('Downloads.Rate', [formatBytes(speed())])}</span>
      <span class={styles.speed}><IconTsx icon="arrow_up" />{i18n('Downloads.Rate', [formatBytes(up())])}</span>
      <PopupElement.CloseButton class={styles.close} />
    </PopupElement.Header>
    <PopupElement.Scrollable class={styles.scroll}>
      <DownloadList managers={popup.managers} close={() => popup.hide()} onSpeed={setSpeed} onUploadSpeed={setUp} />
    </PopupElement.Scrollable>
  </>;
}

export default function showDownloadCenter(managers: AppManagers) {
  if(isSessionLeaving(getManagersSession(managers)) || PopupElement.getPopups(kind).length) return;
  createPopup(() => (
    <Provider>
      <PopupElement kind={kind} managers={managers} containerClass={styles.popup} closable>
        <Content />
      </PopupElement>
    </Provider>
  ));
}
