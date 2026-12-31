import {render} from 'solid-js/web';
import AdFilter from '@components/sidebarLeft/tabs/adFilter';
import AdFilterMessages from '@components/sidebarLeft/tabs/adFilterMessages';
import {groupAds, loadAdMessages} from '@lib/adFilter/review';
import {setAppSettingsSilent} from '@stores/appSettings';
import {reconcilePeers} from '@stores/peers';
import {adFilterEnabled} from '@lib/adFilter/store';
import type {AppManagers} from '@lib/managers';
import type {Message} from '@layer';

const {getCached, getAlbum, reloadMessages, open, openMedia, tab} = vi.hoisted(() => {
  const open = vi.fn();
  const reloadMessages = vi.fn();
  return {
    getCached: vi.fn(), getAlbum: vi.fn(), reloadMessages, open, openMedia: vi.fn(),
    tab: {
      slider: {createTab: () => ({open})},
      container: document.createElement('div'),
      closeBtn: document.createElement('button'),
      title: document.createElement('div'),
      payload: {peerId: -10},
      managers: {appMessagesManager: {reloadMessages}}
    }
  };
});

vi.mock('@lib/rootScope', () => ({default: {myId: 7, managers: {appStateManager: {setByKey: vi.fn()}}}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  getHistoryMessagesStorage: (id: number) => id, getMessageFromStorage: getCached, getMessagesByGroupedId: getAlbum
}}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [tab]}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {
  tabs: {},
  AvatarNewTsx: () => <span />,
  PeerTitleTsx: ({peerId}: {peerId: number}) => <span>chat {peerId}</span>,
  AppMediaViewer: class {
    setSearchContext() {return {openMedia};}
  }
}}));
vi.mock('@helpers/dom/createContextMenu', () => ({default: vi.fn()}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@helpers/date', () => ({formatFullSentTime: (date: number) => String(date)}));
vi.mock('@lib/langPack', () => ({i18n: (key: string) => key}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/wrappers/messageForReply', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/richMessagePreview', () => ({default: vi.fn()}));
vi.mock('@lib/richTextProcessor/wrapRichText', () => ({default: (text: string) => text}));

let dispose: () => void;
const message = (mid: number, peerId = -10) => ({
  _: 'message', peerId, mid, message: 'long message '.repeat(10) + mid, date: 12345, pFlags: {}
} as Message.message);

beforeEach(() => {
  vi.clearAllMocks();
  getCached.mockImplementation((peerId: number, mid: number) => message(mid, peerId));
  reconcilePeers({
    [-10]: {_: 'channel', title: 'one', pFlags: {broadcast: true}},
    [-20]: {_: 'chat', title: 'two', pFlags: {}}
  } as any);
  setAppSettingsSilent('adFilter', {enabled: true, markedMessages: [
    {peerId: -10, mid: 2, accountId: 7, copies: [{peerId: -20, mid: 2}]},
    {peerId: -10, mid: 1},
    {peerId: -20, mid: 3, accountId: 8}
  ]});
  document.body.append(tab.closeBtn, tab.title, tab.container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

test('one row per source opens its own history without loading or restoring messages', () => {
  dispose = render(AdFilter, tab.container);
  const rows = tab.container.querySelectorAll<HTMLElement>('[role=button]');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain('Channel');
  expect(rows[1].textContent).toContain('Group');
  expect(rows[0].querySelector('.row-right').textContent).toBe('2');
  expect(rows[1].querySelector('.row-right').textContent).toBe('1');
  rows[1].click();
  expect(open).toHaveBeenCalledWith({peerId: -20});
  tab.container.querySelector('input').click();
  expect(adFilterEnabled()).toBe(false);
  expect(groupAds(7).size).toBe(2);
  expect(getCached).not.toHaveBeenCalled();
  expect(reloadMessages).not.toHaveBeenCalled();
});

test('full content, newest first, with explicit restore and focus recovery even offline', async() => {
  getCached.mockImplementationOnce(() => ({
    ...message(2), media: {_: 'messageMediaPhoto', photo: {_: 'photo', sizes: []}, pFlags: {}}
  })).mockReturnValue(undefined);
  reloadMessages.mockRejectedValue(new Error('offline'));
  dispose = render(AdFilterMessages, tab.container);
  await vi.waitFor(() => expect(tab.container.textContent).toContain('AdFilter.Unavailable'));
  const items = tab.container.querySelectorAll('article');
  expect(items).toHaveLength(2);
  expect(tab.title.textContent).toBe('chat -10');
  expect(items[0].textContent).toContain(message(2).message);
  expect(items[0].textContent).toContain('12345');
  items[0].querySelector('button').click();
  expect(openMedia).toHaveBeenCalledOnce();
  expect(groupAds(7).size).toBe(2);
  const buttons = tab.container.querySelectorAll<HTMLButtonElement>('[data-ad-restore]');
  buttons[0].focus();
  buttons[0].click();
  expect(document.activeElement).toBe(buttons[1]);
  expect(groupAds(7).has(-20)).toBe(false);
  expect(groupAds(8).has(-20)).toBe(true);
  buttons[1].click();
  expect(document.activeElement).toBe(tab.closeBtn);
  expect(tab.container.textContent).toContain('AdFilter.Empty');
});

test('albums load only missing members and reject unrelated history', async() => {
  const album = (mid: number) => ({...message(mid), grouped_id: 'a'});
  getAlbum.mockReturnValue([album(2), {...album(1), peerId: -20}]);
  getCached.mockReturnValue(undefined);
  reloadMessages.mockResolvedValue([album(1), {...album(3), grouped_id: 'b'}]);
  const result = await loadAdMessages({peerId: -10, mid: 2, groupedId: 'a', albumMids: [1, 2, 3]}, tab.managers as unknown as AppManagers);
  expect(reloadMessages).toHaveBeenCalledWith(-10, [1, 3]);
  expect(result.map(({mid}) => mid)).toEqual([1, 2]);
});

test('a spoiler requires an explicit reveal and opening a video leaves the mark intact', async() => {
  getCached.mockImplementation((peerId: number, mid: number) => ({
    ...message(mid, peerId),
    media: {_: 'messageMediaDocument', document: {_: 'document', type: 'video'}, pFlags: {spoiler: true}}
  }));
  dispose = render(AdFilterMessages, tab.container);
  await vi.waitFor(() => expect(tab.container.textContent).toContain('ShowMessage'));
  expect(tab.container.textContent).not.toContain('long message');
  const first = tab.container.querySelector('article');
  first.querySelector('button').click();
  expect(first.textContent).toContain(message(2).message);
  expect(first.textContent).toContain('AttachVideo');
  first.querySelector('button').click();
  expect(openMedia).toHaveBeenCalledOnce();
  expect(groupAds(7).get(-10).size).toBe(2);
});

test('opening a large history only loads the first page', async() => {
  const markedMessages = Array.from({length: 1000}, (_, i) => ({peerId: -10, mid: i + 1}));
  setAppSettingsSilent('adFilter', {enabled: false, markedMessages});
  dispose = render(AdFilterMessages, tab.container);
  await vi.waitFor(() => expect(tab.container.textContent).toContain(message(1000).message));
  expect(getCached).toHaveBeenCalledTimes(10);
  tab.container.querySelector<HTMLButtonElement>('.btn-primary').click();
  expect(getCached).toHaveBeenCalledTimes(20);
  expect(adFilterEnabled()).toBe(false);
});
