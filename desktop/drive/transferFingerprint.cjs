const {createHash} = require('node:crypto');
const {createReadStream} = require('node:fs');

async function fingerprint(path, size, options = {}) {
  const block = size <= 0x8000000 ? 262144 : size <= 0x10000000 ? 524288 : size <= 0x20000000 ? 1048576 : 2097152;
  const gcid = createHash('sha1');
  const md5 = options.md5 && createHash('md5');
  const sha = createHash('sha256');
  let rest = Buffer.alloc(0);
  for await (const bytes of createReadStream(path, {highWaterMark: block, signal: options.signal})) {
    sha.update(bytes);
    if(md5) md5.update(bytes);
    const data = rest.length ? Buffer.concat([rest, bytes]) : bytes;
    if(data.length >= block) gcid.update(createHash('sha1').update(data.subarray(0, block)).digest());
    rest = data.length >= block ? data.subarray(block) : data;
  }
  if(rest.length) gcid.update(createHash('sha1').update(rest).digest());
  return {...(md5 && {md5: md5.digest('hex')}), gcid: gcid.digest('hex').toUpperCase(), hash: sha.digest('hex')};
}

module.exports = {fingerprint};
