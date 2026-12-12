const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {statSync} = require('node:fs');
const {savedMedia, downloadPath, downloadFolders, alreadyDownloaded} = require('../storage.cjs');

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

test('checks for same stem and size in the default download directory', async() => {
  const root = path.join(__dirname, 'fixtures');
  const size = statSync(path.join(root, 'stream.mp4')).size;
  assert.equal(await alreadyDownloaded(root, 'Stream.mov', size), true);
  assert.equal(await alreadyDownloaded(root, 'Stream.mov', size + 1), false);
  assert.equal(await alreadyDownloaded(root, 'new.mp4', size), false);
});

test('only opens regular media matching the recorded folder, filename and size', () => {
  const root = path.join(__dirname, 'fixtures');
  const video = path.join(root, 'stream.mp4');
  const size = statSync(video).size;
  assert.equal(savedMedia(root, 'stream.mp4', size, true), video);
  assert.equal(savedMedia(root, 'stream.mp4', size + 1, false), undefined);
  assert.equal(savedMedia(root, '../fixtures/stream.mp4', size, true), undefined);
  assert.equal(savedMedia(__dirname, path.basename(__filename), statSync(__filename).size, true), undefined);
});

test('folder grants require confirmation, cover direct files only and expire on exit', async() => {
  const folders = downloadFolders();
  const folder = {filePath: path.resolve('test-output'), isDirectory: true};
  const file = {filePath: path.join(folder.filePath, 'video.mp4'), isDirectory: false};
  const refuse = async() => false;
  assert.equal(await folders.request(folder, refuse), false);
  assert.equal(folders.allows(file), false);
  let prompts = 0;
  const confirm = async() => {
    ++prompts;
    return true;
  };
  assert.equal(await folders.request(file, confirm), false);
  await Promise.all([folders.request(folder, confirm), folders.request(folder, confirm)]);
  assert.equal(prompts, 1);
  assert.equal(folders.selected('test-output'), folder.filePath);
  assert.equal(folders.selected('other'), undefined);
  assert.equal(downloadFolders().selected('test-output'), undefined);
  assert.equal(folders.allows(folder), true);
  assert.equal(folders.allows(file), true);
  assert.equal(folders.allows({...file, isDirectory: true}), false);
  assert.equal(folders.allows({...file, filePath: path.resolve('test-output-2', 'video.mp4')}), false);
  assert.equal(downloadFolders().allows(file), false);
});
