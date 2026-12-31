import {applyBubbleAdFilterState} from '@components/chat/adFilterBubble';
import {ChatType} from '@components/chat/chatType';
import {getAdMark} from '@lib/adFilter/engine';
import {adFilterIndex, getAccountAdMarks, setAdFilterEnabled, setAdMark} from '@lib/adFilter/store';
import {appSettings, setAppSettingsSilent} from '@stores/appSettings';
import rootScope from '@lib/rootScope';
import type {Message} from '@layer';

vi.mock('@lib/rootScope', () => ({default: {
  myId: 7,
  managers: {appStateManager: {setByKey: vi.fn(async() => {})}}
}}));

test('local toggle restores messages and unmarking a copy removes the original mark', async() => {
  const original = {_: 'message', peerId: -10, mid: 1, pFlags: {}, message: '普通广告'} as Message.message;
  const copy = {...original, mid: 2};
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = '<div class="bubble-content-wrapper">普通广告</div><div class="bubble is-sponsored">Official</div>';
  const hidden = (msg: Message.message) => {
    applyBubbleAdFilterState(bubble, ChatType.Chat, msg);
    return bubble.classList.contains('is-ad-filtered-hidden');
  };
  const action = (msg: Message.message) => getAdMark(ChatType.Chat, msg, undefined, 7, adFilterIndex(), true);
  setAppSettingsSilent('adFilter', {enabled: false, rules: [{value: '普通广告'}], markedMessages: []});
  await setAdMark(action(original).mark, true);
  expect(hidden(original)).toBe(false);
  await setAdFilterEnabled(true);
  expect(hidden(original)).toBe(true);
  expect(hidden(copy)).toBe(true);
  expect(bubble.childElementCount).toBe(2);
  expect(bubble.lastElementChild.className).toBe('bubble is-sponsored');
  expect(hidden({...copy, pFlags: {sponsored: true}})).toBe(false);
  expect(hidden({...copy, message: '普通广告!'})).toBe(false);
  expect(Object.keys(appSettings.adFilter).sort()).toEqual(['enabled', 'markedMessages']);
  await setAdFilterEnabled(false);
  expect(hidden(copy)).toBe(false);
  await setAdMark(action(copy).mark, false);
  await setAdFilterEnabled(true);
  expect(hidden(original)).toBe(false);
  expect(hidden(copy)).toBe(false);
  expect(rootScope.managers.appStateManager.setByKey).toHaveBeenCalledTimes(5);
});

test('the restore list handles previous versions, account isolation and repeated undo', async() => {
  const legacy = {peerId: -80, mid: 3};
  const previous = {peerId: -81, mid: 2, accountId: 7, fingerprint: 'existing'};
  const other = {...previous, accountId: 8};
  setAppSettingsSilent('adFilter', {enabled: true, markedMessages: [legacy, previous, other]});
  const list = getAccountAdMarks(7);
  expect(list).toEqual([previous, legacy]);
  await setAdMark(list[0], false);
  await setAdMark(list[0], false);
  expect(getAccountAdMarks(7)).toEqual([legacy]);
  expect(appSettings.adFilter.enabled).toBe(true);
  await setAdMark(list[1], false);
  expect(getAccountAdMarks(7)).toEqual([]);
  expect(getAccountAdMarks(8)).toEqual([other]);
});

test('immediate undo restores exact copies without switching filtering off', async() => {
  const msg = {_: 'message', peerId: -10, mid: 11, pFlags: {}, message: '限时优惠'} as Message.message;
  const action = (mid: number) => getAdMark(ChatType.Chat, {...msg, mid}, undefined, 7, adFilterIndex(), true);
  const mark = action(11).mark;
  await setAdMark(mark, true);
  await setAdMark(mark, true);
  expect(getAccountAdMarks(7)).toHaveLength(1);
  expect(action(12).marked).toBe(true);
  await setAdMark(mark, false);
  expect(action(11).marked).toBe(false);
  expect(action(12).marked).toBe(false);
  expect(appSettings.adFilter.enabled).toBe(true);
});

test('observed copies are batched, isolated by source and removed on edit or restore', async() => {
  const msg = {_: 'message', peerId: -10, mid: 1, pFlags: {}, message: 'test copy'} as Message.message;
  const mark = getAdMark(ChatType.Chat, msg, undefined, 7, adFilterIndex(), true).mark;
  setAppSettingsSilent('adFilter', {enabled: true, markedMessages: [mark]});
  const index = adFilterIndex();
  const bubble = document.createElement('div');
  const render = (peerId: PeerId, message = msg.message) =>
    applyBubbleAdFilterState(bubble, ChatType.Chat, {...msg, peerId, message});
  const save = vi.mocked(rootScope.managers.appStateManager.setByKey);
  save.mockClear();
  render(-20);
  render(-20);
  render(-30);
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  expect(adFilterIndex()).toBe(index);
  expect(getAccountAdMarks(7)[0].copies.map(({peerId}) => peerId)).toEqual([-20, -30]);
  expect(JSON.stringify(appSettings.adFilter)).not.toContain(msg.message);
  expect(getAccountAdMarks(8)).toEqual([]);
  render(-20);
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  render(-20, 'edited');
  expect(bubble.classList.contains('is-ad-filtered-hidden')).toBe(false);
  await Promise.resolve();
  expect(getAccountAdMarks(7)[0].copies.map(({peerId}) => peerId)).toEqual([-30]);
  render(-40);
  await setAdMark(mark, false);
  expect(getAccountAdMarks(7)).toEqual([]);
});
