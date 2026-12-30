import type {KeyboardInlineButtonRow, Message, MessageEntity, TextWithEntities} from '@layer';
import {
  AD_FILTER_MAX_PATTERN_LENGTH,
  type AdFilterMarkedMessage,
  type AdFilterPeerKind,
  type AdFilterRule,
  type AdFilterRuleType,
  type AdFilterSettings,
  normalizeAdFilterSettings
} from '@lib/adFilter/types';

export type AdFilterMessageContext = {
  peerId: PeerId,
  peerKind: AdFilterPeerKind,
  message: Message.message | Message.messageService | Record<string, any>,
  groupedMessages?: Array<Message.message | Message.messageService | Record<string, any>>,
  currentChatUsernames?: string[]
};

export type AdFilterMatchResult = {
  matchedBy: 'marked' | AdFilterRuleType,
  rule?: AdFilterRule,
  marked?: AdFilterMarkedMessage,
  detail: string
};

export type AdFilterInlinePurificationSummary = {
  removedLines: number,
  removedButtons: number,
  matchedDetails: string[]
};

export type AdFilterEvaluation =
  | {kind: 'none'}
  | {kind: 'whole', match: AdFilterMatchResult}
  | {kind: 'inline', summary: AdFilterInlinePurificationSummary};

export type AdFilterPurifyTextResult = {
  mode: 'none' | 'inline' | 'whole',
  text: TextWithEntities,
  removedLines: number,
  keptLines: number,
  matchedDetails: string[]
};

export type AdFilterCandidate = {
  key: string,
  type: AdFilterRuleType,
  value: string,
  label: string,
  recommended: boolean,
  alreadyExists: boolean
};

export type ParsedUnifiedRule = {
  type: AdFilterRuleType,
  value: string
};

const TELEGRAM_HOSTS = new Set([
  't.me',
  'telegram.me',
  'telegram.dog',
  'telegram.org',
  'telegra.ph',
  'graph.org'
]);

const TELEGRAM_RESERVED_PATHS = new Set([
  'c', 's', 'm', 'iv', 'bg', 'nft', 'boost', 'share', 'proxy', 'socks',
  'invoice', 'joinchat', 'giftcode', 'addlist', 'addtheme', 'addemoji',
  'addstickers', 'setlanguage', 'login', 'contact', 'confirmphone'
]);

// General content platforms are extractable as options but not auto-checked by default.
const COMMON_CONTENT_HOSTS = new Set([
  'youtube.com', 'youtu.be', 'bilibili.com', 'b23.tv', 'github.com',
  'x.com', 'twitter.com', 'instagram.com', 'facebook.com', 'reddit.com',
  'wikipedia.org', 'google.com', 'apple.com', 'play.google.com',
  'apps.apple.com', 'weibo.com', 'zhihu.com', 'douyin.com', 'tiktok.com'
]);

const PROMO_HASHTAG_RE = /^#(广告|推广|商单|赞助|商务|商务合作|推广合作|福利|返利|优惠|折扣|推广贴|ad|ads|promo|promoted|sponsor|sponsored|affiliate|partner)$/i;

const PROMO_PHRASES: readonly string[] = [
  '官方推荐', '顶级娱乐平台', '综合娱乐平台', '娱乐平台', '娱乐城',
  'PG电子', '超高爆奖', '资金担保', '大额无忧', '极速提款',
  '商务合作', '广告合作', '广告招商', '广告位招商', '推广合作',
  '专属优惠码', '优惠码', '折扣码', '限时特惠', '返佣', '招代理',
  '本条为推广', '本条为广告', 'sponsored post', 'promo code', 'discount code'
];

