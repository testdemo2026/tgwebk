const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');

function runElectron(phases) {
  const directory = mkdtempSync(path.join(tmpdir(), 'tgwebk-drive-'));
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const key = randomUUID();
  try {
    for(const phase of phases) {
      const result = spawnSync(require('electron'), [
        path.join(__dirname, 'driveStorage.electron.cjs'), directory, key, phase
      ], {env, encoding: 'utf8', windowsHide: true, timeout: 20000});
      assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    }
  } finally {
    rmSync(directory, {recursive: true, force: true, maxRetries: 3});
  }
}

test('Windows safeStorage restores a drive login across Electron restarts', {skip: process.platform !== 'win32'}, () => {
  runElectron(['save', 'restore']);
});

test('Electron plays and seeks a drive video on the app protocol', {skip: process.platform !== 'win32'}, () => {
  runElectron(['media']);
});
