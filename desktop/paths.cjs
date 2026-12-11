const path = require('node:path');

function assetPath(root, input) {
  const url = new URL(input);
  if(url.protocol !== 'tweb:' || url.hostname !== 'app' || url.port || url.username || url.password) return;
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch{
    return;
  }
  if(pathname.includes('\\') || pathname.includes('\0')) return;
  const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  const relative = path.relative(root, file);
  if(relative.startsWith('..') || path.isAbsolute(relative)) return;
  return file;
}

function devUrl(input) {
  const url = new URL(input);
  if(url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Desktop development requires a local HTTP preview URL');
  }
  return url.href;
}

module.exports = {assetPath, devUrl};
