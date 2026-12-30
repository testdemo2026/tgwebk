const asar = require('@electron/asar');
const assert = require('node:assert/strict');

const [, , file, version] = process.argv;
const entries = new Set(asar.listPackage(file).map((name) => name.replaceAll('\\', '/').replace(/^\//, '')));
for(const path of entries) {
  assert.doesNotMatch(path, /(^|\/)(\.{1,2}|\.env[^/]*|__desktop_regression__|Login|Data|Cache|Transfers|Downloads|TWeb Desktop Data|Logs)(\/|$)|\.(map|log|dmp|session|sqlite)$/i,
    'Remove private or development files from app.asar before packaging. Found ' + path);
}
for(const path of ['web/index.html', 'main.cjs', 'drive/LICENSE', 'package.json']) {
  assert.ok(entries.has(path), 'Missing app.asar entry ' + path);
}
assert.equal(JSON.parse(asar.extractFile(file, 'package.json')).version, version);
console.log('Verified', entries.size, 'app.asar entries for', version);
