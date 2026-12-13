import '@helpers/peerIdPolyfill';
import {expect, it, vi} from 'vitest';
import {AppMessagesManager} from '@appManagers/appMessagesManager';

it('uses fresh media from the exact peer and checks the chat restrictions again after saving peers', async() => {
  const manager = new AppMessagesManager();
  const peerId = -44 as PeerId;
  const photo = {_: 'photo', id: '321'};
  const valid = {
    _: 'message', id: 5, mid: 4294967301, peerId, date: 123, pFlags: {},
    media: {_: 'messageMediaPhoto', photo}
  };
  const invokeApiSingle = vi.fn().mockResolvedValue({_: 'messages.channelMessages', messages: [
    valid, undefined, {...valid, peerId: 44}, {...valid, pFlags: {noforwards: true}}, {...valid, ttl_period: 1}
  ]});
  const noForwards = vi.fn().mockReturnValue(false);
  Object.assign(manager, {
    appPeersManager: {isChannel: () => true, noForwards, isPeerRestricted: () => false},
    appChatsManager: {getChannelInput: (channel_id: number) => ({channel_id})},
    apiManager: {invokeApiSingle},
    saveApiResult: vi.fn()
  });
  expect(await manager.getChatImportPage(peerId, [5])).toEqual([{
    id: 5, file: '321.jpg', media: photo, messageDate: 123,
    source: {peerId, mid: valid.mid}, messagePrefix: '-44_5_'
  }]);
  expect(invokeApiSingle).toHaveBeenCalledWith('channels.getMessages', {
    channel: {channel_id: 44}, id: [{_: 'inputMessageID', id: 5}]
  });
  noForwards.mockReturnValueOnce(false).mockReturnValue(true);
  await expect(manager.getChatImportPage(peerId, [5])).rejects.toThrow('CHAT_FORWARDS_RESTRICTED');
  await expect(manager.getChatImportPage(peerId, [5])).rejects.toThrow('CHAT_FORWARDS_RESTRICTED');
  expect(invokeApiSingle).toHaveBeenCalledTimes(2);
});
