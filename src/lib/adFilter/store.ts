import {createMemo, createRoot, createSignal} from 'solid-js';
import {reconcile, unwrap} from 'solid-js/store';
import {appSettings, setAppSettingsSilent} from '@stores/appSettings';
import rootScope from '@lib/rootScope';
import {joinDeepPath} from '@helpers/object/setDeepProperty';
import {
  AD_FILTER_MAX_MARKED_MESSAGES,
  AD_FILTER_MAX_RULES,
  AD_FILTER_MAX_WHITELIST,
  type AdFilterDisplayMode,
  type AdFilterMarkedMessage,
  type AdFilterRule,
  type AdFilterRuleType,
  type AdFilterSettings,
  createDefaultAdFilterSettings,
  normalizeAdFilterSettings
} from '@lib/adFilter/types';
import {getRuleDedupKey, normalizeRuleValue} from '@lib/adFilter/engine';

export type NewAdFilterRuleInput = {
  type: AdFilterRuleType,
  value: string
};

const listeners = new Set<(settings: AdFilterSettings) => void>();
const expandedListeners = new Set<() => void>();
const [localOverride, setLocalOverride] = createRoot(() => createSignal<AdFilterSettings | undefined>(undefined));
const [expandedMessageKeys, setExpandedMessageKeys] = createRoot(() => createSignal<Set<string>>(new Set()));

let pendingPersist: AdFilterSettings | undefined;
let persistLoopPromise: Promise<void> | undefined;
let clearOverrideTimer: ReturnType<typeof setTimeout> | undefined;

export function makeAdFilterMessageKey(peerId: PeerId, mid: number, groupedId?: string): string {
  return groupedId ? `${peerId}:g:${groupedId}` : `${peerId}:m:${mid}`;
}

export function isAdMessageExpanded(peerId: PeerId, mid: number, groupedId?: string): boolean {
  const set = expandedMessageKeys();
  if(groupedId && set.has(makeAdFilterMessageKey(peerId, mid, groupedId))) return true;
  return set.has(makeAdFilterMessageKey(peerId, mid));
}

export function setAdMessageExpanded(peerId: PeerId, mid: number, expanded: boolean, groupedId?: string): boolean {
  const key = makeAdFilterMessageKey(peerId, mid, groupedId);
  const midKey = makeAdFilterMessageKey(peerId, mid);
  const current = expandedMessageKeys();
  const hasKey = current.has(key) || (!!groupedId && current.has(midKey));
  if(hasKey === expanded) return expanded;

  const next = new Set(current);
  if(expanded) {
    next.add(key);
  } else {
    next.delete(key);
    if(groupedId) next.delete(midKey);
  }
  setExpandedMessageKeys(next);
  expandedListeners.forEach((listener) => {
    try {
      listener();
    } catch{}
  });
  return expanded;
}

export function toggleAdMessageExpanded(peerId: PeerId, mid: number, groupedId?: string): boolean {
  return setAdMessageExpanded(peerId, mid, !isAdMessageExpanded(peerId, mid, groupedId), groupedId);
}

export function clearExpandedAdMessages(peerId?: PeerId) {
  const current = expandedMessageKeys();
  if(!current.size) return;
  if(peerId === undefined) {
    setExpandedMessageKeys(new Set<string>());
  } else {
    const prefix = `${peerId}:`;
    const next = new Set<string>();
    let changed = false;
    current.forEach((key) => {
      if(key.startsWith(prefix)) changed = true;
      else next.add(key);
    });
    if(!changed) return;
    setExpandedMessageKeys(next);
  }
  expandedListeners.forEach((listener) => {
    try {
      listener();
    } catch{}
  });
}

export function subscribeAdMessageExpanded(listener: () => void): () => void {
  expandedListeners.add(listener);
  return () => {
    expandedListeners.delete(listener);
  };
}

