const {test} = require('node:test');
const assert = require('node:assert/strict');

test('only native desktop media streams use the ServiceWorker HTTP namespace', async() => {
  const {mediaUrl} = await import('../mediaUrl.ts');
  assert.equal(mediaUrl('stream/%7B%22id%22:1%7D?_crbug1250841', 'tweb://app/'), 'https://tweb-media.invalid/stream/%7B%22id%22:1%7D?_crbug1250841');
  for(const url of ['blob:tweb://app/id', 'https://example.com/stream/id', 'hls/id', 'assets/file.mp4', '']) {
    assert.equal(mediaUrl(url, 'tweb://app/'), url);
  }
  assert.equal(mediaUrl('stream/id', 'http://localhost:9101/'), 'stream/id');
});
