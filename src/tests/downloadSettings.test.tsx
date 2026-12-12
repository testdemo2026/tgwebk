import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import {chooseDownload} from '@components/downloadChoice';
import {getAccountSession} from '@lib/accounts/getCurrentAccount';
import {downloadModeKey, offerParallelDownload} from '@lib/files/downloadMode';
import {defaults, readPreferences, savePreferences} from '@lib/files/downloadPreferences';
import rootScope from '@lib/rootScope';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {PopupPeerOptions} from '@components/popups/peer';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
let Downloads: typeof import('@components/sidebarLeft/tabs/downloads').default;
beforeAll(async() => {
  stubComponentGlobals();
  Downloads = (await import('@components/sidebarLeft/tabs/downloads')).default;
});

let popup: PopupPeerOptions;
registerHotReloadGuard({
  toastNew: vi.fn(),
  showPeerPopup: (_, options) => {
    popup = options;
    return undefined;
  }
});

describe('download settings', () => {
  afterEach(() => {
    document.documentElement.dir = '';
    localStorage.removeItem(downloadModeKey(rootScope.myId));
    document.body.replaceChildren();
  });

  it.each(['ltr', 'rtl'])('renders and toggles in %s', async(dir) => {
    document.documentElement.dir = dir;
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <Provider><Downloads /></Provider>, container);
    try {
      await vi.waitFor(() => expect(container.querySelectorAll('.row').length).toBeGreaterThanOrEqual(7));
      const toggle = container.querySelector<HTMLInputElement>('input[type=checkbox]');
      expect(toggle.checked).toBe(false);
      toggle.click();
      expect(offerParallelDownload(rootScope.myId)).toBe(true);
      expect(container.querySelectorAll('bdi')).toHaveLength(2);
      expect(container.textContent).toContain('4');
    } finally {
      dispose();
    }
  });

  it('persists tuning, offers both paths and treats dismissal as cancellation', async() => {
    const user = rootScope.myId;
    const settings = {...defaults, tasks: 3};
    await savePreferences(user, settings);
    expect(await readPreferences(user)).toEqual(settings);
    for(const mode of ['Downloads.Normal', 'Downloads.Fast', 'Cancel']) {
      popup = undefined;
      const choice = chooseDownload(user, getAccountSession());
      await vi.waitFor(() => expect(popup).toBeDefined());
      if(mode === 'Cancel') {
        popup.onCloseAfterTimeout();
        await expect(choice).rejects.toMatchObject({type: 'DOWNLOAD_CANCELED'});
      } else {
        await popup.buttons.find(({langKey}) => langKey === mode).callback(new MouseEvent('click'));
        await expect(choice).resolves.toEqual(mode === 'Downloads.Fast' ? settings : undefined);
      }
    }
    await savePreferences(user, defaults);
  });
});
