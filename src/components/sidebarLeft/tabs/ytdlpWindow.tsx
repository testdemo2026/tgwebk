import {render} from 'solid-js/web';
import animationIntersector from '@components/animationIntersector';
import appNavigationController from '@components/appNavigationController';
import PopupElement, {createPopup} from '@components/popups/indexTsx';
import {openCloudDriveWindow} from '@components/sidebarLeft/tabs/cloudDriveWindow';
import YtDlpWorkbench from '@components/sidebarLeft/tabs/ytdlp';
import styles from '@components/sidebarLeft/tabs/ytdlp.module.scss';
import {I18n} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';
import SolidJSHotReloadGuardProvider from '@lib/solidjs/hotReloadGuardProvider';
import {isAndroidPlatform} from '@lib/tools/ytdlp';

function showYtDlpAndroidPage() {
  const existing = document.querySelector<HTMLElement>('[data-android-ytdlp-page]');
  if(existing) return;

  const container = document.createElement('div');
  container.className = styles.androidPage;
  container.setAttribute('data-android-ytdlp-page', '1');
  document.body.append(container);

  let closed = false;
  let closeOverlay: () => boolean;
  const chatsRoot = document.getElementById('page-chats');
  const releaseChatHold = chatsRoot ? animationIntersector.holdUnder(chatsRoot) : undefined;
  const navItem = {
    type: 'popup' as const,
    onPop: () => {
      closePage(false);
    },
    onEscape: (event: KeyboardEvent) => {
      if(!closeOverlay?.()) return true;
      event.preventDefault();
      event.stopImmediatePropagation();
      return false;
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
        <YtDlpWorkbench onClose={() => closePage(true)} registerBack={close => closeOverlay = close} />
      </div>
    </SolidJSHotReloadGuardProvider>
  ), container);
}

export function showYtDlpPopup(managers: AppManagers) {
  if(isAndroidPlatform()) {
    showYtDlpAndroidPage();
    return;
  }

  createPopup(() => (
    <PopupElement managers={managers} class={styles.popup} closable>
      <PopupElement.Header>
        <PopupElement.Title title="Tools.YtDlp" />
        <PopupElement.CloseButton />
      </PopupElement.Header>
      <PopupElement.Body>
        <YtDlpWorkbench />
      </PopupElement.Body>
    </PopupElement>
  ));
}

export function openYtDlpTool(managers: AppManagers) {
  if(isAndroidPlatform()) {
    showYtDlpAndroidPage();
    return;
  }

  openCloudDriveWindow({
    id: 'yt-dlp',
    title: () => I18n.format('Tools.YtDlp', true),
    width: 1080,
    height: 780,
    render: () => <YtDlpWorkbench />,
    fallback: () => showYtDlpPopup(managers)
  });
}
