const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const configureWindowClose = require('../windowLifecycle.cjs');

test('explicit close can confirm leaving a page with playing media', () => {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  let prompts = 0;
  let allowed = 0;
  configureWindowClose(window, {showMessageBoxSync: () => { ++prompts; return 0; }});
  const event = {preventDefault: () => ++allowed};
  window.webContents.emit('will-prevent-unload', event);
  assert.equal(prompts, 0);
  window.emit('close');
  window.webContents.emit('will-prevent-unload', event);
  assert.equal(prompts, 1);
  assert.equal(allowed, 1);
});

test('cancel keeps the window open and does not bypass future page protections', () => {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  let prompts = 0;
  configureWindowClose(window, {showMessageBoxSync: () => { ++prompts; return 1; }});
  const event = {preventDefault: () => assert.fail('unload should stay prevented')};
  window.emit('close');
  window.webContents.emit('will-prevent-unload', event);
  window.webContents.emit('will-prevent-unload', event);
  assert.equal(prompts, 1);
});
