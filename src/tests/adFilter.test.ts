import {
  buildMessagePreview,
  evaluateMessageAdFilter,
  extractAdFilterCandidates,
  filterAdReplyMarkupRows,
  getInlinePurificationSummary,
  isEligibleForAdFilter,
  matchAdFilter,
  normalizeDomain,
  normalizeMention,
  parseUnifiedRuleInput,
  purifyMessageTextWithEntities,
  willRulesPurifyInline
} from '@lib/adFilter/engine';
import {
  createDefaultAdFilterSettings,
  normalizeAdFilterSettings,
  type AdFilterSettings
} from '@lib/adFilter/types';
import {
  addAdFilterRules,
  addAdFilterWhitelistPeer,
  clearExpandedAdMessages,
  clearMarkedAdMessages,
  getAdFilterSettings,
  isAdMessageExpanded,
  markMessageAsAd,
  removeAdFilterRule,
  removeAdFilterWhitelistPeer,
  resetAdFilterSettings,
  setAdFilterDisplayMode,
  setAdFilterEnabled,
  setAdMessageExpanded,
  toggleAdFilterRule,
  toggleAdMessageExpanded,
  unmarkMessageAsAd
} from '@lib/adFilter/store';
import {setAppSettingsSilent} from '@stores/appSettings';
import {SETTINGS_INIT} from '@config/state';

function makeSettings(overrides: Partial<AdFilterSettings> = {}): AdFilterSettings {
  return {
    ...createDefaultAdFilterSettings(),
    ...overrides
  };
}

function makeMessage(overrides: Record<string, any> = {}): any {
  return {
    _: 'message',
    id: 101,
    mid: 101,
    peerId: -1001 as PeerId,
    peer_id: {_: 'peerChannel', channel_id: 1001},
    date: 1700000000,
    message: '',
    pFlags: {},
    ...overrides
  };
}

describe('AdFilter compliance guard (Telegram API Terms §3.3)', () => {
  test('never filters official Telegram Sponsored Messages even when matching rules', () => {
    const settings = makeSettings({
      enabled: true,
      rules: [
        {id: 'r1', type: 'keyword', value: 'promo', enabled: true, createdAt: 1},
        {id: 'r2', type: 'domain', value: 'ads.example.com', enabled: true, createdAt: 1}
      ]
    });

    const sponsoredFlagged = makeMessage({
      mid: 55,
      message: 'Official promo https://ads.example.com',
      pFlags: {sponsored: true}
    });
    const sponsoredNegativeMid = makeMessage({
      mid: -1,
      id: -1,
      message: 'Official promo https://ads.example.com',
      sponsoredMessage: {_: 'sponsoredMessage', message: 'Official promo'}
    });
    const sponsoredAttachedObj = makeMessage({
      mid: 56,
      message: 'Official promo https://ads.example.com',
      sponsoredMessage: {_: 'sponsoredMessage'}
    });

    expect(isEligibleForAdFilter(sponsoredFlagged)).toBe(false);
    expect(isEligibleForAdFilter(sponsoredNegativeMid)).toBe(false);
    expect(isEligibleForAdFilter(sponsoredAttachedObj)).toBe(false);

    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: sponsoredFlagged})).toBeNull();
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: sponsoredNegativeMid})).toBeNull();
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: sponsoredAttachedObj})).toBeNull();
    expect(extractAdFilterCandidates(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: sponsoredFlagged})).toEqual([]);
  });

  test('never filters service, local, ephemeral, or scheduled messages', () => {
    expect(isEligibleForAdFilter({_: 'messageService', mid: 10, peerId: -1001 as PeerId, pFlags: {}})).toBe(false);
    expect(isEligibleForAdFilter(makeMessage({pFlags: {local: true}}))).toBe(false);
    expect(isEligibleForAdFilter(makeMessage({pFlags: {ephemeral: true}}))).toBe(false);
    expect(isEligibleForAdFilter(makeMessage({pFlags: {anchored_ephemeral: true}}))).toBe(false);
    expect(isEligibleForAdFilter(makeMessage({pFlags: {from_scheduled: true}}))).toBe(false);
  });
});

