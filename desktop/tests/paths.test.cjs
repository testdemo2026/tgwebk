const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {assetPath, devUrl} = require('../paths.cjs');

const root = path.resolve('web');
test('serves only assets under the app origin and resource root', () => {
  assert.equal(assetPath(root, 'tweb://app/'), path.join(root, 'index.html'));
  assert.equal(assetPath(root, 'tweb://app/assets/icon.svg?v=1'), path.join(root, 'assets/icon.svg'));
  for(const url of ['tweb://evil/index.html', 'tweb://app:99/', 'tweb://user@app/', 'tweb://app/%2e%2e%2fsecret', 'tweb://app/..%5csecret', 'tweb://app/%00', 'tweb://app/%ff']) {
    assert.equal(assetPath(root, url), undefined, url);
  }
});
test('development cannot load a remote site with desktop privileges', () => {
  assert.equal(devUrl('http://localhost:9101/'), 'http://localhost:9101/');
  for(const url of ['https://example.com', 'http://example.com', 'file:///index.html', 'http://user@localhost:9101/']) {
    assert.throws(() => devUrl(url));
  }
});
