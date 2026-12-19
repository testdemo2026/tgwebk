// OSS multipart upload from DDSRem-Dev/guangyaclient. See LICENSE.
const {createHash, createHmac} = require('node:crypto');
const {setTimeout: wait} = require('node:timers/promises');

const md5 = (bytes) => createHash('md5').update(bytes).digest('base64');
const partSize = 5 * 1024 * 1024;

async function oss(request, token, method, query, body, type = 'application/octet-stream') {
  const {creds, fullEndPoint, objectPath, bucketName} = token;
  const url = new URL(fullEndPoint + '/' + objectPath);
  if(url.protocol !== 'https:') throw new Error('Invalid upload endpoint');
  const suffix = Object.keys(query).sort().map((key) => query[key] ? key + '=' + query[key] : key).join('&');
  url.search = new URLSearchParams(query).toString();
  const date = new Date().toUTCString();
  const digest = body ? md5(body) : '';
  const resource = '/' + bucketName + '/' + objectPath + (suffix ? '?' + suffix : '');
  const canonical = [
    method, digest, type, date, 'x-oss-date:' + date,
    'x-oss-security-token:' + creds.sessionToken.trim(), resource
  ].join('\n');
  const signature = createHmac('sha1', creds.secretAccessKey).update(canonical).digest('base64');
  const response = await request(url, {
    method, body, redirect: 'error', signal: AbortSignal.timeout(120000),
    headers: {
      authorization: 'OSS ' + creds.accessKeyID + ':' + signature,
      'x-oss-date': date, 'x-oss-security-token': creds.sessionToken, 'content-type': type,
      ...(digest && {'content-md5': digest})
    }
  });
  const xml = await response.text();
  if(!response.ok || xml.includes('<Error>')) throw Object.assign(new Error('OSS upload failed'), {stale: /<Code>(SecurityTokenExpired|InvalidAccessKeyId|NoSuchUpload|InvalidSecurityToken|ExpiredToken)<\/Code>/.test(xml)});
  return {xml, etag: response.headers.get('etag')?.replaceAll('"', '')};
}

async function upload(api, state, {name, size, parentId, gcid, offset}, bytes, request, fail, checkpoint, confirmed, direct = false) {
  if(!offset && (!checkpoint || !state)) {
    if(!name || !Number.isSafeInteger(size) || size <= 0 || size > 10000 * partSize) fail('Invalid');
    const small = size < 1024 * 1024;
    if(small && bytes?.length !== size || !small && !direct && !/^[A-F0-9]{40}$/.test(gcid)) fail('Invalid');
    const token = await api('get_res_center_token', {
      capacity: 2, name, parentId, res: {fileSize: size, ...(small && {md5: md5(bytes)})}
    });
    if(!token.taskId) fail();
    state = {token, size, received: 0, parts: []};
    if(small) {
      if(token.creds) await oss(request, token, 'PUT', {}, bytes);
    } else if(direct || !(await api('check_can_flash_upload', {taskId: token.taskId, gcid})).canFlashUpload) {
      const {xml} = await oss(request, token, 'POST', {uploads: ''});
      state.uploadId = xml.match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
      if(!state.uploadId) fail();
    }
  }
  const {token, parts, uploadId} = state || {};
  if(checkpoint && !state.received) {
    await checkpoint(state);
  }
  if(state?.verifying) return verify();
  if(!state || state.received !== offset || state.size !== size) fail('Invalid');
  if(uploadId && offset < size) {
    if(bytes?.length !== Math.min(partSize, size - offset)) fail('Invalid');
    const partNumber = String(parts.length + 1);
    const {etag} = await oss(request, token, 'PUT', {partNumber, uploadId}, bytes);
    if(!etag || /[<>&]/.test(etag)) fail();
    parts.push('<Part><PartNumber>' + partNumber + '</PartNumber><ETag>"' + etag + '"</ETag></Part>');
    state.received += bytes.length;
    await checkpoint?.(state);
    if(state.received < size) return state;
  }
  if(uploadId) {
    const xml = '<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>' + parts.join('') + '</CompleteMultipartUpload>';
    await oss(request, token, 'POST', {uploadId}, Buffer.from(xml), 'application/xml');
  }
  state.verifying = true;
  await checkpoint?.(state);
  return verify();

  async function verify() {
    for(let attempt = 0; ; ++attempt) {
      try {
        const info = await api('file/get_info_by_task_id', {taskId: token.taskId});
        const fileId = info.fileId || info.fileInfo?.fileId;
        if(fileId) {
          confirmed?.(String(fileId));
          return;
        }
        fail('Pending');
      } catch(error) {
        if(error.reason !== 'Pending' || attempt === 3) throw error;
        await wait(2000);
      }
    }
  }
}

async function abortMultipart(request, state) {
  if(state?.uploadId && !state.verifying) {
    await oss(request, state.token, 'DELETE', {uploadId: state.uploadId});
  }
}

module.exports = {upload, partSize, abortMultipart};
