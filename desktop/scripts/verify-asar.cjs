const asar = require('@electron/asar');
const assert = require('node:assert/strict');

const [, , file, version] = process.argv;
const entries = new Set(asar.listPackage(file).map((name) => name.replaceAll('\\', '/').replace(/^\//, '')));
for(const path of entries) {
  assert.ok(!/(^|\/)(\.{1,2}|\.env[^/]*|__desktop_regression__|Login|Data|Cache|Transfers|Downloads|TWeb Desktop Data|Logs|dev-data)(\/|$)|\.(map|log|dmp|session|sqlite.*|pfx|p12|pem|key|jks|keystore)$/i.test(path),
    'Remove private or development files from app.asar before packaging.');
}
for(const path of ['web/index.html', 'main.cjs', 'drive/LICENSE', 'package.json']) {
  assert.ok(entries.has(path), 'Missing app.asar entry ' + path);
}
assert.equal(JSON.parse(asar.extractFile(file, 'package.json')).version, version);
console.log('Verified', entries.size, 'app.asar entries for', version);
