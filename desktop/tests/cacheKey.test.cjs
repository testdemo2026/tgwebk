const {test} = require('node:test');
const assert = require('node:assert/strict');

test('maps only desktop cache keys and retains paths, query, and Vary headers', async() => {
  const {cacheKey} = await import('../cacheKey.ts');
  assert.equal(cacheKey('/backgrounds/theme?blur', 'tweb://app/'), 'https://tweb-cache.invalid/backgrounds/theme?blur');
  const input = new Request('tweb://app/asset.js?version=1', {headers: {'Accept-Language': 'zh'}});
  const mapped = cacheKey(input);
  assert.equal(mapped.url, 'https://tweb-cache.invalid/asset.js?version=1');
  assert.equal(mapped.headers.get('Accept-Language'), 'zh');
  const remote = new Request('https://example.com/file');
  assert.equal(cacheKey(remote), remote);
  assert.equal(cacheKey('/asset', 'http://localhost:9101/'), '/asset');
});
