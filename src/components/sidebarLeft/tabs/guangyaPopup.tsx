import {render} from 'solid-js/web';
import animationIntersector from '@components/animationIntersector';
import appNavigationController from '@components/appNavigationController';
import PopupElement, {createPopup} from '@components/popups/indexTsx';
import {openCloudDriveWindow} from '@components/sidebarLeft/tabs/cloudDriveWindow';
import Guangya from '@components/sidebarLeft/tabs/guangya';
import styles from '@components/sidebarLeft/tabs/guangya.module.scss';
import {I18n} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';
import SolidJSHotReloadGuardProvider from '@lib/solidjs/hotReloadGuardProvider';

function isAndroidNativeApp() {
  return (globalThis as {__twebPlatform?: string}).__twebPlatform === 'android' ||
    document.documentElement.getAttribute('data-platform') === 'android';
}

function showGuangyaFullscreenPage() {
  const existing = document.querySelector<HTMLElement>('[data-android-guangya-page]');
  if(existing) return;

  const container = document.createElement('div');
  container.className = styles.androidPage;
  container.setAttribute('data-android-guangya-page', '1');
  document.body.append(container);

  let closed = false;
  const chatsRoot = document.getElementById('page-chats');
  const releaseChatHold = chatsRoot ? animationIntersector.holdUnder(chatsRoot) : undefined;
  const navItem = {
    type: 'popup' as const,
    onPop: () => {
      closePage(false);
    },
    onEscape: () => {
      closePage(true);
      return true;
    }
  };

  const closePage = (removeNav = true) => {
    if(closed) return;
    closed = true;
    releaseChatHold?.();
    if(removeNav) appNavigationController.removeItem(navItem);
    disposeRender();
    container.remove();
  };

  appNavigationController.pushItem(navItem);
  const disposeRender = render(() => (
    <SolidJSHotReloadGuardProvider>
      <div class={styles.androidPageBody}>
        <Guangya onClose={() => closePage(true)} />
      </div>
    </SolidJSHotReloadGuardProvider>
  ), container);
}

export function showGuangyaPopup(managers: AppManagers) {
  if(isAndroidNativeApp()) {
    showGuangyaFullscreenPage();
    return;
  }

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
  if(isAndroidNativeApp()) {
    showGuangyaFullscreenPage();
    return;
  }

  openCloudDriveWindow({
    id: 'guangya',
    title: () => I18n.format('Drive.Guangya', true),
    render: () => <Guangya />,
    fallback: () => showGuangyaPopup(managers)
  });
}
