import {it, expect, vi} from 'vitest';
import {AppMessagesManager} from '@appManagers/appMessagesManager';

it('reads the exact Telegram part and rechecks export permissions and media identity on resume', async() => {
  const bytes = new Uint8Array([8, 4]);
  const requestFilePart = vi.fn(async() => ({bytes}));
  const doc = {_: 'document', dc_id: 4, id: '678', size: 524290, file_name: 'clip.mp4', file_reference: new Uint8Array([5])};
  const message = {_: 'message', peerId: -12, mid: 33, pFlags: {}, media: {_: 'messageMediaDocument', document: doc}};
  const peers = {noForwards: () => false, isPeerRestricted: () => false};
  const manager: AppMessagesManager = Object.assign(Object.create(AppMessagesManager.prototype), {
    reloadMessage: () => message,
    appPeersManager: peers,
    apiFileManager: {requestFilePart}
  });
  const read = () => manager.readTelegramTransfer(-12, 33, 'document:678', 524290, 524288);
  expect(await read()).toEqual(bytes);
  expect(requestFilePart).toHaveBeenCalledWith({
    dcId: 4, offset: 524288, limit: 524288,
    location: expect.objectContaining({_: 'inputDocumentFileLocation', id: '678', file_reference: doc.file_reference})
  });
  peers.noForwards = () => true;
  await expect(read()).rejects.toThrow('CHAT_FORWARDS_RESTRICTED');
  peers.noForwards = () => false;
  doc.id = '679';
  await expect(read()).rejects.toThrow('Changed');
  expect(requestFilePart).toHaveBeenCalledTimes(1);
});
