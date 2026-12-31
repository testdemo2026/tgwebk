import {createMemo, createRoot, untrack} from 'solid-js';
import {reconcile, unwrap} from 'solid-js/store';
import {appSettings, setAppSettings} from '@stores/appSettings';
import {indexMarks, locationKey} from '@lib/adFilter/engine';
import {AD_FILTER_SETTINGS_INIT, type AdFilterLocation, type AdFilterMark} from '@lib/adFilter/types';
import rootScope from '@lib/rootScope';

export function adFilterEnabled() {
  return appSettings.adFilter?.enabled ?? AD_FILTER_SETTINGS_INIT.enabled;
}

function marks() {
  return appSettings.adFilter?.markedMessages || [];
}

export function getAccountAdMarks(accountId: PeerId) {
  // Snapshot the identity for each action. Reconciliation may reuse a row's proxy after removal.
  return marks().filter((mark) => mark && (mark.accountId === undefined || mark.accountId === accountId))
  .map((mark) => ({...mark})).reverse();
}

export const adFilterIndex = createRoot(() => createMemo(() => indexMarks(marks())));

// Keep review metadata out of the matching index: discovering a copy must not
// trigger another pass over every rendered chat bubble.
const observed = createRoot(() => createMemo(() => {
  const locations = new Map<string, string>();
  for(const mark of marks()) {
    for(const copy of mark?.copies || []) locations.set(mark.accountId + ':' + locationKey(copy), mark.fingerprint);
  }
  return locations;
}));

const pending = new Map<string, AdFilterMark>();

export function trackAdCopy(location: AdFilterMark, matched: boolean) {
  const key = location.accountId + ':' + locationKey(location);
  const previous = pending.has(key) ? pending.get(key).fingerprint : untrack(observed).get(key);
  if(previous === (matched ? location.fingerprint : undefined)) return;
  if(!pending.size) queueMicrotask(flushCopies);
  pending.set(key, matched ? location : {...location, fingerprint: undefined});
}

function flushCopies() {
  const changes = new Map(pending);
  pending.clear();
  const additions = new Map<string, AdFilterLocation[]>();
  for(const {accountId, fingerprint, peerId, mid, groupedId, albumMids} of changes.values()) {
    if(accountId !== rootScope.myId || !fingerprint) continue;
    if(!additions.has(fingerprint)) additions.set(fingerprint, []);
    additions.get(fingerprint).push({peerId, mid, groupedId, albumMids});
  }
  let changed = false;
  const next = unwrap(marks()).map((mark) => {
    if(mark?.accountId !== rootScope.myId) return mark;
    const copies = mark.copies?.filter((copy) => !changes.has(mark.accountId + ':' + locationKey(copy)));
    const added = additions.get(mark.fingerprint);
    if(!added && copies?.length === mark.copies?.length) return mark;
    changed = true;
    return {...mark, copies: [...(copies || []), ...(added || [])]};
  });
  if(changed) void save(adFilterEnabled(), next);
}

function save(enabled: boolean, markedMessages: AdFilterMark[]) {
  // AppStateManager persists to local settings. Discard obsolete rules on the next write.
  return setAppSettings('adFilter', reconcile({enabled, markedMessages}));
}

export function setAdFilterEnabled(enabled: boolean) {
  return save(enabled, unwrap(marks()));
}

export function setAdMark(mark: AdFilterMark, marked: boolean) {
  const current = unwrap(marks());
  const matches = (item: AdFilterMark) => item.accountId === mark.accountId && item.peerId === mark.peerId &&
    item.mid === mark.mid && item.groupedId === mark.groupedId && item.fingerprint === mark.fingerprint;
  if(current.some(matches) === marked) return Promise.resolve();
  return save(adFilterEnabled(), marked ? [...current, unwrap(mark)] : current.filter((item) => !matches(item)));
}
