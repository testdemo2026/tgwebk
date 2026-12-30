const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {mkdtempSync, rmSync, readFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {randomUUID} = require('node:crypto');

test('Electron restarts resume 512 KiB download and 5 MiB OSS checkpoints, deduplicate and re-upload on explicit request', {skip: process.platform !== 'win32'}, () => {
  const directory = mkdtempSync(join(tmpdir(), 'guangya-transfer-'));
  const key = randomUUID();
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    for(const phase of ['download', 'upload', 'resume']) {
      const child = spawnSync(require('electron'), [join(__dirname, 'transfers.electron.cjs'), directory, key, phase],
        {env, encoding: 'utf8', timeout: 30000, windowsHide: true});
      assert.equal(child.status, 0, phase + ': ' + child.stderr + child.stdout);
      assert.ok(!readFileSync(join(directory, 'transfers.sqlite')).includes('private-test-secret'));
    }
  } finally {
    rmSync(directory, {recursive: true, force: true, maxRetries: 3});
  }
});
