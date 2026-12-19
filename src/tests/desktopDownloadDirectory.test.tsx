import {afterAll, beforeAll, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import rootScope from '@lib/rootScope';
import {driveSettingsFor} from '@lib/files/driveSettings';

vi.mock('@lib/apiManagerProxy', () => ({
  default: {getCacheContext: () => ({downloaded: 0, type: '', url: ''})}
}));

const desktop = vi.hoisted(() => {
  const api = {folder: vi.fn(), paths: async() => ({destination: 'D:/Downloads', cache: 'D:/Cache'})};
  vi.stubGlobal('desktopDownloads', api);
  return api;
});
const previous = rootScope.myId;
const user = 70231 as PeerId;
const settings = driveSettingsFor(user);
const path = 'D:/Downloads/' + 'long-directory/'.repeat(8) + '视频';

beforeAll(async() => {
  stubComponentGlobals();
  registerHotReloadGuard({toastNew: vi.fn()});
  await import('@components/sidebarLeft/tabs/guangya');
  rootScope.myId = user;
});

afterAll(() => {
  rootScope.myId = previous;
  localStorage.removeItem('guangya.settings.' + user);
  vi.unstubAllGlobals();
});

it('shares changes in both directions with both settings screens mounted', async() => {
  const {default: Downloads} = await import('@components/sidebarLeft/tabs/downloads');
  const {default: Guangya} = await import('@components/sidebarLeft/tabs/guangya');
  vi.stubGlobal('guangya', async(_key: string, args: {op: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'test-account'};
    return {items: [] as never[]};
  });
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider>
    <div id="tg"><Downloads /></div>
    <div id="drive"><Guangya /></div>
  </Provider>, container);
  const tg = container.querySelector('#tg');
  const drive = container.querySelector('#drive');
  const button = (label: string) => [...drive.querySelectorAll('button')].find(item => item.textContent.includes(label));
  const toggle = (panel: Element) => [...panel.querySelectorAll('.row')].find(row =>
    row.textContent.includes('Drive.SettingsUseDefaultDir')).querySelector<HTMLInputElement>('input');
  try {
    await vi.waitFor(() => expect(drive.querySelector('button[title="test-account"]')).toBeTruthy());
    drive.querySelector<HTMLButtonElement>('button[title="test-account"]').click();
    button('Drive.AccountSettings').click();
    await vi.waitFor(() => expect(button('Drive.SettingsTransfer')).toBeTruthy());
    button('Drive.SettingsTransfer').click();
    await vi.waitFor(() => expect(tg.textContent).toContain('D:/Downloads'));
    desktop.folder.mockResolvedValueOnce(path);
    tg.querySelector('bdi').closest<HTMLElement>('.row').click();
    await vi.waitFor(() => expect(drive.textContent).toContain(path));
    toggle(tg).click();
    expect(toggle(drive).checked).toBe(true);
    toggle(drive).click();
    expect(toggle(tg).checked).toBe(false);
    desktop.folder.mockResolvedValueOnce('E:/other');
    button('Drive.SettingsChange').click();
    await vi.waitFor(() => expect(tg.textContent).toContain('E:/other'));
  } finally {
    dispose();
    container.remove();
  }
});

it('asks once before descending into a drive folder and cancels before creating any requests', async() => {
  const {default: Guangya} = await import('@components/sidebarLeft/tabs/guangya');
  const bridge = vi.fn(async(_key: string, args: {op: string, parentId?: string, dir?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'files') return {items: args.parentId ?
      [{id: '1', name: 'a.png'}, {id: '2', name: 'b.png'}] : [{id: 'folder', name: 'files', folder: true}]};
    return {};
  });
  vi.stubGlobal('guangya', bridge);
  settings.saveSettings({downloadDir: path, useDefaultDownloadDir: false});
  desktop.folder.mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce('D:/once');
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const action = () => container.querySelector<HTMLButtonElement>('[data-entry] button[aria-label="Drive.DownloadFile"]');
  const downloads = () => bridge.mock.calls.filter(([, args]) => args.op === 'download');
  try {
    await vi.waitFor(() => expect(action()).toBeTruthy());
    action().click();
    await vi.waitFor(() => expect(desktop.folder).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(action().disabled).toBe(false));
    expect(downloads()).toHaveLength(0);
    action().click();
    await vi.waitFor(() => expect(desktop.folder).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(downloads()).toHaveLength(2));
    expect(downloads().map(([, args]) => args.dir)).toEqual(['D:/once', 'D:/once']);
    expect(settings.loadSettings().downloadDir).toBe(path);
  } finally {
    dispose();
    container.remove();
  }
});

it.each([false, true])('resolves one desktop folder before registering Telegram batch tasks (fast=%s)', async fast => {
  const {AppDownloadManager} = await import('@lib/appDownloadManager');
  const {defaults} = await import('@lib/files/downloadPreferences');
  const {downloads} = await import('@lib/files/activeDownloads');
  const manager = new AppDownloadManager();
  const downloadMedia = vi.fn(async() => undefined);
  manager.construct({apiFileManager: {downloadMedia}, appPollsManager: {getRandomIdByUploadingFileName: async(): Promise<string> => undefined}} as any);
  const batch = ['7', '8'].map(id => ({media: {
    _: 'document', id, dc_id: 2, size: 1024, file_name: id + '.zip', mime_type: 'application/zip', attributes: [] as never[]
  } as any}));
  settings.saveSettings({downloadDir: path, useDefaultDownloadDir: false});
  desktop.folder.mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce(path);
  const save = () => manager.downloadBatch(batch, fast ? defaults : undefined);
  const results = await Promise.allSettled(save());
  expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
  expect(downloadMedia).not.toHaveBeenCalled();
  expect(downloads(user)).toHaveLength(0);
  expect(desktop.folder).toHaveBeenCalledTimes(1);
  expect(desktop.folder).toHaveBeenCalledWith(expect.any(String), path, 'once');
  settings.saveSettings({useDefaultDownloadDir: true});
  await Promise.all(save());
  expect(desktop.folder).toHaveBeenCalledTimes(2);
  expect(desktop.folder).toHaveBeenLastCalledWith(expect.any(String), path, 'default');
  expect(downloadMedia).toHaveBeenCalledTimes(2);
  expect(downloads(user).map(task => task.data.directory)).toEqual([path, path]);
  downloads(user).forEach(task => task.remove());
});