function makeRuleId(): string {
  if(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `af_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getAdFilterSettings(): AdFilterSettings {
  return normalizeAdFilterSettings(localOverride() ?? unwrap(appSettings).adFilter);
}

export function useAdFilterSettings() {
  return createMemo(() => localOverride() ?? normalizeAdFilterSettings(appSettings.adFilter));
}

export function subscribeAdFilterSettings(listener: (settings: AdFilterSettings) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners(settings: AdFilterSettings) {
  listeners.forEach((listener) => {
    try {
      listener(settings);
    } catch{}
  });
}

function flushPersistQueue(): Promise<void> {
  if(persistLoopPromise) return persistLoopPromise;
  const appStateManager = rootScope.managers?.appStateManager;
  if(!appStateManager?.setByKey) {
    pendingPersist = undefined;
    setLocalOverride(undefined);
    return Promise.resolve();
  }
  persistLoopPromise = (async() => {
    while(pendingPersist) {
      const snapshot = pendingPersist;
      pendingPersist = undefined;
      try {
        await appStateManager.setByKey(joinDeepPath('settings', 'adFilter'), snapshot);
      } catch{}
    }
  })().finally(() => {
    persistLoopPromise = undefined;
    if(pendingPersist) {
      void flushPersistQueue();
    } else if(localOverride()) {
      if(clearOverrideTimer) clearTimeout(clearOverrideTimer);
      clearOverrideTimer = setTimeout(() => {
        clearOverrideTimer = undefined;
        if(!pendingPersist && !persistLoopPromise) {
          const current = localOverride();
          if(current) {
            setAppSettingsSilent('adFilter', reconcile(current));
            setLocalOverride(undefined);
          }
        }
      }, 400);
    }
  });
  return persistLoopPromise;
}

function commitAdFilterSettings(next: AdFilterSettings): Promise<void> {
  const normalized = normalizeAdFilterSettings(next);
  if(clearOverrideTimer) {
    clearTimeout(clearOverrideTimer);
    clearOverrideTimer = undefined;
  }
  pendingPersist = normalized;
  setLocalOverride(normalized);
  setAppSettingsSilent('adFilter', reconcile(normalized));
  notifyListeners(normalized);
  return flushPersistQueue();
}

function mergeNewRules(existingRules: AdFilterRule[], inputs: NewAdFilterRuleInput[]) {
  const nextRules = existingRules.slice();
  const findIndex = (key: string) => nextRules.findIndex((rule) => getRuleDedupKey(rule.type, rule.value) === key);

  let added = 0;
  let reactivated = 0;
  const now = Date.now();

  for(const input of inputs) {
    const value = normalizeRuleValue(input.type, input.value);
    const key = value ? getRuleDedupKey(input.type, value) : '';
    if(!value || !key) continue;

    const existingIdx = findIndex(key);
    if(existingIdx !== -1) {
      if(!nextRules[existingIdx].enabled) {
        nextRules[existingIdx] = {...nextRules[existingIdx], enabled: true};
        reactivated++;
      }
      continue;
    }

    if(nextRules.length >= AD_FILTER_MAX_RULES) break;

    nextRules.unshift({
      id: makeRuleId(),
      type: input.type,
      value,
      enabled: true,
      createdAt: now + added
    });
    added++;
  }

  return {nextRules, added, reactivated};
}

export function setAdFilterEnabled(enabled: boolean): Promise<void> {
  return commitAdFilterSettings({...getAdFilterSettings(), enabled});
}

export function setAdFilterDisplayMode(displayMode: AdFilterDisplayMode): Promise<void> {
  return commitAdFilterSettings({...getAdFilterSettings(), displayMode});
}

export function addAdFilterRules(inputs: NewAdFilterRuleInput[]): {added: number, reactivated: number} {
  const current = getAdFilterSettings();
  const {nextRules, added, reactivated} = mergeNewRules(current.rules, inputs);
  if(added > 0 || reactivated > 0) {
    void commitAdFilterSettings({...current, rules: nextRules});
  }
  return {added, reactivated};
}

export function toggleAdFilterRule(ruleId: string, enabled?: boolean): Promise<void> {
  const current = getAdFilterSettings();
  const nextRules = current.rules.map((rule) => (
    rule.id === ruleId ? {...rule, enabled: enabled !== undefined ? enabled : !rule.enabled} : rule
  ));
  return commitAdFilterSettings({...current, rules: nextRules});
}

export function removeAdFilterRule(ruleId: string): Promise<void> {
  const current = getAdFilterSettings();
  return commitAdFilterSettings({
    ...current,
    rules: current.rules.filter((rule) => rule.id !== ruleId)
  });
}

export function markMessageAsAd(options: {
  peerId: PeerId,
  mid: number,
  groupedId?: string,
  rules?: NewAdFilterRuleInput[],
  onlyRules?: boolean,
  enableFilterIfOff?: boolean,
  removeFromWhitelist?: boolean
}): {addedRules: number, reactivatedRules: number} {
  const current = getAdFilterSettings();
  const {nextRules, added, reactivated} = mergeNewRules(current.rules, options.rules || []);

  let markedMessages = current.markedMessages;
  if(!options.onlyRules) {
    markedMessages = current.markedMessages.filter((item) => {
      if(item.peerId !== options.peerId) return true;
      if(item.mid === options.mid) return false;
      if(options.groupedId && item.groupedId && item.groupedId === options.groupedId) return false;
      return true;
    });
    const entry: AdFilterMarkedMessage = {
      peerId: options.peerId,
      mid: options.mid,
      groupedId: options.groupedId,
      markedAt: Date.now()
    };
    markedMessages.unshift(entry);
  }

  const whitelist = options.removeFromWhitelist ?
    current.whitelist.filter((item) => item.peerId !== options.peerId) :
    current.whitelist;

  setAdMessageExpanded(options.peerId, options.mid, false, options.groupedId);

  void commitAdFilterSettings({
    ...current,
    enabled: options.enableFilterIfOff ? true : current.enabled,
    rules: nextRules.slice(0, AD_FILTER_MAX_RULES),
    whitelist,
    markedMessages: markedMessages.slice(0, AD_FILTER_MAX_MARKED_MESSAGES)
  });

  return {addedRules: added, reactivatedRules: reactivated};
}

export function unmarkMessageAsAd(peerId: PeerId, mid: number, groupedId?: string): Promise<void> {
  const current = getAdFilterSettings();
  const nextMarked = current.markedMessages.filter((item) => {
    if(item.peerId !== peerId) return true;
    if(item.mid === mid) return false;
    if(groupedId && item.groupedId && item.groupedId === groupedId) return false;
    return true;
  });
  return commitAdFilterSettings({...current, markedMessages: nextMarked});
}

export function clearMarkedAdMessages(): Promise<void> {
  return commitAdFilterSettings({...getAdFilterSettings(), markedMessages: []});
}

export function addAdFilterWhitelistPeer(peerId: PeerId, title?: string): Promise<void> {
  const current = getAdFilterSettings();
  if(current.whitelist.some((item) => item.peerId === peerId)) {
    return Promise.resolve();
  }
  const nextWhitelist = [
    {peerId, title: title?.trim() || undefined, addedAt: Date.now()},
    ...current.whitelist
  ].slice(0, AD_FILTER_MAX_WHITELIST);
  return commitAdFilterSettings({...current, whitelist: nextWhitelist});
}

export function removeAdFilterWhitelistPeer(peerId: PeerId): Promise<void> {
  const current = getAdFilterSettings();
  return commitAdFilterSettings({
    ...current,
    whitelist: current.whitelist.filter((item) => item.peerId !== peerId)
  });
}

export function resetAdFilterSettings(): Promise<void> {
  return commitAdFilterSettings(createDefaultAdFilterSettings());
}
