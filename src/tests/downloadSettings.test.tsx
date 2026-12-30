import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {SuperTabProvider} from '@components/solidJsTabs/superTabProvider';
import type SliderSuperTab from '@components/sliderTab';
import {getIconContent} from '@components/icon';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import {chooseDownload} from '@components/downloadChoice';
import {getAccountSession} from '@lib/accounts/getCurrentAccount';
import {downloadModeKey, offerParallelDownload} from '@lib/files/downloadMode';
import {defaults, readPreferences, savePreferences} from '@lib/files/downloadPreferences';
import rootScope from '@lib/rootScope';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {PopupPeerOptions} from '@components/popups/peer';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
// Render the real InlineSelect portal and options without animated transitions in jsdom.
vi.mock('solid-transition-group', async importOriginal => ({
  ...await importOriginal<typeof import('solid-transition-group')>(),
  Transition: (props: {children: unknown}) => () => props.children
}));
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

  it.each(['ltr', 'rtl'])('opens each settings tab and returns from JSON import in %s', async(dir) => {
    document.documentElement.dir = dir;
    const {default: TransferSettings} = await import('@components/sidebarLeft/tabs/transferSettings');
    const tabs = {AppUploadSettingsTab: class {}, AppDownloadSettingsTab: class {}, AppDriveTransferSettingsTab: class {}};
    registerHotReloadGuard({tabs: tabs as any});
    const open = vi.fn();
    const createTab = vi.fn(() => ({open}));
    const self = {slider: {createTab}, managers: {}} as unknown as SliderSuperTab;
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => (
      <Provider><SuperTabProvider self={self}><TransferSettings /></SuperTabProvider></Provider>
    ), container);
    try {
      const rows = container.querySelectorAll<HTMLElement>('.row');
      expect(rows).toHaveLength(3);
      expect(rows[0].textContent).toContain('Transfers.UploadSettings');
      expect(rows[1].textContent).toContain('Transfers.DownloadSettings');
      expect(rows[2].textContent).toContain('Drive.TransferPreferences');
      expect([...rows].map(row => row.querySelector('.row-icon-icon').textContent))
      .toEqual([getIconContent('upload'), getIconContent('download'), getIconContent('forward')]);
      rows.forEach(row => row.click());
      expect(createTab.mock.calls).toEqual([[tabs.AppUploadSettingsTab], [tabs.AppDownloadSettingsTab], [tabs.AppDriveTransferSettingsTab]]);
      expect(open).toHaveBeenCalledTimes(3);
      const drop = container.querySelector('button[data-download-drop]');
      expect(drop.textContent).toContain('Downloads.Drop');
      const event = new Event('drop', {cancelable: true});
      Object.defineProperty(event, 'dataTransfer', {value: {files: [{name: 'bad.json', text: async() => '{}'}]}});
      drop.dispatchEvent(event);
      await vi.waitFor(() => expect(container.textContent).toContain('Downloads.ImportInvalid'));
      expect(container.querySelector('.row')).toBeNull();
      container.querySelector('button').click();
      expect(container.querySelectorAll('.row')).toHaveLength(3);
      expect(container.querySelector('[data-download-drop]')).toBeTruthy();
    } finally {
      dispose();
    }
  });

  it('sets both directions and the global recipient independently of any drive login', async() => {
    const {default: Settings} = await import('@components/sidebarLeft/tabs/driveTransferSettings');
    const {exportDestination, exportSettingsFor, importSettingsFor, ytDlpSettingsFor} = await import('@lib/files/exportSettings');
    const {driveSettingsFor} = await import('@lib/files/driveSettings');
    const picker = await import('@components/driveToTelegram');
    const target = {peerId: -12, threadId: 42, title: 'Movies / Films'};
    const pick = vi.spyOn(picker, 'pickExportTarget').mockResolvedValueOnce(target);
    const previous = rootScope.myId;
    rootScope.myId = 9237;
    const bridge = Object.getOwnPropertyDescriptor(globalThis, 'desktopYtDlp');
    Object.defineProperty(globalThis, 'desktopYtDlp', {value: {transfer: vi.fn()}, configurable: true});
    const key = 'guangya.settings.9237';
    const original = {telegramStream: true, telegramConfirm: true, telegramNotify: false, telegramDedup: false, proxyMode: 'system'};
    localStorage.setItem(key, JSON.stringify(original));
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <Provider><Settings /></Provider>, container);
    const row = (key: string) => Array.from(container.querySelectorAll<HTMLElement>('.row')).find(el => el.textContent.includes(key));
    const select = async(name: string, value: string) => {
      row(name).click();
      const option = () => Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(el => el.textContent.includes(value));
      await vi.waitFor(() => expect(option(), document.body.textContent).toBeTruthy());
      option().click();
    };
    try {
      expect(container.textContent).toContain('Drive.ToCloud');
      expect(container.textContent).toContain('Drive.ToTelegram');
      await select('Tools.YtDlpToTelegram', 'Drive.TelegramStream');
      expect(ytDlpSettingsFor(9237).read()).toEqual({telegram: true, drive: false});
      expect(ytDlpSettingsFor(9238).read()).toEqual({telegram: false, drive: false});
      await select('Tools.YtDlpToDrive', 'Drive.TelegramStream');
      expect(ytDlpSettingsFor(9237).read().drive).toBe(true);
      expect(row('Drive.DefaultTarget').textContent).toContain('Drive.AskTarget');
      row('Drive.DefaultTarget').click();
      await vi.waitFor(() => expect(row('Drive.DefaultTarget').textContent).toContain(target.title));
      expect(exportDestination(9237).read()).toEqual(target);
      expect(exportDestination(9238).read()).toBeUndefined();
      row('Drive.ClearTarget').click();
      expect(exportDestination(9237).read()).toBeUndefined();
      expect(row('Drive.TelegramMode').textContent).toContain('Drive.TelegramStream');
      const switches = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
      expect(Array.from(switches, input => input.checked)).toEqual([true, false, false, true, true, false, true, false]);
      await select('Drive.TelegramMode', 'Drive.TelegramNormal');
      switches[0].click();
      switches[1].click();
      expect(importSettingsFor(9237).read()).toMatchObject({
        telegramStream: false, telegramConfirm: false, telegramNotify: true, telegramDedup: false
      });
      expect(JSON.parse(localStorage.getItem(key))).toEqual(original);
      driveSettingsFor(9237).saveSettings({maxUploadTasks: 2});
      expect(importSettingsFor(9237).read().telegramDedup).toBe(false);
      switches[5].click();
      expect(importSettingsFor(9237).read().telegramKeepCache).toBe(true);
      expect(exportSettingsFor(9237).read().keepCache).toBe(false);
      switches[7].click();
      expect(exportSettingsFor(9237).read().keepCache).toBe(true);
      switches[6].click();
      expect(container.textContent).not.toContain('Drive.ExportOrder');
      expect(container.textContent).not.toContain('Drive.SendAs');
      expect(container.textContent).not.toContain('Drive.ExportCaption');
      expect(container.textContent).not.toContain('Drive.ExportPoster');
      expect(exportSettingsFor(9237).read()).toEqual({force: true, stream: true, keepCache: true});
      expect(exportSettingsFor(9238).read()).toEqual({force: false, stream: true, keepCache: false});
      exportDestination(9237).save(target);
      row('Transfers.ResetTransfer').click();
      expect(ytDlpSettingsFor(9237).read()).toEqual({telegram: false, drive: false});
      expect(exportDestination(9237).read()).toBeUndefined();
      expect(importSettingsFor(9237).read()).toEqual(importSettingsFor(9238).read());
      expect(exportSettingsFor(9237).read()).toEqual(exportSettingsFor(9238).read());
      expect(driveSettingsFor(9237).loadSettings().maxUploadTasks).toBe(2);
      expect(row('Drive.TelegramMode').textContent).toContain('Drive.TelegramStream');
      expect(importSettingsFor(9238).read().telegramDedup).toBe(true);
    } finally {
      pick.mockRestore();
      if(bridge) Object.defineProperty(globalThis, 'desktopYtDlp', bridge);
      else Reflect.deleteProperty(globalThis, 'desktopYtDlp');
      localStorage.removeItem('ytdlp.transfer.9237');
      dispose();
      rootScope.myId = previous;
      for(const k of [key, 'drive.export.options.9237', 'drive.toTelegram.options.9237', 'drive.import.options.9237', 'drive.export.target.9237', 'drive.export.target.9238']) {
        localStorage.removeItem(k);
      }
    }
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
      expect(container.textContent).toContain(String(defaults.threads));
      expect(container.querySelector('[data-download-drop]')).toBeNull();
      expect(container.textContent).not.toContain('Transfers.Fast');
      expect(container.textContent).toContain('Downloads.Enable');
      expect(container.querySelector('article, progress')).toBeNull();
    } finally {
      dispose();
    }
  });

  it('shares sending options and keeps transfer reset separate from upload reset', async() => {
    const {default: Uploads} = await import('@components/sidebarLeft/tabs/uploads');
    const {exportSettingsFor} = await import('@lib/files/exportSettings');
    const previous = rootScope.myId;
    const user = rootScope.myId = 9241;
    const key = 'drive.export.options.' + user;
    localStorage.setItem(key, JSON.stringify({order: 'descending', caption: true, video: false, poster: false, keepCache: true}));
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <Provider><Uploads /></Provider>, container);
    const row = (key: string) => Array.from(container.querySelectorAll<HTMLElement>('.row')).find(el => el.textContent.includes(key));
    try {
      await vi.waitFor(() => expect(row('Drive.ExportOrder')?.textContent).toContain('Drive.OrderDescending'));
      expect(row('Drive.ExportPoster')).toBeUndefined();
      row('Transfers.Media').querySelector('input').click();
      await vi.waitFor(() => expect(row('Drive.ExportPoster')).toBeTruthy());
      row('Drive.ExportOrder').click();
      const option = () => Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(el => el.textContent.includes('Drive.OrderSelection'));
      await vi.waitFor(() => expect(option()).toBeTruthy());
      option().click();
      await vi.waitFor(async() => expect(await readPreferences(user)).toMatchObject({uploadMedia: true, uploadOrder: 'selection', uploadCaption: true, uploadPoster: false}));
      row('Transfers.ResetUpload').click();
      await vi.waitFor(async() => expect(await readPreferences(user)).toMatchObject({uploadMedia: true, uploadOrder: 'completion', uploadCaption: false, uploadPoster: true}));
      expect(exportSettingsFor(user).read().keepCache).toBe(true);
    } finally {
      dispose();
      rootScope.myId = previous;
      localStorage.removeItem(key);
    }
  });

  it('resets uploads without changing downloads', async() => {
    const {default: Uploads} = await import('@components/sidebarLeft/tabs/uploads');
    const user = rootScope.myId;
    await savePreferences(user, {...defaults, fastUpload: true, uploadRate: 8, delay: 10});
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <Provider><Uploads /></Provider>, container);
    try {
      await vi.waitFor(() => expect(container.textContent).toContain('Transfers.Fast'));
      expect(container.textContent).not.toContain('Downloads.Enable');
      expect(container.querySelector('[data-download-drop]')).toBeNull();
      expect(container.textContent).toContain('Transfers.Threads');
      const rows = container.querySelectorAll<HTMLElement>('.row');
      rows[rows.length - 1].click();
      await vi.waitFor(async() => expect(await readPreferences(user)).toEqual({...defaults, delay: 10}));
      expect(container.textContent).not.toContain('Transfers.Threads');
    } finally {
      dispose();
      await savePreferences(user, defaults);
    }
  });

  it('resets download options and paths independently without changing uploads', async() => {
    const user = rootScope.myId;
    const destination = {name: 'Folder'} as FileSystemDirectoryHandle;
    const folders = {destination, destinationPath: 'D:/a/Folder', cache: destination, cachePath: 'D:/b/Folder', cacheId: 'test'};
    const settings = {...defaults, uploadRate: 8};
    await savePreferences(user, {...settings, ...folders, resume: false, tasks: 3, delay: 10, extensions: 'zip', prefix: false});
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <Provider><Downloads /></Provider>, container);
    try {
      await vi.waitFor(() => expect(container.querySelectorAll('bdi')).toHaveLength(2));
      const paths = [...container.querySelectorAll('bdi')];
      expect(paths.map((node) => node.textContent)).toEqual([folders.destinationPath, folders.cachePath]);
      const rows = container.querySelectorAll<HTMLElement>('.row');
      rows[rows.length - 1].click();
      await vi.waitFor(async() => expect(await readPreferences(user)).toEqual({...settings, ...folders}));
      (paths[1].closest('.row').nextElementSibling as HTMLElement).click();
      await vi.waitFor(async() => expect(await readPreferences(user)).toEqual(settings));
      expect(paths.some((node) => node.textContent.includes('Folder'))).toBe(false);
    } finally {
      dispose();
      await savePreferences(user, defaults);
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

  it('allows changing and resetting the cache folder via Android native bridge without showDirectoryPicker', async() => {
    const safUri = 'content://com.android.externalstorage.documents/tree/primary%3ADownload%2FTwebCache';
    let savedCache = '';
    const cacheFolder = vi.fn(async(_dir: string, mode: 'change' | 'reset' | 'get') => {
      if(mode === 'get') return savedCache;
      if(mode === 'reset') {
        savedCache = '';
        return '';
      }
      savedCache = safUri;
      return safUri;
    });
    const folder = vi.fn(async() => '/data/user/0/org.tweb.android/files/Downloads');
    const win = window as Window & {desktopDownloads?: Record<string, unknown>, showDirectoryPicker?: unknown};
    const prevBridge = win.desktopDownloads;
    const prevPicker = win.showDirectoryPicker;
    delete win.showDirectoryPicker;
    win.desktopDownloads = {
      paths: vi.fn(async() => ({
        destination: '/data/user/0/org.tweb.android/files/Downloads',
        cache: '/data/user/0/org.tweb.android/files/Cache/Telegram'
      })),
      folder,
      cacheFolder,
      saved: vi.fn(async() => null),
      show: vi.fn(async() => true),
      selected: vi.fn(async() => undefined),
      target: vi.fn(async() => undefined),
      exists: vi.fn(async() => false)
    };
    vi.resetModules();
    const {render: renderAndroid} = await import('solid-js/web');
    const {default: AndroidProvider, registerHotReloadGuard: registerAndroidGuard} = await import('@lib/solidjs/hotReloadGuardProvider');
    registerAndroidGuard({toastNew: vi.fn(), showPeerPopup: vi.fn()});
    const {default: AndroidDownloads} = await import('@components/sidebarLeft/tabs/downloads');
    const {readPreferences: readAndroidPrefs, savePreferences: saveAndroidPrefs} = await import('@lib/files/downloadPreferences');
    const {default: androidRootScope} = await import('@lib/rootScope');
    const user = androidRootScope.myId;
    await saveAndroidPrefs(user, defaults);
    const container = document.body.appendChild(document.createElement('div'));
    const dispose = renderAndroid(() => <AndroidProvider><AndroidDownloads /></AndroidProvider>, container);
    try {
      await vi.waitFor(() => expect(container.querySelectorAll('bdi')).toHaveLength(2));
      expect(container.textContent).toContain('Downloads.Local');
      expect(container.textContent).not.toContain('Downloads.Unsupported');
      const cacheRow = container.querySelectorAll('bdi')[1].closest<HTMLElement>('.row');
      expect(cacheRow.classList.contains('is-disabled')).toBe(false);
      cacheRow.click();
      await vi.waitFor(() => expect(container.querySelectorAll('bdi')[1].textContent).toBe('Internal Storage/Download/TwebCache'));
      expect(cacheFolder).toHaveBeenCalledWith('', 'change');
      expect((await readAndroidPrefs(user)).cachePath).toBe(safUri);
      const resetRow = Array.from(container.querySelectorAll<HTMLElement>('.row')).find(el => el.textContent.includes('Downloads.ResetFolders'));
      expect(resetRow).toBeTruthy();
      resetRow.click();
      await vi.waitFor(() => expect(container.querySelectorAll('bdi')[1].textContent).toBe('/data/user/0/org.tweb.android/files/Cache/Telegram'));
      expect(cacheFolder).toHaveBeenCalledWith('', 'reset');
      expect((await readAndroidPrefs(user)).cachePath).toBeUndefined();
    } finally {
      dispose();
      await saveAndroidPrefs(user, defaults);
      win.desktopDownloads = prevBridge;
      win.showDirectoryPicker = prevPicker;
      vi.resetModules();
    }
  });
});
