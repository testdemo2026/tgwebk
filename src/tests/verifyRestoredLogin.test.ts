// @vitest-environment jsdom
import {beforeEach, expect, test, vi} from 'vitest';
import type {TabManagers} from '@lib/managers';
import {ConnectionStatus} from '@lib/mtproto/connectionStatus';
import verifyRestoredLogin from '@helpers/verifyRestoredLogin';

vi.mock('@helpers/schedulers/pause', () => ({default: async() => {}}));
vi.mock('@config/app', () => ({default: {baseDcId: 2}}));

const sync = vi.fn();
const connection = vi.fn();
const managers = {
  apiUpdatesManager: {whenInitialSynced: sync},
  apiManager: {getBaseDcId: () => 2},
  rootScope: {getConnectionStatus: connection}
} as unknown as TabManagers;
const online = {'NET-2': {status: ConnectionStatus.Connected}};

beforeEach(() => {
  sync.mockReset();
  connection.mockReset().mockReturnValue(online);
  document.body.className = '';
  document.body.innerHTML = '<div id="page-chats"><div id="chatlist-container"><div class="chatlist-chat"></div></div></div>';
  const rect = new DOMRect(0, 0, 100, 40);
  vi.spyOn(document.querySelector('.chatlist-chat'), 'getClientRects').mockReturnValue(Object.assign([rect], {item: () => rect}));
});

test('requires three consecutive samples after sync, restarting after disconnect', async() => {
  connection.mockReturnValueOnce(online).mockReturnValueOnce({});
  expect(await verifyRestoredLogin(managers, () => true)).toBe(true);
  expect(sync).toHaveBeenCalledOnce();
  expect(connection).toHaveBeenCalledTimes(5);
});

test('cached chats, sign-in, a locked session and missing chat rows cannot acknowledge migration', async() => {
  connection.mockReturnValue({'NET-2': {status: ConnectionStatus.Connecting}});
  expect(await verifyRestoredLogin(managers, () => true)).toBe(false);
  connection.mockReturnValue(online);
  expect(await verifyRestoredLogin(managers, () => false)).toBe(false);
  document.body.className = 'has-auth-pages';
  expect(await verifyRestoredLogin(managers, () => true)).toBe(false);
  document.body.replaceChildren();
  document.body.className = '';
  expect(await verifyRestoredLogin(managers, () => true)).toBe(false);
});

test('failed initial sync never reaches the chat readiness check', async() => {
  sync.mockRejectedValueOnce(Error('sync failed'));
  await expect(verifyRestoredLogin(managers, () => true)).rejects.toThrow('sync failed');
  expect(connection).not.toHaveBeenCalled();
});
