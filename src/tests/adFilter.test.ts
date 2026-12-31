import {ChatType} from '@components/chat/chatType';
import {getAdMark, indexMarks} from '@lib/adFilter/engine';
import type {Message} from '@layer';

function message(mid: number, props: Partial<Message.message> = {}) {
  return {_: 'message', mid, peerId: -100, message: '限时优惠 🌟', pFlags: {}, ...props} as Message.message;
}

function mark(original: Message.message, group?: Message.message[]) {
  return getAdMark(ChatType.Chat, original, group, 10, indexMarks([]), true).mark;
}

test('exact copies match across chats only for the marking account', () => {
  const original = mark(message(1));
  const index = indexMarks([original]);
  const match = (msg: Message.message, account = 10) => getAdMark(ChatType.Chat, msg, undefined, account, index)?.marked;
  expect(match(message(2, {peerId: -200}))).toBe(true);
  expect(match(message(2, {message: '限时优惠 🌟 '}))).toBe(false);
  expect(match(message(2, {message: '限时优惠 ⭐'}))).toBe(false);
  expect(match(message(1), 11)).toBeFalsy();
  expect(match(message(2), 11)).toBeFalsy();
  expect(JSON.stringify(original)).not.toContain('限时优惠');
});

test('hidden links, buttons and attachment identities distinguish similar captions', () => {
  const photo = (id: string) => ({_: 'messageMediaPhoto', photo: {_: 'photo', id}, pFlags: {}} as Message.message['media']);
  const linked = (url: string) => [{_: 'messageEntityTextUrl', offset: 0, length: 1, url}] as Message.message['entities'];
  const buttons = (text: string) => ({_: 'replyInlineMarkup', pFlags: {}, rows: [{_: 'keyboardInlineButtonRow',
    buttons: [{_: 'keyboardInlineButton', text, type: {_: 'inlineButtonTypeUrl', url: 'https://example.org'}}]}]} as Message.message['reply_markup']);
  const props = {media: photo('1'), entities: linked('https://example.org'), reply_markup: buttons('Open')};
  const index = indexMarks([mark(message(1, props))]);
  const match = (changes: Partial<Message.message>) => getAdMark(ChatType.Chat, message(2, {...props, ...changes}), undefined, 10, index).marked;
  expect(match({})).toBe(true);
  expect(match({media: photo('2')})).toBe(false);
  expect(match({entities: linked('https://example.net')})).toBe(false);
  expect(match({reply_markup: buttons('View')})).toBe(false);
});

test('an album matches as a unit, regardless of the selected item', () => {
  const album = [message(1, {grouped_id: 'a'}), message(2, {grouped_id: 'a', message: '2'})];
  const index = indexMarks([mark(album[1], album)]);
  expect([...index.locations.values()][0].albumMids).toEqual([1, 2]);
  const copies = [message(5, {grouped_id: 'b'}), message(6, {grouped_id: 'b', message: '2'})];
  const result = getAdMark(ChatType.Chat, copies[0], copies.reverse(), 10, index);
  expect(result.marked).toBe(true);
  expect(result.copy.albumMids).toEqual([5, 6]);
  expect(getAdMark(ChatType.Chat, message(5), undefined, 10, index).marked).toBe(false);
  copies[0].message = '3';
  expect(getAdMark(ChatType.Chat, copies[1], copies, 10, index).marked).toBe(false);
});

test('official and non-history messages cannot be marked or hidden, even at a marked location', () => {
  const index = indexMarks([mark(message(1))]);
  const protectedMessages = [
    message(1, {sponsoredMessage: {} as any}),
    ...['sponsored', 'local', 'ephemeral', 'ephemeral_anchored', 'from_scheduled', 'is_scheduled', 'welcome_template']
    .map((flag) => message(1, {pFlags: {[flag]: true}})),
    message(-1),
    {...message(1), _: 'messageService'} as any
  ];
  for(const item of protectedMessages) {
    expect(getAdMark(ChatType.Chat, item, undefined, 10, index, true)).toBeUndefined();
  }
  expect(getAdMark(ChatType.Scheduled, message(1), undefined, 10, index, true)).toBeUndefined();
  expect(getAdMark(ChatType.Chat, message(1, {grouped_id: 'a'}), [message(1), protectedMessages[0]], 10, index, true)).toBeUndefined();
});

test('legacy and unsupported messages never create a blanket match for an empty caption', () => {
  const empty = message(1, {message: '', media: {_: 'messageMediaUnsupported'}});
  const index = indexMarks([mark(empty), {peerId: -100, mid: 2}]);
  expect(getAdMark(ChatType.Chat, message(2), undefined, 10, index).marked).toBe(true);
  expect(getAdMark(ChatType.Chat, {...empty, mid: 3}, undefined, 10, index)?.marked).toBeFalsy();
});
