// Canonical cross-platform bridge contract shared by desktop (Electron) and Android (Kotlin).
// Verification scripts read this module directly to confirm 100% op/method parity.

const {YTDLP_METHODS} = require('../tools/contract.cjs');

const BRIDGE_GLOBALS = Object.freeze({
  guangya: 'function',
  desktopMediaViewer: ['enabled', 'focusMain'],
  desktopCloudDrive: ['enabled', 'titleBarOverlay', 'focus', 'setTitleBarTheme'],
  desktopDownloads: ['storage', 'saved', 'show', 'paths', 'selected', 'folder', 'target', 'exists'],
  desktopYtDlp: [...YTDLP_METHODS]
});

const GUANGYA_OPS = Object.freeze([
  // Auth & account
  'status', 'qrStart', 'qrPoll', 'send', 'login', 'logout', 'profile',
  // Vault
  'vault', 'unlock', 'lock',
  // Files & directories
  'files', 'trash', 'search', 'recent', 'deleteRecent', 'detail',
  'mkdir', 'rename', 'copy', 'move', 'moveIn', 'moveOut', 'delete', 'recycle', 'clearTrash',
  'quickAccess', 'collectFolder', 'uncollectFolder',
  // Media, preview, download, upload
  'preview', 'download', 'upload', 'ytDlpUpload', 'taskStatus',
  // Shares & restore
  'shares', 'share', 'updateShare', 'unshare', 'clearInvalidShares',
  'summary', 'shared', 'shareSize', 'restoreShare', 'import',
  // Cloud/offline download tasks
  'tasks', 'cloudTask', 'retryTask', 'deleteTask', 'resolve', 'torrent', 'offline',
  // Direct links & traffic
  'setDirectLink', 'unsetDirectLink', 'getDirectLink',
  'trafficStats', 'trafficHistory', 'directLinkLogs', 'directLinkLimits', 'setDirectLinkLimits',
  // Desktop/native transfer control
  'setTransferConfig', 'setPowerSave', 'controlDownloads', 'downloads', 'clearDownloads'
]);

const VAULT_ALLOWED_OPS = Object.freeze([
  'vault', 'detail', 'preview', 'download', 'mkdir', 'rename',
  'copy', 'move', 'moveIn', 'moveOut', 'upload', 'taskStatus', 'offline'
]);

const STORAGE_CATEGORIES = Object.freeze([
  'Images', 'Videos', 'Audio', 'Documents', 'Archives', 'Others', 'Thumbnails',
  'Chromium', 'Transfers', 'Downloads', 'Login'
]);

module.exports = {BRIDGE_GLOBALS, GUANGYA_OPS, VAULT_ALLOWED_OPS, STORAGE_CATEGORIES};
