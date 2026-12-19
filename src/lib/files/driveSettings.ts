import Modes from '@config/modes';

export type DriveProxyMode = 'direct' | 'system' | 'custom';
export type DriveProxyProtocol = 'http' | 'https' | 'socks5';
export type DriveSettings = {
  telegramDedup: boolean,
  telegramByChat: boolean,
  telegramByType: boolean,
  telegramConfirm: boolean,
  telegramStream: boolean,
  telegramNotify: boolean,
  autoDetectMagnet: boolean,
  autoDetectShare: boolean,
  proxyMode: DriveProxyMode,
  proxyProtocol: DriveProxyProtocol,
  proxyHost: string,
  proxyPort: number,
  proxyUsername: string,
  proxyPassword: string,
  downloadDir: string,
  useDefaultDownloadDir: boolean,
  uploadSpeedLimitEnabled: boolean,
  uploadSpeedLimitKBps: number,
  maxUploadTasks: number,
  maxDownloadTasks: number,
  downloadSpeedLimitEnabled: boolean,
  downloadSpeedLimitKBps: number,
  downloadBufferMB: number,
  preventSleepDuringTransfer: boolean
};
export const defaultDriveSettings: DriveSettings = {
  telegramDedup: true,
  telegramByChat: true,
  telegramByType: true,
  telegramConfirm: false,
  telegramStream: false,
  telegramNotify: true,
  autoDetectMagnet: true,
  autoDetectShare: true,
  proxyMode: 'direct',
  proxyProtocol: 'http',
  proxyHost: '',
  proxyPort: 0,
  proxyUsername: '',
  proxyPassword: '',
  downloadDir: '',
  useDefaultDownloadDir: false,
  uploadSpeedLimitEnabled: false,
  uploadSpeedLimitKBps: 0,
  maxUploadTasks: 8,
  maxDownloadTasks: 8,
  downloadSpeedLimitEnabled: false,
  downloadSpeedLimitKBps: 0,
  downloadBufferMB: 512,
  preventSleepDuringTransfer: true
};
const validTaskCounts = new Set([1, 2, 3, 4, 5, 6, 8, 10]);
const validBufferSizes = new Set([64, 128, 256, 512, 1024]);
const validProxyModes = new Set<DriveProxyMode>(['direct', 'system', 'custom']);
const validProxyProtocols = new Set<DriveProxyProtocol>(['http', 'https', 'socks5']);
export function normalizeDriveSettings(raw?: Partial<DriveSettings>): DriveSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const maxUploadTasks = Number(src.maxUploadTasks);
  const maxDownloadTasks = Number(src.maxDownloadTasks);
  const downloadBufferMB = Number(src.downloadBufferMB);
  const speed = Number(src.downloadSpeedLimitKBps);
  const uploadSpeed = Number(src.uploadSpeedLimitKBps);
  const proxyPort = Number(src.proxyPort);
  return {
    telegramDedup: typeof src.telegramDedup === 'boolean' ? src.telegramDedup : defaultDriveSettings.telegramDedup,
    telegramByChat: typeof src.telegramByChat === 'boolean' ? src.telegramByChat : defaultDriveSettings.telegramByChat,
    telegramByType: typeof src.telegramByType === 'boolean' ? src.telegramByType : defaultDriveSettings.telegramByType,
    telegramConfirm: typeof src.telegramConfirm === 'boolean' ? src.telegramConfirm : defaultDriveSettings.telegramConfirm,
    telegramStream: typeof src.telegramStream === 'boolean' ? src.telegramStream : defaultDriveSettings.telegramStream,
    telegramNotify: typeof src.telegramNotify === 'boolean' ? src.telegramNotify : defaultDriveSettings.telegramNotify,
    autoDetectMagnet: typeof src.autoDetectMagnet === 'boolean' ? src.autoDetectMagnet : defaultDriveSettings.autoDetectMagnet,
    autoDetectShare: typeof src.autoDetectShare === 'boolean' ? src.autoDetectShare : defaultDriveSettings.autoDetectShare,
    proxyMode: validProxyModes.has(src.proxyMode) ? src.proxyMode : defaultDriveSettings.proxyMode,
    proxyProtocol: validProxyProtocols.has(src.proxyProtocol) ? src.proxyProtocol : defaultDriveSettings.proxyProtocol,
    proxyHost: typeof src.proxyHost === 'string' ? src.proxyHost.trim() : defaultDriveSettings.proxyHost,
    proxyPort: Number.isInteger(proxyPort) && proxyPort >= 1 && proxyPort <= 65535 ? proxyPort : 0,
    proxyUsername: typeof src.proxyUsername === 'string' ? src.proxyUsername : defaultDriveSettings.proxyUsername,
    proxyPassword: typeof src.proxyPassword === 'string' ? src.proxyPassword : defaultDriveSettings.proxyPassword,
    downloadDir: typeof src.downloadDir === 'string' ? src.downloadDir : defaultDriveSettings.downloadDir,
    useDefaultDownloadDir: typeof src.useDefaultDownloadDir === 'boolean' ? src.useDefaultDownloadDir : defaultDriveSettings.useDefaultDownloadDir,
    maxUploadTasks: validTaskCounts.has(maxUploadTasks) ? maxUploadTasks : defaultDriveSettings.maxUploadTasks,
    maxDownloadTasks: validTaskCounts.has(maxDownloadTasks) ? maxDownloadTasks : defaultDriveSettings.maxDownloadTasks,
    uploadSpeedLimitEnabled: src.uploadSpeedLimitEnabled === true,
    uploadSpeedLimitKBps: Number.isFinite(uploadSpeed) && uploadSpeed > 0 ? Math.floor(uploadSpeed) : 0,
    downloadSpeedLimitEnabled: typeof src.downloadSpeedLimitEnabled === 'boolean' ? src.downloadSpeedLimitEnabled : defaultDriveSettings.downloadSpeedLimitEnabled,
    downloadSpeedLimitKBps: Number.isFinite(speed) && speed > 0 ? Math.floor(speed) : 0,
    downloadBufferMB: validBufferSizes.has(downloadBufferMB) ? downloadBufferMB : defaultDriveSettings.downloadBufferMB,
    preventSleepDuringTransfer: typeof src.preventSleepDuringTransfer === 'boolean' ? src.preventSleepDuringTransfer : defaultDriveSettings.preventSleepDuringTransfer
  };
}

export type TransferPreferences = Pick<DriveSettings, 'telegramStream' | 'telegramConfirm' | 'telegramNotify'>;

export function driveSettingsFor(user: PeerId) {
  // Keep the original per-account key so existing transfers and preferences survive upgrades.
  const key = 'guangya.settings.' + (Modes.test ? 'test.' : '') + (user || 'web');
  const loadSettings = (): DriveSettings => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || '{}');
      return normalizeDriveSettings(raw);
    } catch{
      return {...defaultDriveSettings};
    }
  };
  const saveSettings = (patch: Partial<DriveSettings>) => {
    // The sidebar, drive window and proxy form can be open at the same time.
    const normalized = normalizeDriveSettings({...loadSettings(), ...patch});
    try {
      localStorage.setItem(key, JSON.stringify(normalized));
      window.dispatchEvent(new Event(key));
    } catch{}
    return normalized;
  };
  const subscribe = (update: (settings: DriveSettings) => void) => {
    const refresh = () => update(loadSettings());
    const storage = (event: StorageEvent) => {
      if(event.key === key) refresh();
    };
    window.addEventListener(key, refresh);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(key, refresh);
      window.removeEventListener('storage', storage);
    };
  };
  return {loadSettings, saveSettings, subscribe};
}
