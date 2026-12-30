import {createAllChatsStorage} from '@/tests/helpers/dialogsStorage';

describe('channel order in All chats', () => {
  const setup = () => {
    const chats = createAllChatsStorage();
    const {storage, save} = chats;
    const joined = Date.UTC(2026, 11, 12, 4, 30) / 1000;
    const managers = storage as any;
    managers.appPeersManager.isChannel = (peerId: PeerId) => +peerId === -100;
    managers.appChatsManager.getChat = () => ({_: 'channel', pFlags: {}, date: joined});
    const saveChannel = (mid: number, date: number) => save(-100, mid, date, {
      fields: {peer: {_: 'peerChannel', channel_id: 100}}
    });
    return {...chats, saveChannel, joined};
  };

  test('a recently joined channel keeps the position of its last post until a new post arrives', () => {
    const {order, save, saveChannel, joined} = setup();
    save(1, 1, Date.UTC(2026, 10, 14) / 1000);
    save(2, 2, Date.UTC(2026, 10, 29) / 1000);
    save(3, 3, joined - 60);
    saveChannel(4, Date.UTC(2026, 10, 4) / 1000);
    expect(order()).toEqual([3, 2, 1, -100]);

    saveChannel(5, joined + 60);
    expect(order()).toEqual([-100, 3, 2, 1]);
  });

  test('a channel without a dated post still has a stable fallback date', () => {
    const {storage, saveChannel, joined} = setup();
    saveChannel(0, 0);
    expect(storage.getDialogActivityDate(storage.getDialogOnly(-100 as PeerId))).toBe(joined);
  });

  test('the local join notice stays in history but does not move the channel above newer chats', () => {
    const {storage, saveChannel, save, order, joined} = setup();
    save(1, 1, joined - 60);
    saveChannel(2, joined - 3600);
    const messages = (storage as any).appMessagesManager;
    const post = {_: 'message', mid: 2, date: joined - 3600, pFlags: {}};
    const notice = {
      _: 'messageService', mid: 3, date: joined,
      action: {_: 'messageActionChannelJoined'}, pFlags: {is_outgoing: true}
    };
    const history = messages.getHistoryStorage();
    history.history.slice.push(3, 2);
    messages.getHistoryStorage = () => history;
    messages.getMessageFromStorage = (_: unknown, mid: number) => mid === 3 ? notice : post;
    messages.getMessageByPeer = () => notice;
    const dialog = storage.getDialogOnly(-100 as PeerId);
    dialog.top_message = notice.mid;
    storage.processDialogForFilters(dialog);
    expect(order()).toEqual([1, -100]);
    expect(history.history.slice.slice()).toEqual([3, 2]);
  });
});
