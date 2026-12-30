import '@helpers/peerIdPolyfill';
import {
  AD_FILTER_PLACEHOLDER_CLASS,
  AD_FILTER_PURIFIED_BAR_CLASS,
  applyBubbleAdFilterState
} from '@components/chat/adFilterBubble';
import {ChatType} from '@components/chat/chatType';
import {createDefaultAdFilterSettings, type AdFilterSettings} from '@lib/adFilter/types';

function makeChannelChat(peerId = -1001 as PeerId) {
  return {
    type: ChatType.Chat,
    peerId,
    isBroadcast: true,
    isAnyGroup: false
  } as any;
}

function makeBubbleDOM(withNestedSponsored = false) {
  const bubble = document.createElement('div');
  bubble.className = 'bubble channel-post';
  const contentWrapper = document.createElement('div');
  contentWrapper.className = 'bubble-content-wrapper';
  contentWrapper.textContent = 'Original message content';
  bubble.append(contentWrapper);

  let sponsoredChild: HTMLElement | undefined;
  if(withNestedSponsored) {
    sponsoredChild = document.createElement('div');
    sponsoredChild.className = 'bubble is-sponsored';
    sponsoredChild.textContent = 'Official Telegram Sponsored Message';
    bubble.append(sponsoredChild);
  }

  return {bubble, contentWrapper, sponsoredChild};
}

