export type AdFilterDisplayMode = 'collapse' | 'hide';

export type AdFilterPeerKind = 'channel' | 'group' | 'bot' | 'private';

export type AdFilterRuleType = 'keyword' | 'domain' | 'mention';

export type AdFilterRule = {
  id: string,
  type: AdFilterRuleType,
  value: string,
  enabled: boolean,
  createdAt: number
};

export type AdFilterWhitelistEntry = {
  peerId: PeerId,
  title?: string,
  addedAt: number
};

export type AdFilterMarkedMessage = {
  peerId: PeerId,
  mid: number,
  groupedId?: string,
  markedAt: number
};

export type AdFilterSettings = {
  enabled: boolean,
  displayMode: AdFilterDisplayMode,
  rules: AdFilterRule[],
  whitelist: AdFilterWhitelistEntry[],
  markedMessages: AdFilterMarkedMessage[]
};

export const AD_FILTER_RULE_TYPES: readonly AdFilterRuleType[] = [
  'keyword',
  'domain',
  'mention'
];

export const AD_FILTER_MAX_RULES = 500;
export const AD_FILTER_MAX_WHITELIST = 500;
export const AD_FILTER_MAX_MARKED_MESSAGES = 1000;
export const AD_FILTER_MAX_PATTERN_LENGTH = 200;

export const AD_FILTER_SETTINGS_INIT: AdFilterSettings = {
  enabled: true,
  displayMode: 'collapse',
  rules: [],
  whitelist: [],
  markedMessages: []
};

export function createDefaultAdFilterSettings(): AdFilterSettings {
  return {
    enabled: AD_FILTER_SETTINGS_INIT.enabled,
    displayMode: AD_FILTER_SETTINGS_INIT.displayMode,
    rules: [],
    whitelist: [],
    markedMessages: []
  };
}

export function isValidAdFilterRuleType(value: unknown): value is AdFilterRuleType {
  return typeof value === 'string' && (AD_FILTER_RULE_TYPES as readonly string[]).includes(value);
}

export function normalizeAdFilterSettings(raw?: Partial<AdFilterSettings> | null): AdFilterSettings {
  const src = raw && typeof raw === 'object' ? raw : {};

  const rules: AdFilterRule[] = Array.isArray(src.rules) ?
    src.rules
    .filter((item): item is AdFilterRule => (
      !!item &&
      typeof item === 'object' &&
      isValidAdFilterRuleType(item.type) &&
      typeof item.value === 'string' &&
      !!item.value.trim()
    ))
    .slice(0, AD_FILTER_MAX_RULES)
    .map((item) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `${item.type}:${item.value}`,
      type: item.type,
      value: item.value.trim().slice(0, AD_FILTER_MAX_PATTERN_LENGTH),
      enabled: item.enabled !== false,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : 0
    })) :
    [];

  const whitelist: AdFilterWhitelistEntry[] = Array.isArray(src.whitelist) ?
    src.whitelist
    .filter((item): item is AdFilterWhitelistEntry => (
      !!item &&
      typeof item === 'object' &&
      (typeof item.peerId === 'number' || typeof item.peerId === 'string')
    ))
    .slice(0, AD_FILTER_MAX_WHITELIST)
    .map((item) => ({
      peerId: Number(item.peerId) as PeerId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 120) : undefined,
      addedAt: typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : 0
    }))
    .filter((item) => Number.isFinite(item.peerId) && item.peerId !== 0) :
    [];

  const markedMessages: AdFilterMarkedMessage[] = Array.isArray(src.markedMessages) ?
    src.markedMessages
    .filter((item): item is AdFilterMarkedMessage => (
      !!item &&
      typeof item === 'object' &&
      Number.isFinite(Number(item.peerId)) &&
      Number.isFinite(Number(item.mid)) &&
      Number(item.mid) > 0
    ))
    .slice(0, AD_FILTER_MAX_MARKED_MESSAGES)
    .map((item) => ({
      peerId: Number(item.peerId) as PeerId,
      mid: Math.floor(Number(item.mid)),
      groupedId: typeof item.groupedId === 'string' && item.groupedId ? item.groupedId : undefined,
      markedAt: typeof item.markedAt === 'number' && Number.isFinite(item.markedAt) ? item.markedAt : 0
    })) :
    [];

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : AD_FILTER_SETTINGS_INIT.enabled,
    displayMode: src.displayMode === 'hide' ? 'hide' : 'collapse',
    rules,
    whitelist,
    markedMessages
  };
}
