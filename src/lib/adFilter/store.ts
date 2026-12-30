import {createMemo, createRoot} from 'solid-js';
import {reconcile, unwrap} from 'solid-js/store';
import {appSettings, setAppSettings} from '@stores/appSettings';
import {indexMarks} from '@lib/adFilter/engine';
import {AD_FILTER_SETTINGS_INIT, type AdFilterMark} from '@lib/adFilter/types';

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