describe('AdFilter bubble DOM integration', () => {
  test('collapses matched channel ad with compact bar and restores when toggled off', () => {
    const {bubble, contentWrapper} = makeBubbleDOM();
    const chat = makeChannelChat();
    const message: any = {
      _: 'message',
      id: 501,
      mid: 501,
      peerId: -1001 as PeerId,
      date: 1700000000,
      message: '#推广 限时促销',
      pFlags: {}
    };
    const settings: AdFilterSettings = {
      ...createDefaultAdFilterSettings(),
      enabled: true,
      displayMode: 'collapse',
      rules: [{id: 'r1', type: 'keyword', value: '#推广', enabled: true, createdAt: 1}]
    };

    let expanded = false;
    const toggle = () => {
      expanded = !expanded;
    };

    const match = applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings,
      isExpanded: expanded,
      onToggleExpand: toggle
    });

    expect(match?.matchedBy).toBe('keyword');
    expect(bubble.classList.contains('is-ad-filtered')).toBe(true);
    expect(bubble.classList.contains('is-ad-filtered-collapsed')).toBe(true);
    const placeholder = bubble.querySelector(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`);
    expect(placeholder).toBeTruthy();
    expect(placeholder?.nextElementSibling).toBe(contentWrapper);

    const revealBtn = placeholder?.querySelector<HTMLButtonElement>('.bubble-ad-placeholder-btn-primary');
    expect(revealBtn).toBeTruthy();
    revealBtn?.click();
    expect(expanded).toBe(true);

    applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings,
      isExpanded: expanded,
      onToggleExpand: toggle
    });
    expect(bubble.classList.contains('is-ad-filtered-expanded')).toBe(true);
    expect(bubble.classList.contains('is-ad-filtered-collapsed')).toBe(false);

    applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings: {...settings, enabled: false},
      isExpanded: expanded,
      onToggleExpand: toggle
    });
    expect(bubble.classList.contains('is-ad-filtered')).toBe(false);
    expect(bubble.querySelector(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`)).toBeNull();
  });

  test('hide mode keeps nested official Telegram Sponsored Message bubble intact', () => {
    const {bubble, sponsoredChild} = makeBubbleDOM(true);
    const chat = makeChannelChat();
    const message: any = {
      _: 'message',
      id: 502,
      mid: 502,
      peerId: -1001 as PeerId,
      date: 1700000000,
      message: 'https://spam-promo.example.com',
      pFlags: {}
    };
    const settings: AdFilterSettings = {
      ...createDefaultAdFilterSettings(),
      enabled: true,
      displayMode: 'hide',
      rules: [{id: 'd1', type: 'domain', value: 'spam-promo.example.com', enabled: true, createdAt: 1}]
    };

    const match = applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings,
      isExpanded: false,
      onToggleExpand: () => {}
    });

    expect(match?.matchedBy).toBe('domain');
    expect(bubble.classList.contains('is-ad-filtered-hidden')).toBe(true);
    expect(bubble.contains(sponsoredChild!)).toBe(true);
    expect(sponsoredChild!.classList.contains('is-ad-filtered')).toBe(false);
    expect(sponsoredChild!.classList.contains('is-ad-filtered-hidden')).toBe(false);
  });

  test('never modifies an official Telegram Sponsored Message bubble directly', () => {
    const {bubble} = makeBubbleDOM();
    const chat = makeChannelChat();
    const sponsoredMsg: any = {
      _: 'message',
      id: -1,
      mid: -1,
      peerId: -1001 as PeerId,
      date: 1700000000,
      message: '#推广 Official Telegram Ad',
      pFlags: {sponsored: true},
      sponsoredMessage: {_: 'sponsoredMessage'}
    };
    const settings: AdFilterSettings = {
      ...createDefaultAdFilterSettings(),
      enabled: true,
      displayMode: 'hide',
      rules: [{id: 'r1', type: 'keyword', value: '#推广', enabled: true, createdAt: 1}]
    };

    const match = applyBubbleAdFilterState({
      bubble,
      chat,
      message: sponsoredMsg,
      settings,
      isExpanded: false,
      onToggleExpand: () => {}
    });

    expect(match).toBeNull();
    expect(bubble.classList.contains('is-ad-filtered')).toBe(false);
    expect(bubble.querySelector(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`)).toBeNull();
  });

  test('automatically renders inline purification bar with reveal toggle and removes it cleanly when filter turns off', () => {
    const {bubble, contentWrapper, sponsoredChild} = makeBubbleDOM(true);
    const chat = {
      type: ChatType.Chat,
      peerId: 777001 as PeerId,
      isBroadcast: false,
      isAnyGroup: false,
      isBot: true
    } as any;
    const message: any = {
      _: 'message',
      id: 601,
      mid: 601,
      peerId: 777001 as PeerId,
      date: 1700000000,
      message: '搜索结果\n官方推荐 G7.COM 娱乐平台\n1. 正常内容',
      pFlags: {}
    };
    const settings: AdFilterSettings = {
      ...createDefaultAdFilterSettings(),
      enabled: true,
      rules: [{id: 'g7', type: 'domain', value: 'g7.com', enabled: true, createdAt: 1}]
    };

    let expanded = false;
    const toggle = () => {
      expanded = !expanded;
    };

    const match = applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings,
      isExpanded: expanded,
      onToggleExpand: toggle
    });

    expect(match).toBeNull();
    expect(bubble.classList.contains('is-ad-purified')).toBe(true);
    expect(bubble.classList.contains('is-ad-filtered')).toBe(false);
    const bar = bubble.querySelector(`:scope > .${AD_FILTER_PURIFIED_BAR_CLASS}`);
    expect(bar).toBeTruthy();
    expect(contentWrapper.nextElementSibling).toBe(bar);
    expect(bar?.nextElementSibling).toBe(sponsoredChild);

    bar?.querySelector<HTMLButtonElement>('.bubble-ad-placeholder-btn-primary')?.click();
    expect(expanded).toBe(true);

    applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings,
      isExpanded: expanded,
      onToggleExpand: toggle
    });
    expect(bubble.classList.contains('is-ad-purified-expanded')).toBe(true);

    applyBubbleAdFilterState({
      bubble,
      chat,
      message,
      settings: {...settings, enabled: false},
      isExpanded: expanded,
      onToggleExpand: toggle
    });
    expect(bubble.classList.contains('is-ad-purified')).toBe(false);
    expect(bubble.querySelector(`:scope > .${AD_FILTER_PURIFIED_BAR_CLASS}`)).toBeNull();
  });
});
