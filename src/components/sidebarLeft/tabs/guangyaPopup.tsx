import PopupElement, {createPopup} from '@components/popups/indexTsx';
import {openCloudDriveWindow} from '@components/sidebarLeft/tabs/cloudDriveWindow';
import Guangya from '@components/sidebarLeft/tabs/guangya';
import styles from '@components/sidebarLeft/tabs/guangya.module.scss';
import {I18n} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';

export function showGuangyaPopup(managers: AppManagers) {
  createPopup(() => (
    <PopupElement managers={managers} class={styles.popup} closable>
      <PopupElement.Header>
        <PopupElement.Title title="Drive.Guangya" />
        <PopupElement.CloseButton />
      </PopupElement.Header>
      <PopupElement.Body>
        <Guangya />
      </PopupElement.Body>
    </PopupElement>
  ));
}

export function showGuangya(managers: AppManagers) {
  openCloudDriveWindow({
    id: 'guangya',
    title: I18n.format('Drive.Guangya', true),
    render: () => <Guangya />,
    fallback: () => showGuangyaPopup(managers)
  });
}