describe('AdFilter unified rule input parsing', () => {
  test('auto-detects mention, domain, invite keyword, and plain keywords cleanly', () => {
    expect(parseUnifiedRuleInput('')).toBeNull();
    expect(parseUnifiedRuleInput('   ')).toBeNull();

    expect(parseUnifiedRuleInput('@Promo_Bot')).toEqual({type: 'mention', value: 'promo_bot'});
    expect(parseUnifiedRuleInput('https://t.me/Promo_Bot?start=1')).toEqual({type: 'mention', value: 'promo_bot'});
    expect(parseUnifiedRuleInput('t.me/ad_channel')).toEqual({type: 'mention', value: 'ad_channel'});

    expect(parseUnifiedRuleInput('G7.COM')).toEqual({type: 'domain', value: 'g7.com'});
    expect(parseUnifiedRuleInput('https://WWW.Promo.Example.COM/a/b')).toEqual({type: 'domain', value: 'promo.example.com'});
    expect(parseUnifiedRuleInput('deal.shop.vip/go')).toEqual({type: 'domain', value: 'deal.shop.vip'});

    // Specific Telegram invite links stay as keyword instead of blocking all of t.me
    expect(parseUnifiedRuleInput('https://t.me/+AbCdEf12345')).toEqual({type: 'keyword', value: 't.me/+AbCdEf12345'});
    expect(parseUnifiedRuleInput('t.me/joinchat/XYZ123')).toEqual({type: 'keyword', value: 't.me/joinchat/XYZ123'});

    // Hashtags, Chinese keywords, emails, version numbers stay as keyword
    expect(parseUnifiedRuleInput('#推广')).toEqual({type: 'keyword', value: '#推广'});
    expect(parseUnifiedRuleInput('官方推荐')).toEqual({type: 'keyword', value: '官方推荐'});
    expect(parseUnifiedRuleInput('v1.2.3')).toEqual({type: 'keyword', value: 'v1.2.3'});
    expect(parseUnifiedRuleInput('sales@example.com')).toEqual({type: 'keyword', value: 'sales@example.com'});
    expect(parseUnifiedRuleInput('优惠码 SAVE50')).toEqual({type: 'keyword', value: '优惠码 SAVE50'});

    expect(normalizeDomain('not-a-domain')).toBe('');
    expect(normalizeMention('@ab')).toBe('');
  });
});

