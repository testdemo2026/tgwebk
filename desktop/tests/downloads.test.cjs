const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {downloadPath} = require('../storage.cjs');

test('download names cannot escape Downloads or use Windows device names', () => {
  const root = path.resolve('Downloads');
  for(const name of ['../../secret.txt', 'C:\\Users\\x\\file.txt', 'CON.txt', 'nul', '..', 'a:b?.txt', 'abc. ', '']) {
    const file = downloadPath(root, name);
    assert.equal(path.dirname(file), root);
    assert.doesNotMatch(path.basename(file), /^(con|nul|prn|aux)(\.|$)/i);
    assert.doesNotMatch(path.basename(file), /[<>:"|?*]/);
  }
});

test('simultaneous downloads reserve names without overwriting, including casing', () => {
  const root = path.resolve('Downloads');
  const first = downloadPath(root, 'report.txt');
  const reserved = new Set([first.toLowerCase()]);
  assert.equal(path.basename(downloadPath(root, 'REPORT.txt', reserved)), 'REPORT (1).txt');
});
