const {mkdir, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');

// Only the desktop main process owns these files. The browser bridge stays memory-only.
function createDriveStorage(userData, safeStorage) {
  const directory = path.join(userData, 'Guangya');
  const file = (key) => path.join(directory, key + '.bin');

  async function checkEncryption() {
    const available = typeof safeStorage.isAsyncEncryptionAvailable === 'function' ?
      await safeStorage.isAsyncEncryptionAvailable() :
      safeStorage.isEncryptionAvailable();
    if(!available ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('Encryption unavailable');
    }
  }

  return {
    async load(key) {
      let bytes;
      try {
        bytes = await readFile(file(key));
      } catch(error) {
        if(error.code === 'ENOENT') return;
        throw error;
      }
      await checkEncryption();
      const {result} = await safeStorage.decryptStringAsync(bytes);
      const saved = JSON.parse(result);
      if(saved.key !== key || !saved.device || !saved.access_token) throw new Error('Invalid drive account');
      return saved;
    },
    async save(key, session) {
      await checkEncryption();
      const bytes = await safeStorage.encryptStringAsync(JSON.stringify({key, ...session}));
      await mkdir(directory, {recursive: true});
      const temp = file(key) + '.tmp';
      await writeFile(temp, bytes, {mode: 0o600, flush: true});
      await rename(temp, file(key));
    },
    async remove(key) {
      await rm(file(key), {force: true});
      await rm(file(key) + '.tmp', {force: true});
    }
  };
}

module.exports = {createDriveStorage};
