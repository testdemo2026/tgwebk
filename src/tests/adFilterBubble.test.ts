import {applyBubbleAdFilterState} from '@components/chat/adFilterBubble';
import {ChatType} from '@components/chat/chatType';
import {getAdMark} from '@lib/adFilter/engine';
import {adFilterIndex, setAdFilterEnabled, setAdMark} from '@lib/adFilter/store';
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
