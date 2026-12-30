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
  const original = unwrap(mark);
  return save(adFilterEnabled(), marked ? [...current, original] : current.filter((item) => item !== original));
}
