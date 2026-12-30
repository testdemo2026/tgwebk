import Modes from '@config/modes';

export type ExportTarget = {peerId: PeerId, threadId?: number, title: string};
export const exportDefaults = {keepCache: false, stream: true, force: false};
export const importDefaults = {
  telegramKeepCache: false, telegramStream: true, telegramConfirm: false, telegramNotify: true,
  telegramDedup: true, telegramByChat: true, telegramByType: true
};
export const sendOrders = ['completion', 'ascending', 'descending', 'selection'] as const;
export type SendOrder = typeof sendOrders[number];
export type ExportOptions = typeof exportDefaults & {order: SendOrder, video: boolean, caption: boolean, poster: boolean};

export function sendOrder(options: {order?: SendOrder, ordered?: boolean}): SendOrder {
  // Older preferences and queued jobs used a single natural-order flag.
  return sendOrders.includes(options?.order) ? options.order : options?.ordered ? 'ascending' : 'completion';
}
export type ImportOptions = typeof importDefaults;

function booleanSettings<K extends string>(key: string, defaults: Record<K, boolean>, legacy?: string) {
  type T = Record<K, boolean>;
  function read(): T {
    const result = {...defaults};
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? (legacy && localStorage.getItem(legacy)) ?? '{}');
      for(const name of Object.keys(defaults) as (keyof T)[]) {
        if(typeof raw?.[name] === 'boolean') result[name] = raw[name];
      }
    } catch{}
    return result;
  }
  function update(patch: Partial<T>) {
    const options = {...read(), ...patch};
    localStorage.setItem(key, JSON.stringify(options));
    return options;
  }
  function migrate() {
    if(!legacy || localStorage.getItem(key) !== null) return;
    const raw = localStorage.getItem(legacy);
    if(!raw) return;
    let previous;
    try {
      previous = JSON.parse(raw);
    } catch{
      return;
    }
    if(Object.keys(defaults).some(name => typeof previous?.[name] === 'boolean')) update({});
  }
  return {read, update, migrate};
}

const suffix = (user: PeerId) => (Modes.test ? 'test.' : '') + (user || 'web');

export function importSettingsFor(user: PeerId) {
  return booleanSettings('drive.import.options.' + suffix(user), importDefaults, 'guangya.settings.' + suffix(user));
}

export function exportSettingsFor(user: PeerId) {
  return booleanSettings('drive.toTelegram.options.' + suffix(user), exportDefaults, 'drive.export.options.' + suffix(user));
}

export const ytDlpDefaults = {telegram: false, drive: false};
export function ytDlpSettingsFor(user: PeerId) {
  return booleanSettings('ytdlp.transfer.' + suffix(user), ytDlpDefaults);
}

// Keep old export preferences as a fallback until the account saves upload options.
export function legacyUploadOptions(user: PeerId) {
  const key = 'drive.export.options.' + suffix(user);
  let raw;
  try {
    raw = JSON.parse(localStorage.getItem(key));
  } catch{}
  if(!raw) return {};
  return {
    uploadMedia: raw.video !== false,
    uploadCaption: raw.caption === true,
    uploadPoster: raw.poster !== false,
    uploadOrder: sendOrder(raw)
  };
}

export function orderFiles<T>(files: T[], order: SendOrder, name: (file: T) => string) {
  if(order !== 'ascending' && order !== 'descending') return files;
  const collator = new Intl.Collator(undefined, {numeric: true});
  const direction = order === 'ascending' ? 1 : -1;
  return files.slice().sort((a, b) => direction * collator.compare(name(a), name(b)));
}

function parseTarget(raw: string): ExportTarget | undefined {
  try {
    const value = JSON.parse(raw);
    if(!Number.isSafeInteger(value?.peerId) || !value.peerId || typeof value.title !== 'string') return;
    if(value.threadId !== undefined && !Number.isSafeInteger(value.threadId)) return;
    return {peerId: value.peerId, threadId: value.threadId, title: value.title};
  } catch{}
}

export function exportDestination(user: PeerId) {
  const key = 'drive.export.target.' + suffix(user);
  function save(target?: ExportTarget) {
    if(!user) throw new Error('AccountChanged');
    // An explicit clear must not bring a legacy destination back on reload.
    localStorage.setItem(key, JSON.stringify(target || null));
  }
  function read(): ExportTarget | undefined {
    if(!user) return;
    try {
      const stored = localStorage.getItem(key);
      if(stored !== null) return parseTarget(stored);
      // Earlier releases stored one destination per drive login. Only migrate
      // when all saved destinations for this Telegram account agree.
      const prefix = 'drive.export.target.' + JSON.stringify([!!Modes.test, user]).slice(0, -1) + ',';
      let target: ExportTarget;
      for(let i = 0; i < localStorage.length; i++) {
        const oldKey = localStorage.key(i);
        if(!oldKey?.startsWith(prefix)) continue;
        const next = parseTarget(localStorage.getItem(oldKey));
        if(!next || target && (target.peerId !== next.peerId || target.threadId !== next.threadId)) {
          target = undefined;
          break;
        }
        target = next;
      }
      save(target);
      return target;
    } catch{}
  }
  return {read, save};
}