describe('AdFilter matching, automatic inline purification, and scope', () => {
  test('matches keywords, domains (subdomain-aware), mentions, webpage previews, and albums', () => {
    const settings = makeSettings({
      rules: [
        {id: 'k1', type: 'keyword', value: '限时特惠', enabled: true, createdAt: 1},
        {id: 'd1', type: 'domain', value: 'promo.example.com', enabled: true, createdAt: 2},
        {id: 'm1', type: 'mention', value: 'ad_sponsor_bot', enabled: true, createdAt: 3}
      ]
    });

    const inText = makeMessage({message: '今天有 限时特惠 活动'});
    const inWebPage = makeMessage({
      message: '好物推荐',
      media: {
        _: 'messageMediaWebPage',
        webpage: {_: 'webPage', title: '独家限时特惠专场', url: 'https://shop.example.com'}
      }
    });
    const exactDomain = makeMessage({message: 'Buy at https://www.promo.example.com/deal'});
    const subDomain = makeMessage({
      message: 'Click here',
      entities: [{_: 'messageEntityTextUrl', offset: 0, length: 10, url: 'https://track.promo.example.com/123'}]
    });
    const unrelatedDomain = makeMessage({message: 'Check https://notpromo.example.com/info'});
    const mentionMsg = makeMessage({message: '联系 https://t.me/ad_sponsor_bot 领福利'});

    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: inText})?.matchedBy).toBe('keyword');
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: inWebPage})?.matchedBy).toBe('keyword');
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: exactDomain})?.matchedBy).toBe('domain');
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: subDomain})?.matchedBy).toBe('domain');
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: unrelatedDomain})).toBeNull();
    expect(matchAdFilter(settings, {peerId: -1001 as PeerId, peerKind: 'channel', message: mentionMsg})?.matchedBy).toBe('mention');

    // Album with caption on secondary item
    const main = makeMessage({mid: 200, grouped_id: 'grp_1', message: ''});
    const second = makeMessage({mid: 201, grouped_id: 'grp_1', message: '限时特惠 精选'});
    expect(matchAdFilter(settings, {
      peerId: -1001 as PeerId,
      peerKind: 'channel',
      message: main,
      groupedMessages: [main, second]
    })?.matchedBy).toBe('keyword');
  });

  test('respects master toggle, chat whitelist, and skips private human chats for auto-rules', () => {
    const msg = makeMessage({mid: 300, peerId: -1001 as PeerId, message: '#推广 广告'});
    const base = makeSettings({
      rules: [{id: 'k1', type: 'keyword', value: '#推广', enabled: true, createdAt: 1}],
      markedMessages: [{peerId: -1001 as PeerId, mid: 300, markedAt: 1}]
    });

    // Master switch OFF restores everything
    expect(matchAdFilter({...base, enabled: false}, {peerId: -1001 as PeerId, peerKind: 'channel', message: msg})).toBeNull();

    // Whitelisted chat bypasses rules and manual marks
    expect(matchAdFilter({
      ...base,
      whitelist: [{peerId: -1001 as PeerId, addedAt: 1}]
    }, {peerId: -1001 as PeerId, peerKind: 'channel', message: msg})).toBeNull();

    // Auto-rules apply to channels/groups/bots, never human private chats
    const dmMsg = makeMessage({mid: 301, peerId: 42 as PeerId, message: '#推广 好友分享'});
    expect(matchAdFilter(base, {peerId: 42 as PeerId, peerKind: 'private', message: dmMsg})).toBeNull();
    expect(matchAdFilter(base, {peerId: 99 as PeerId, peerKind: 'bot', message: dmMsg})?.matchedBy).toBe('keyword');

    // Manual mark still works in private chat if explicitly marked
    const markedDm = makeSettings({markedMessages: [{peerId: 42 as PeerId, mid: 301, markedAt: 1}]});
    expect(matchAdFilter(markedDm, {peerId: 42 as PeerId, peerKind: 'private', message: dmMsg})?.matchedBy).toBe('marked');
  });

  test('automatically purifies embedded search-bot ad line & promo buttons while keeping normal results and exact entity offsets', () => {
    const header = '搜索「日语漫画下载」';
    const adLine = '神马搜索官方推荐【G7.COM】顶级娱乐平台 | PG电子超高爆奖 | 上亿资金担保';
    const res1 = '1. 成人漫画 漫画 · 1.1K';
    const res2 = '2. 深夜韩漫 · 20K';
    const fullText = `${header}\n\n${adLine}\n\n${res1}\n${res2}`;

    const adOffset = fullText.indexOf(adLine);
    const res1LinkOffset = fullText.indexOf('成人漫画 漫画');
    const res2LinkOffset = fullText.indexOf('深夜韩漫');

    const entities: any[] = [
      {_: 'messageEntityTextUrl', offset: adOffset, length: adLine.length, url: 'https://go.g7.com/promo'},
      {_: 'messageEntityTextUrl', offset: res1LinkOffset, length: '成人漫画 漫画'.length, url: 'https://t.me/manga_ch1'},
      {_: 'messageEntityTextUrl', offset: res2LinkOffset, length: '深夜韩漫'.length, url: 'https://t.me/manga_ch2'}
    ];

    const botMsg = makeMessage({
      mid: 888,
      peerId: 777001 as PeerId,
      message: fullText,
      entities,
      reply_markup: {
        _: 'replyInlineMarkup',
        rows: [
          {_: 'keyboardButtonRow', buttons: [{_: 'keyboardButtonUrl', text: 'G7.COM 官方直营', url: 'https://g7.com'}]},
          {_: 'keyboardButtonRow', buttons: [
            {_: 'keyboardButtonCallback', text: '上一页', data: new Uint8Array([1])},
            {_: 'keyboardButtonCallback', text: '下一页', data: new Uint8Array([2])}
          ]}
        ]
      }
    });
    const ctx = {peerId: 777001 as PeerId, peerKind: 'bot' as const, message: botMsg};

    // Candidate extractor finds g7.com and promo phrases (capped to <= 5 concise chips)
    const candidates = extractAdFilterCandidates(makeSettings(), ctx);
    expect(candidates.length).toBeLessThanOrEqual(5);
    expect(candidates.some((c) => c.type === 'domain' && c.value === 'g7.com' && c.recommended)).toBe(true);
    expect(willRulesPurifyInline(ctx, [], [{type: 'domain', value: 'g7.com'}])).toBe(true);

    const settings = makeSettings({
      rules: [{id: 'g7', type: 'domain', value: 'g7.com', enabled: true, createdAt: 1}]
    });

    // Single-pass evaluation classifies this as inline purification, NOT whole-bubble collapse
    const evaluation = evaluateMessageAdFilter(settings, ctx);
    expect(evaluation).toEqual({
      kind: 'inline',
      summary: {removedLines: 1, removedButtons: 1, matchedDetails: ['g7.com']}
    });
    expect(matchAdFilter(settings, ctx)).toBeNull();
    expect(getInlinePurificationSummary(settings, ctx)).toEqual({
      removedLines: 1,
      removedButtons: 1,
      matchedDetails: ['g7.com']
    });

    // Text purifier strips only the ad line and remaps UTF-16 entity offsets accurately
    const purified = purifyMessageTextWithEntities({_: 'textWithEntities', text: fullText, entities}, settings, ctx);
    expect(purified.mode).toBe('inline');
    expect(purified.removedLines).toBe(1);
    expect(purified.keptLines).toBe(3);
    expect(purified.text.text).not.toContain('G7.COM');
    expect(purified.text.text).toContain(header);
    expect(purified.text.text).toContain(res1);
    expect(purified.text.text).toContain(res2);

    expect(purified.text.entities).toHaveLength(2);
    const [e1, e2] = purified.text.entities;
    expect(purified.text.text.slice(e1.offset, e1.offset + e1.length)).toBe('成人漫画 漫画');
    expect(purified.text.text.slice(e2.offset, e2.offset + e2.length)).toBe('深夜韩漫');

    // Reply-markup purifier strips promo button row and keeps pagination
    const filteredRows = filterAdReplyMarkupRows(botMsg.reply_markup.rows, settings, ctx);
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0].buttons.map((b: any) => b.text)).toEqual(['上一页', '下一页']);

    // Official Sponsored Messages are NEVER purified
    const sponsoredBotMsg = makeMessage({mid: -1, id: -1, message: fullText, pFlags: {sponsored: true}});
    expect(purifyMessageTextWithEntities({_: 'textWithEntities', text: fullText, entities}, settings, {
      peerId: 777001 as PeerId,
      peerKind: 'bot',
      message: sponsoredBotMsg
    }).mode).toBe('none');
    expect(filterAdReplyMarkupRows(botMsg.reply_markup.rows, settings, {
      peerId: 777001 as PeerId,
      peerKind: 'bot',
      message: sponsoredBotMsg
    })).toHaveLength(2);
  });
});

