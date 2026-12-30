// OSS multipart upload from DDSRem-Dev/guangyaclient. See LICENSE.
const {createHash, createHmac} = require('node:crypto');
const {setTimeout: wait} = require('node:timers/promises');

const md5 = (bytes) => createHash('md5').update(bytes).digest('base64');
const partSize = 5 * 1024 * 1024;

async function oss(request, token, method, query, body, type = 'application/octet-stream', signal = AbortSignal.timeout(120000)) {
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
    method, body, redirect: 'error', signal,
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

// Queue reads as well as requests so waiting files don't allocate 5 MiB per slot.
function createPartPool(capacity) {
  const waiting = [];
  return async work => {
    if(capacity) capacity--;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      return await work();
    } finally {
      if(waiting.length) waiting.shift()();
      else capacity++;
    }
  };
}

async function uploadParts(state, offset, bytes, request, fail, checkpoint, window) {
  const {token, parts, uploadId, size} = state;
  const width = window?.width || 1;
  const first = parts.length + 1;
  const pending = new Map();
  const completed = new Map();
  let next = 0, cursor = 0, failure;
  async function put(index) {
    const position = offset + index * partSize;
    const data = index ? await window.read(position) : bytes;
    if(data?.length !== Math.min(partSize, size - position)) fail('Invalid');
    const partNumber = String(first + index);
    // Start timing only after acquiring the pool slot and reading from disk.
    const budget = width === 1 ? 120000 : state.partTimeMs ?
      Math.min(120000, Math.max(15000, 4 * state.partTimeMs + 2000)) : 30000;
    const started = performance.now();
    const watch = budget < 120000 ? window.watch?.(budget) : undefined;
    const signal = watch?.signal ?? AbortSignal.timeout(budget);
    const send = signal => oss(request, token, 'PUT', {partNumber, uploadId}, data, undefined, signal);
    let response;
    try {
      try {
        response = await send(signal);
      } finally {
        watch?.finish();
      }
    } catch(error) {
      // Only replay a timed-out PUT after it has settled. Retain the same slot,
      // bytes and part number so later receipts can still be committed in order.
      if(!signal.aborted || budget >= 120000 || failure || !window.active()) throw error;
      response = await send(AbortSignal.timeout(120000));
    }
    const {etag} = response;
    if(!etag || /[<>&]/.test(etag)) fail();
    return {partNumber, etag, length: data.length, elapsed: Math.ceil(performance.now() - started)};
  }
  function fill() {
    // Bound the distance past a hole so a retry cannot replay a whole file.
    while(!failure && pending.size < width && next - cursor < 3 * width &&
      (!next || (width > 1 && window.ready(offset + next * partSize)))) {
      const index = next++;
      const task = width > 1 ? window.run(() => put(index)) : put(index);
      pending.set(index, task.then(value => ({index, value}), error => {
        failure ||= error;
        return {index};
      }));
    }
  }
  try {
    fill();
    while(pending.size) {
      const {index, value} = await Promise.race(pending.values());
      pending.delete(index);
      if(value) completed.set(index, value);
      const before = cursor;
      while(completed.has(cursor)) {
        const {partNumber, etag, length, elapsed} = completed.get(cursor);
        completed.delete(cursor++);
        if(width > 1 && length === partSize) {
          state.partTimeMs = Math.round(((state.partTimeMs || elapsed) * 3 + elapsed) / 4);
        }
        parts.push('<Part><PartNumber>' + partNumber + '</PartNumber><ETag>"' + etag + '"</ETag></Part>');
        state.received += length;
      }
      window?.onAhead?.(completed.size);
      fill();
      if(cursor !== before) await checkpoint?.(state);
    }
    if(failure) throw failure;
  } finally {
    // Keep the job lock until any already-issued requests have settled.
    await Promise.all(pending.values());
  }
}

async function upload(api, state, {name, size, parentId, gcid, offset}, bytes, request, fail, checkpoint, confirmed, direct = false, window) {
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
    await uploadParts(state, offset, bytes, request, fail, checkpoint, window);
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

module.exports = {upload, partSize, abortMultipart, createPartPool};