const URL_IN_TEXT_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`\u3000\uff0c\u3002\uff01\uff1f\uff1b\uff09\u3011]+/gi;
const BARE_DOMAIN_IN_TEXT_RE = /(?:^|[^A-Za-z0-9._@-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?)*\.(?:com|net|org|vip|cc|tv|me|io|app|top|xyz|bet|win|club|shop|site|online|fun|pro|co|cn|hk|tw|gg|ai|info|biz|la|pw|ws|to))(?=$|[^A-Za-z0-9_-])/gi;
const T_ME_IN_TEXT_RE = /\b(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/([A-Za-z0-9_+][A-Za-z0-9_+/-]*)/gi;
const MENTION_IN_TEXT_RE = /(?:^|[\s([{\u3000\uff08\u3010])@([A-Za-z][A-Za-z0-9_]{3,31})\b/g;
const HASHTAG_IN_TEXT_RE = /#([A-Za-z0-9_\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{1,32})/g;
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const STRICT_DOMAIN_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,15}$/;

type ExtractedFragment = {
  domains: Set<string>,
  mentions: Set<string>,
  inviteLinks: Set<string>
};

type LineSpan = {
  start: number,
  end: number,
  raw: string,
  trimmed: string,
  isBlank: boolean,
  isAd: boolean
};

/**
 * STRICT TELEGRAM COMPLIANCE GUARD (Telegram API Terms of Service §3.3):
 * Official Telegram Sponsored Messages MUST NEVER be filtered, hidden, or interfered with.
 * Strictly rejects sponsored messages, negative mids, service/local/ephemeral/scheduled messages.
 */
export function isEligibleForAdFilter(
  message?: Message.message | Message.messageService | Record<string, any> | null
): message is Message.message {
  if(!message || typeof message !== 'object') return false;
  if(message._ !== 'message') return false;

  const pFlags = (message as Message.message).pFlags as Record<string, any> | undefined;
  if(pFlags?.sponsored) return false;
  if((message as any).sponsoredMessage) return false;

  const mid = (message as Message.message).mid ?? (message as Message.message).id;
  if(typeof mid !== 'number' || !Number.isFinite(mid) || mid <= 0) return false;

  if(pFlags?.local || pFlags?.ephemeral || pFlags?.anchored_ephemeral || pFlags?.from_scheduled) {
    return false;
  }

  return true;
}

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim();
  if(!trimmed || /\s/.test(trimmed)) return '';
  let candidate = trimmed;
  if(!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = 'https://' + candidate.replace(/^\/+/, '');
  }
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    return STRICT_DOMAIN_HOST_RE.test(host) ? host : '';
  } catch{
    return '';
  }
}

export function normalizeMention(raw: string): string {
  const trimmed = raw.trim();
  if(!trimmed) return '';
  const withoutUrl = trimmed
  .replace(/^https?:\/\/(?:t\.me|telegram\.me|telegram\.dog)\//i, '')
  .replace(/^(?:t\.me|telegram\.me|telegram\.dog)\//i, '')
  .split(/[/?#\s]/)[0];
  const handle = withoutUrl.replace(/^@+/, '').toLowerCase();
  return USERNAME_RE.test(handle) ? handle : '';
}

export function normalizeRuleValue(type: AdFilterRuleType, raw: string): string {
  const trimmed = raw.trim().slice(0, AD_FILTER_MAX_PATTERN_LENGTH);
  if(!trimmed) return '';
  switch(type) {
    case 'domain':
      return normalizeDomain(trimmed);
    case 'mention':
      return normalizeMention(trimmed);
    case 'keyword':
      return trimmed;
  }
}

/**
 * Classifies a single unified user input into mention, domain, or keyword automatically:
 * - "@user" or "t.me/user" -> mention
 * - "https://t.me/+hash" or "t.me/joinchat/..." -> keyword (specific invite link)
 * - "https://g7.com/...", "www.g7.com", "g7.com" -> domain
 * - Anything else (e.g. "#推广", "官方推荐", "PG电子") -> keyword
 */
export function parseUnifiedRuleInput(raw: string): ParsedUnifiedRule | null {
  const trimmed = raw.trim().slice(0, AD_FILTER_MAX_PATTERN_LENGTH);
  if(!trimmed) return null;

  if(!/\s/.test(trimmed)) {
    if(trimmed.startsWith('@')) {
      const handle = normalizeMention(trimmed);
      if(handle) return {type: 'mention', value: handle};
    }

    const tmeMatch = /^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/([^\s?#]+)/i.exec(trimmed);
    if(tmeMatch) {
      const segments = tmeMatch[1].split('/').filter(Boolean);
      const first = segments[0];
      if(first) {
        if(first.startsWith('+') && first.length > 3) {
          return {type: 'keyword', value: `t.me/${first}`};
        }
        if(first.toLowerCase() === 'joinchat' && segments[1]) {
          return {type: 'keyword', value: `t.me/joinchat/${segments[1]}`};
        }
        if(!TELEGRAM_RESERVED_PATHS.has(first.toLowerCase())) {
          const handle = normalizeMention(first);
          if(handle) return {type: 'mention', value: handle};
        }
      }
      return {type: 'keyword', value: trimmed};
    }

    if(!trimmed.includes('@') && !trimmed.startsWith('#')) {
      const host = normalizeDomain(trimmed);
      if(host && !TELEGRAM_HOSTS.has(host)) {
        return {type: 'domain', value: host};
      }
    }
  }

  return {type: 'keyword', value: trimmed};
}

export function getRuleDedupKey(type: AdFilterRuleType, value: string): string {
  const normalized = normalizeRuleValue(type, value);
  return normalized ? `${type}:${normalized.toLowerCase()}` : '';
}

export function isPeerWhitelisted(settings: AdFilterSettings, peerId: PeerId): boolean {
  return settings.whitelist.some((entry) => entry.peerId === peerId);
}

export function isPeerKindAutoFiltered(peerKind: AdFilterPeerKind): boolean {
  return peerKind !== 'private';
}

function domainMatches(host: string, ruleDomain: string): boolean {
  return !!host && !!ruleDomain && (host === ruleDomain || host.endsWith('.' + ruleDomain));
}

function isCommonContentHost(host: string): boolean {
  if(COMMON_CONTENT_HOSTS.has(host)) return true;
  for(const common of COMMON_CONTENT_HOSTS) {
    if(host.endsWith('.' + common)) return true;
  }
  return false;
}

function parseUrlTarget(rawUrl: string, target: ExtractedFragment) {
  const cleaned = rawUrl.trim().replace(/[),.;!?]+$/, '');
  if(!cleaned) return;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned) ? cleaned : 'https://' + cleaned;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch{
    return;
  }

  if(parsed.protocol === 'tg:') {
    const domainParam = parsed.searchParams.get('domain');
    if(domainParam) {
      const handle = normalizeMention(domainParam);
      if(handle) target.mentions.add(handle);
    }
    const inviteParam = parsed.searchParams.get('invite');
    if(inviteParam) target.inviteLinks.add(`t.me/+${inviteParam}`);
    return;
  }

  if(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if(!STRICT_DOMAIN_HOST_RE.test(host)) return;

  if(host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const first = segments[0];
    if(!first) return;
    if(first.startsWith('+') && first.length > 3) {
      target.inviteLinks.add(`t.me/${first}`);
    } else if(first.toLowerCase() === 'joinchat' && segments[1]) {
      target.inviteLinks.add(`t.me/joinchat/${segments[1]}`);
    } else if(!TELEGRAM_RESERVED_PATHS.has(first.toLowerCase())) {
      const handle = normalizeMention(first);
      if(handle) target.mentions.add(handle);
    }
    return;
  }

  target.domains.add(host);
}

function collectTextFragmentSignals(
  text: string,
  entities: MessageEntity[] | undefined,
  rangeStart: number,
  rangeEnd: number
): ExtractedFragment {
  const target: ExtractedFragment = {
    domains: new Set(),
    mentions: new Set(),
    inviteLinks: new Set()
  };

  if(Array.isArray(entities)) {
    for(const entity of entities) {
      const eStart = entity.offset;
      const eEnd = entity.offset + entity.length;
      if(eEnd <= rangeStart || eStart >= rangeEnd) continue;
      if(entity._ === 'messageEntityTextUrl' && entity.url) {
        parseUrlTarget(entity.url, target);
      } else if(entity._ === 'messageEntityUrl') {
        const slice = text.slice(Math.max(eStart, rangeStart) - rangeStart, Math.min(eEnd, rangeEnd) - rangeStart);
        parseUrlTarget(slice, target);
      } else if(entity._ === 'messageEntityMention') {
        const slice = text.slice(Math.max(eStart, rangeStart) - rangeStart, Math.min(eEnd, rangeEnd) - rangeStart);
        const handle = normalizeMention(slice);
        if(handle) target.mentions.add(handle);
      }
    }
  }

  if(text) {
    let match: RegExpExecArray | null;
    URL_IN_TEXT_RE.lastIndex = 0;
    while((match = URL_IN_TEXT_RE.exec(text)) !== null) parseUrlTarget(match[0], target);

    BARE_DOMAIN_IN_TEXT_RE.lastIndex = 0;
    while((match = BARE_DOMAIN_IN_TEXT_RE.exec(text)) !== null) parseUrlTarget(match[1], target);

    T_ME_IN_TEXT_RE.lastIndex = 0;
    while((match = T_ME_IN_TEXT_RE.exec(text)) !== null) parseUrlTarget('https://t.me/' + match[1], target);

    MENTION_IN_TEXT_RE.lastIndex = 0;
    while((match = MENTION_IN_TEXT_RE.exec(text)) !== null) {
      const handle = normalizeMention(match[1]);
      if(handle) target.mentions.add(handle);
    }
  }

  return target;
}

function collectButtonSignals(button: Record<string, any>): {text: string, signals: ExtractedFragment} {
  const text = typeof button?.text === 'string' ? button.text : '';
  const signals = collectTextFragmentSignals(text, undefined, 0, text.length);
  if(typeof button?.url === 'string' && button.url.trim()) {
    parseUrlTarget(button.url, signals);
  }
  return {text, signals};
}

function splitLineSpans(text: string): LineSpan[] {
  const lines: LineSpan[] = [];
  let pos = 0;
  while(pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? text.length : nl;
    const raw = text.slice(pos, end);
    const trimmed = raw.trim();
    lines.push({start: pos, end, raw, trimmed, isBlank: !trimmed, isAd: false});
    if(nl === -1) break;
    pos = nl + 1;
  }
  return lines;
}

function matchRulesOnFragment(
  enabledRules: AdFilterRule[],
  text: string,
  signals: ExtractedFragment
): {rule: AdFilterRule, detail: string} | null {
  const lower = text.toLowerCase();
  const domainList = Array.from(signals.domains);
  const mentionList = Array.from(signals.mentions);

  for(const rule of enabledRules) {
    switch(rule.type) {
      case 'domain': {
        const normalized = normalizeDomain(rule.value);
        if(normalized && domainList.some((host) => domainMatches(host, normalized))) {
          return {rule, detail: normalized};
        }
        break;
      }
      case 'mention': {
        const normalized = normalizeMention(rule.value);
        if(normalized && mentionList.includes(normalized)) {
          return {rule, detail: '@' + normalized};
        }
        break;
      }
      case 'keyword': {
        const needle = rule.value.trim().toLowerCase();
        if(needle && (
          lower.includes(needle) ||
          Array.from(signals.inviteLinks).some((link) => link.toLowerCase().includes(needle))
        )) {
          return {rule, detail: rule.value};
        }
        break;
      }
    }
  }
  return null;
}

function purifyTextWithRules(input: TextWithEntities, enabledRules: AdFilterRule[]): AdFilterPurifyTextResult {
  const safeInput: TextWithEntities = {
    _: 'textWithEntities',
    text: input?.text || '',
    entities: input?.entities || []
  };

  if(!safeInput.text || !enabledRules.length) {
    return {mode: 'none', text: safeInput, removedLines: 0, keptLines: 0, matchedDetails: []};
  }

  const lines = splitLineSpans(safeInput.text);
  const matchedDetails: string[] = [];
  let removedLines = 0;
  let keptLines = 0;

  for(const line of lines) {
    if(line.isBlank) continue;
    const signals = collectTextFragmentSignals(line.raw, safeInput.entities, line.start, line.end);
    const hit = matchRulesOnFragment(enabledRules, line.raw, signals);
    if(hit) {
      line.isAd = true;
      matchedDetails.push(hit.detail);
      removedLines++;
    } else {
      keptLines++;
    }
  }

  if(removedLines === 0) {
    return {mode: 'none', text: safeInput, removedLines: 0, keptLines, matchedDetails: []};
  }

  if(keptLines === 0) {
    return {mode: 'whole', text: safeInput, removedLines, keptLines: 0, matchedDetails};
  }

  const keptSpans: LineSpan[] = [];
  for(let i = 0; i < lines.length; ++i) {
    const line = lines[i];
    if(line.isAd) continue;
    if(line.isBlank) {
      if(keptSpans.length === 0 || keptSpans[keptSpans.length - 1].isBlank) continue;
      let hasFollowingContent = false;
      for(let j = i + 1; j < lines.length; ++j) {
        if(!lines[j].isAd && !lines[j].isBlank) {
          hasFollowingContent = true;
          break;
        }
      }
      if(!hasFollowingContent) continue;
    }
    keptSpans.push(line);
  }

  let outText = '';
  const segments: Array<{origStart: number, origEnd: number, newStart: number}> = [];
  for(let i = 0; i < keptSpans.length; ++i) {
    if(i > 0) outText += '\n';
    const span = keptSpans[i];
    const newStart = outText.length;
    segments.push({origStart: span.start, origEnd: span.end, newStart});
    outText += span.raw;
  }

  const outEntities: MessageEntity[] = [];
  for(const entity of safeInput.entities) {
    const eStart = entity.offset;
    const eEnd = entity.offset + entity.length;
    if(eEnd <= eStart) continue;

    let mappedStart = -1;
    let mappedEnd = -1;
    for(const seg of segments) {
      const ovStart = Math.max(eStart, seg.origStart);
      const ovEnd = Math.min(eEnd, seg.origEnd);
      if(ovEnd > ovStart) {
        const s = seg.newStart + (ovStart - seg.origStart);
        const e = seg.newStart + (ovEnd - seg.origStart);
        if(mappedStart === -1) mappedStart = s;
        mappedEnd = e;
      }
    }

    if(mappedStart !== -1 && mappedEnd > mappedStart) {
      outEntities.push({...entity, offset: mappedStart, length: mappedEnd - mappedStart});
    }
  }

  return {
    mode: 'inline',
    text: {_: 'textWithEntities', text: outText, entities: outEntities},
    removedLines,
    keptLines,
    matchedDetails
  };
}

/**
 * Purifies embedded ad lines inside a normal message while preserving remaining
 * lines and accurately recalculating UTF-16 MessageEntity offsets.
 */
export function purifyMessageTextWithEntities(
  input: TextWithEntities,
  rawSettings: AdFilterSettings | undefined | null,
  ctx: Pick<AdFilterMessageContext, 'peerId' | 'peerKind' | 'message'>
): AdFilterPurifyTextResult {
  const safeInput: TextWithEntities = {
    _: 'textWithEntities',
    text: input?.text || '',
    entities: input?.entities || []
  };

  if(!safeInput.text || !isEligibleForAdFilter(ctx.message)) {
    return {mode: 'none', text: safeInput, removedLines: 0, keptLines: 0, matchedDetails: []};
  }

  const settings = rawSettings ?? normalizeAdFilterSettings(rawSettings);
  if(!settings.enabled || isPeerWhitelisted(settings, ctx.peerId) || !isPeerKindAutoFiltered(ctx.peerKind)) {
    return {mode: 'none', text: safeInput, removedLines: 0, keptLines: 0, matchedDetails: []};
  }

  const enabledRules = settings.rules.filter((rule) => rule.enabled);
  return purifyTextWithRules(safeInput, enabledRules);
}

export function filterAdReplyMarkupRows(
  rows: KeyboardInlineButtonRow[],
  rawSettings: AdFilterSettings | undefined | null,
  ctx?: Pick<AdFilterMessageContext, 'peerId' | 'peerKind' | 'message'> | null
): KeyboardInlineButtonRow[] {
  if(!rows?.length || !ctx || !isEligibleForAdFilter(ctx.message)) {
    return rows;
  }

  const settings = rawSettings ?? normalizeAdFilterSettings(rawSettings);
  if(!settings.enabled || isPeerWhitelisted(settings, ctx.peerId) || !isPeerKindAutoFiltered(ctx.peerKind)) {
    return rows;
  }

  const enabledRules = settings.rules.filter((rule) => rule.enabled);
  if(!enabledRules.length) return rows;

  let changed = false;
  const filteredRows: KeyboardInlineButtonRow[] = [];

  for(const row of rows) {
    const buttons = row.buttons.filter((button) => {
      const {text, signals} = collectButtonSignals(button as any);
      return !matchRulesOnFragment(enabledRules, text, signals);
    });
    if(buttons.length !== row.buttons.length) changed = true;
    if(buttons.length > 0) {
      filteredRows.push(buttons.length === row.buttons.length ? row : {...row, buttons});
    }
  }

  return changed ? filteredRows : rows;
}

export function findMarkedMessage(
  settings: AdFilterSettings,
  peerId: PeerId,
  message: Message.message,
  groupedMessages?: Array<Message.message | Message.messageService | Record<string, any>>
): AdFilterMarkedMessage | undefined {
  const mid = message.mid ?? message.id;
  const groupedId = message.grouped_id ? String(message.grouped_id) : undefined;
  const mids = new Set<number>([mid]);
  if(groupedMessages?.length) {
    for(const item of groupedMessages) {
      if(isEligibleForAdFilter(item)) mids.add(item.mid ?? item.id);
    }
  }
  return settings.markedMessages.find((entry) => (
    entry.peerId === peerId && (
      mids.has(entry.mid) ||
      !!(groupedId && entry.groupedId && entry.groupedId === groupedId)
    )
  ));
}

function collectWholeMessageSignals(messages: Message.message[]): {text: string, signals: ExtractedFragment} {
  const textParts: string[] = [];
  const signals: ExtractedFragment = {domains: new Set(), mentions: new Set(), inviteLinks: new Set()};

  for(const msg of messages) {
    const text = typeof msg.message === 'string' ? msg.message : '';
    if(text) {
      textParts.push(text);
      const frag = collectTextFragmentSignals(text, (msg.totalEntities || msg.entities) as MessageEntity[] | undefined, 0, text.length);
      frag.domains.forEach((d) => signals.domains.add(d));
      frag.mentions.forEach((m) => signals.mentions.add(m));
      frag.inviteLinks.forEach((i) => signals.inviteLinks.add(i));
    }

    const media = msg.media;
    if(media && media._ === 'messageMediaWebPage' && media.webpage?._ === 'webPage') {
      const wp = media.webpage;
      if(wp.site_name) textParts.push(wp.site_name);
      if(wp.title) textParts.push(wp.title);
      if(wp.description) textParts.push(wp.description);
      if(wp.url) parseUrlTarget(wp.url, signals);
      if(wp.display_url) parseUrlTarget(wp.display_url, signals);
    }

    if(msg.reply_markup?._ === 'replyInlineMarkup' && Array.isArray(msg.reply_markup.rows)) {
      for(const row of msg.reply_markup.rows) {
        if(!Array.isArray(row.buttons)) continue;
        for(const button of row.buttons) {
          const {text: btnText, signals: btnSignals} = collectButtonSignals(button as any);
          if(btnText.trim()) textParts.push(btnText.trim());
          btnSignals.domains.forEach((d) => signals.domains.add(d));
          btnSignals.mentions.forEach((m) => signals.mentions.add(m));
          btnSignals.inviteLinks.forEach((i) => signals.inviteLinks.add(i));
        }
      }
    }
  }

  return {text: textParts.join('\n'), signals};
}

/**
 * Single-pass evaluation returning whether a message should be:
 * - left untouched ('none')
 * - whole-blocked ('whole')
 * - inline-purified ('inline', keeping normal lines/buttons intact)
 */
export function evaluateMessageAdFilter(
  rawSettings: AdFilterSettings | undefined | null,
  ctx: AdFilterMessageContext
): AdFilterEvaluation {
  if(!isEligibleForAdFilter(ctx.message)) {
    return {kind: 'none'};
  }

  const settings = rawSettings ?? normalizeAdFilterSettings(rawSettings);
  if(!settings.enabled || isPeerWhitelisted(settings, ctx.peerId)) {
    return {kind: 'none'};
  }

  const marked = findMarkedMessage(settings, ctx.peerId, ctx.message, ctx.groupedMessages);
  if(marked) {
    return {
      kind: 'whole',
      match: {matchedBy: 'marked', marked, detail: ''}
    };
  }

  if(!isPeerKindAutoFiltered(ctx.peerKind)) {
    return {kind: 'none'};
  }

  const enabledRules = settings.rules.filter((rule) => rule.enabled);
  if(!enabledRules.length) {
    return {kind: 'none'};
  }

  const messages = (ctx.groupedMessages?.length ? ctx.groupedMessages : [ctx.message])
  .filter((m): m is Message.message => isEligibleForAdFilter(m));

  let removedLines = 0;
  let keptLines = 0;
  let removedButtons = 0;
  let keptButtons = 0;
  const inlineDetails = new Set<string>();

  for(const msg of messages) {
    if(typeof msg.message === 'string' && msg.message.trim()) {
      const res = purifyTextWithRules(
        {_: 'textWithEntities', text: msg.message, entities: (msg.totalEntities || msg.entities || []) as MessageEntity[]},
        enabledRules
      );
      removedLines += res.removedLines;
      keptLines += res.keptLines;
      res.matchedDetails.forEach((d) => inlineDetails.add(d));
    }

    if(msg.reply_markup?._ === 'replyInlineMarkup' && Array.isArray(msg.reply_markup.rows)) {
      for(const row of msg.reply_markup.rows) {
        if(!Array.isArray(row.buttons)) continue;
        for(const button of row.buttons) {
          const {text, signals} = collectButtonSignals(button as any);
          const hit = matchRulesOnFragment(enabledRules, text, signals);
          if(hit) {
            removedButtons++;
            inlineDetails.add(hit.detail);
          } else {
            keptButtons++;
          }
        }
      }
    }
  }

  const purifiedTextInline = removedLines > 0 && keptLines > 0;
  const purifiedButtonInline = removedButtons > 0 && removedLines === 0 && (keptLines > 0 || keptButtons > 0);
  if(purifiedTextInline || purifiedButtonInline) {
    return {
      kind: 'inline',
      summary: {
        removedLines,
        removedButtons,
        matchedDetails: Array.from(inlineDetails)
      }
    };
  }

  const whole = collectWholeMessageSignals(messages);
  const hit = matchRulesOnFragment(enabledRules, whole.text, whole.signals);
  if(hit) {
    return {
      kind: 'whole',
      match: {matchedBy: hit.rule.type, rule: hit.rule, detail: hit.detail}
    };
  }

  return {kind: 'none'};
}

export function matchAdFilter(
  rawSettings: AdFilterSettings | undefined | null,
  ctx: AdFilterMessageContext
): AdFilterMatchResult | null {
  const result = evaluateMessageAdFilter(rawSettings, ctx);
  return result.kind === 'whole' ? result.match : null;
}

export function getInlinePurificationSummary(
  rawSettings: AdFilterSettings | undefined | null,
  ctx: AdFilterMessageContext
): AdFilterInlinePurificationSummary | null {
  const result = evaluateMessageAdFilter(rawSettings, ctx);
  return result.kind === 'inline' ? result.summary : null;
}

/**
 * Checks whether saving the given rules alone will automatically purify embedded
 * ad lines/buttons in this message while leaving normal content intact.
 */
export function willRulesPurifyInline(
  ctx: AdFilterMessageContext,
  existingRules: AdFilterRule[],
  draftRules: Array<{type: AdFilterRuleType, value: string}>
): boolean {
  if(!draftRules.length || !isEligibleForAdFilter(ctx.message) || !isPeerKindAutoFiltered(ctx.peerKind)) {
    return false;
  }

  const combinedRules: AdFilterRule[] = [
    ...existingRules.filter((r) => r.enabled),
    ...draftRules
    .map((r, idx): AdFilterRule | null => {
      const value = normalizeRuleValue(r.type, r.value);
      return value ? {id: `draft_${idx}`, type: r.type, value, enabled: true, createdAt: 0} : null;
    })
    .filter((r): r is AdFilterRule => !!r)
  ];

  const evalResult = evaluateMessageAdFilter(
    {enabled: true, displayMode: 'collapse', rules: combinedRules, whitelist: [], markedMessages: []},
    ctx
  );
  return evalResult.kind === 'inline';
}

export function extractAdFilterCandidates(
  settings: AdFilterSettings,
  ctx: AdFilterMessageContext
): AdFilterCandidate[] {
  if(!isEligibleForAdFilter(ctx.message)) {
    return [];
  }

  const messages = (ctx.groupedMessages?.length ? ctx.groupedMessages : [ctx.message])
  .filter((m): m is Message.message => isEligibleForAdFilter(m));
  const {text, signals} = collectWholeMessageSignals(messages);
  const lower = text.toLowerCase();

  const existingKeys = new Set(
    settings.rules.filter((rule) => rule.enabled).map((rule) => getRuleDedupKey(rule.type, rule.value))
  );
  const ownUsernames = new Set(
    (ctx.currentChatUsernames || []).map((u) => normalizeMention(u)).filter(Boolean)
  );

  const candidates: AdFilterCandidate[] = [];
  const seen = new Set<string>();

  const push = (type: AdFilterRuleType, rawValue: string, label: string, recommended: boolean) => {
    const value = normalizeRuleValue(type, rawValue);
    const key = getRuleDedupKey(type, value);
    if(!value || !key || seen.has(key)) return;
    seen.add(key);
    candidates.push({
      key,
      type,
      value,
      label: label || value,
      recommended,
      alreadyExists: existingKeys.has(key)
    });
  };

  // 1. External non-common link domains (highest precision)
  for(const host of signals.domains) {
    if(TELEGRAM_HOSTS.has(host)) continue;
    push('domain', host, host, !isCommonContentHost(host));
  }

  // 2. Promo hashtags
  HASHTAG_IN_TEXT_RE.lastIndex = 0;
  let hm: RegExpExecArray | null;
  while((hm = HASHTAG_IN_TEXT_RE.exec(text)) !== null) {
    const tag = '#' + hm[1];
    if(PROMO_HASHTAG_RE.test(tag)) {
      push('keyword', tag, tag, true);
    }
  }

  // 3. Specific Telegram invite links
  for(const invite of signals.inviteLinks) {
    push('keyword', invite, invite, true);
  }

  // 4. Detected promo phrases
  for(const phrase of PROMO_PHRASES) {
    if(lower.includes(phrase.toLowerCase())) {
      push('keyword', phrase, phrase, true);
    }
  }

  // 5. External @mentions (excluding current channel's own handle)
  for(const handle of signals.mentions) {
    if(ownUsernames.has(handle)) continue;
    push('mention', handle, '@' + handle, false);
  }

  return candidates.slice(0, 5);
}

export function buildMessagePreview(
  message: Message.message,
  groupedMessages?: Array<Message.message | Message.messageService | Record<string, any>>
): string {
  const messages = (groupedMessages?.length ? groupedMessages : [message])
  .filter((m): m is Message.message => isEligibleForAdFilter(m));
  for(const msg of messages) {
    const text = typeof msg.message === 'string' ? msg.message.replace(/\s+/g, ' ').trim() : '';
    if(text) return text.length > 80 ? text.slice(0, 80) + '…' : text;
    if(msg.media?._ === 'messageMediaWebPage' && msg.media.webpage?._ === 'webPage' && msg.media.webpage.title) {
      const title = msg.media.webpage.title.replace(/\s+/g, ' ').trim();
      return title.length > 80 ? title.slice(0, 80) + '…' : title;
    }
  }
  return '';
}