describe('AdFilter candidate extraction, migration, and store operations', () => {
  beforeEach(() => {
    setAppSettingsSilent(structuredClone(SETTINGS_INIT));
  });

  test('extracts concise candidates without own channel handle or generic t.me', () => {
    const message = makeMessage({
      message: '#推广 联系 @ad_sales_bot，查看 https://deal.shop-promo.com/go 和 https://youtube.com/watch?v=1 以及 @my_channel',
      reply_markup: {
        _: 'replyInlineMarkup',
        rows: [{
          _: 'keyboardButtonRow',
          buttons: [{_: 'keyboardButtonUrl', text: '进群', url: 'https://t.me/+AbCdEf12345'}]
        }]
      }
    });

    const candidates = extractAdFilterCandidates(makeSettings(), {
      peerId: -1001 as PeerId,
      peerKind: 'channel',
      message,
      currentChatUsernames: ['my_channel']
    });

    expect(candidates.length).toBeLessThanOrEqual(5);
    expect(candidates.some((c) => c.type === 'domain' && c.value === 'deal.shop-promo.com' && c.recommended)).toBe(true);
    expect(candidates.some((c) => c.type === 'domain' && c.value === 'youtube.com' && !c.recommended)).toBe(true);
    expect(candidates.some((c) => c.type === 'domain' && c.value === 't.me')).toBe(false);
    expect(candidates.some((c) => c.type === 'keyword' && c.value === '#推广' && c.recommended)).toBe(true);
    expect(candidates.some((c) => c.type === 'keyword' && c.value === 't.me/+AbCdEf12345')).toBe(true);
    expect(candidates.some((c) => c.type === 'mention' && c.value === 'my_channel')).toBe(false);
    expect(buildMessagePreview(message)).toContain('#推广');
  });

  test('gracefully drops obsolete legacy rule types during normalization', () => {
    const migrated = normalizeAdFilterSettings({
      enabled: true,
      displayMode: 'hide',
      rules: [
        {id: '1', type: 'keyword', value: '#广告', enabled: true, createdAt: 1},
        {id: '2', type: 'regex' as any, value: 'promo\\d+', enabled: true, createdAt: 2},
        {id: '3', type: 'forwardPeer' as any, value: '-999', enabled: true, createdAt: 3},
        {id: '4', type: 'domain', value: 'g7.com', enabled: true, createdAt: 4}
      ] as any,
      whitelist: [{peerId: -500 as PeerId, title: 'News', addedAt: 1}],
      markedMessages: [{peerId: -1001 as PeerId, mid: 12, markedAt: 1}]
    });

    expect(migrated.displayMode).toBe('hide');
    expect(migrated.rules.map((r) => `${r.type}:${r.value}`)).toEqual(['keyword:#广告', 'domain:g7.com']);
    expect(migrated.whitelist).toHaveLength(1);
    expect(migrated.markedMessages).toHaveLength(1);
  });

  test('store mutations update settings, dedup/reactivate rules, and track expanded state', async() => {
    clearExpandedAdMessages();
    expect(getAdFilterSettings().enabled).toBe(true);
    await setAdFilterEnabled(false);
    expect(getAdFilterSettings().enabled).toBe(false);

    const markRes = markMessageAsAd({
      peerId: -1001 as PeerId,
      mid: 404,
      rules: [{type: 'keyword', value: '#广告'}, {type: 'domain', value: 'https://www.ad.example.com/x'}],
      enableFilterIfOff: true
    });
    expect(markRes.addedRules).toBe(2);
    expect(getAdFilterSettings().enabled).toBe(true);
    expect(getAdFilterSettings().markedMessages).toHaveLength(1);

    await setAdFilterDisplayMode('hide');
    expect(getAdFilterSettings().displayMode).toBe('hide');

    // Toggle rule off, then re-adding same rule reactivates it without duplicating
    const firstRule = getAdFilterSettings().rules[0];
    await toggleAdFilterRule(firstRule.id, false);
    expect(getAdFilterSettings().rules[0].enabled).toBe(false);
    expect(addAdFilterRules([{type: firstRule.type, value: firstRule.value}])).toEqual({added: 0, reactivated: 1});
    expect(getAdFilterSettings().rules[0].enabled).toBe(true);

    await removeAdFilterRule(firstRule.id);
    expect(getAdFilterSettings().rules).toHaveLength(1);

    await addAdFilterWhitelistPeer(-1001 as PeerId, 'My Channel');
    expect(getAdFilterSettings().whitelist).toHaveLength(1);
    await removeAdFilterWhitelistPeer(-1001 as PeerId);
    expect(getAdFilterSettings().whitelist).toHaveLength(0);

    await unmarkMessageAsAd(-1001 as PeerId, 404);
    expect(getAdFilterSettings().markedMessages).toHaveLength(0);

    // Expanded message tracking
    expect(isAdMessageExpanded(-1001 as PeerId, 55, 'grp_9')).toBe(false);
    expect(toggleAdMessageExpanded(-1001 as PeerId, 55, 'grp_9')).toBe(true);
    expect(isAdMessageExpanded(-1001 as PeerId, 56, 'grp_9')).toBe(true);
    setAdMessageExpanded(-2002 as PeerId, 88, true);
    clearExpandedAdMessages(-1001 as PeerId);
    expect(isAdMessageExpanded(-1001 as PeerId, 55, 'grp_9')).toBe(false);
    expect(isAdMessageExpanded(-2002 as PeerId, 88)).toBe(true);
    clearExpandedAdMessages();
    expect(isAdMessageExpanded(-2002 as PeerId, 88)).toBe(false);

    await clearMarkedAdMessages();
    await resetAdFilterSettings();
    expect(getAdFilterSettings()).toEqual(normalizeAdFilterSettings(undefined));
  });
});
