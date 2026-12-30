// Thin platform adapter layer separating desktop Electron / node:sqlite specifics
// from shared Guangya drive and transfer logic. Desktop callers get native Electron
// and node:sqlite bindings; non-Electron runtimes can inject custom implementations.

const {normalizeProxyConfig, toElectronProxyConfig} = require('../drive/proxy.cjs');

function createSqliteAdapter(DatabaseImpl) {
  if(DatabaseImpl) {
    return {open: (filePath) => new DatabaseImpl(filePath)};
  }
  return {
    open(filePath) {
      const {DatabaseSync} = require('node:sqlite');
      return new DatabaseSync(filePath);
    }
  };
}

function createCryptoStorageAdapter(impl) {
  if(impl) return impl;
  const {safeStorage} = require('electron');
  return {
    isAvailable: () => typeof safeStorage.isAsyncEncryptionAvailable === 'function' ?
      safeStorage.isAsyncEncryptionAvailable() :
      Promise.resolve(safeStorage.isEncryptionAvailable()),
    encrypt: async(plainText) => (await safeStorage.encryptStringAsync(plainText)),
    decrypt: async(buffer) => (await safeStorage.decryptStringAsync(buffer)).result
  };
}

function createNetworkAdapter(customFetch) {
  return {
    normalizeProxy: normalizeProxyConfig,
    toElectronProxy: toElectronProxyConfig,
    fetch: customFetch || globalThis.fetch
  };
}

function createShellAdapter(impl) {
  if(impl) return impl;
  const {dialog, shell} = require('electron');
  return {
    openPath: (target) => shell.openPath(target),
    showItemInFolder: (target) => shell.showItemInFolder(target),
    openExternal: (url) => shell.openExternal(url),
    showOpenDialog: (win, options) => dialog.showOpenDialog(win, options),
    showMessageBox: (win, options) => dialog.showMessageBox(win, options)
  };
}

function createPlatformAdapters(overrides = {}) {
  return {
    sqlite: createSqliteAdapter(overrides.DatabaseImpl),
    crypto: createCryptoStorageAdapter(overrides.crypto),
    network: createNetworkAdapter(overrides.fetch),
    shell: createShellAdapter(overrides.shell)
  };
}

module.exports = {
  createSqliteAdapter,
  createCryptoStorageAdapter,
  createNetworkAdapter,
  createShellAdapter,
  createPlatformAdapters
};
