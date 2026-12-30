const {fingerprint} = require('./transferFingerprint.cjs');
const {open, statfs, stat, rm} = require('node:fs/promises');
const {isSafeHttps} = require('./media.cjs');

const block = 4 * 1024 * 1024;
const reject = reason => { throw Object.assign(new Error(reason), {reason}); };

async function describe(api, id) {
  const result = await api('file/get_file_detail', {fileId: id});
  const item = result.fileInfo || result;
  const md5 = /^[a-f0-9]{32}$/i.test(item.md5) ? item.md5.toLowerCase() : '';
  const gcid = /^[a-f0-9]{40}$/i.test(item.gcid) ? item.gcid.toLowerCase() : '';
  const size = Number(item.fileSize ?? item.totalSize);
  if(!Number.isSafeInteger(size) || size <= 0) reject('Size');
  const video = item.videoInfo || {};
  return {id, size, md5, gcid, updated: item.utime, duration: Number(item.duration ?? video.duration) || 0,
    width: Number(item.width ?? video.width) || 0, height: Number(item.height ?? video.height) || 0};
}

async function verify(path, file, signal) {
  const digest = await fingerprint(path, file.size, {md5: !!file.md5, signal});
  if((await stat(path)).size !== file.size || file.md5 && digest.md5 !== file.md5 ||
    file.gcid && digest.gcid.toLowerCase() !== file.gcid) reject('Checksum');
  return digest.hash;
}

async function fetchRange(request, address, start, end, signal) {
  let url = new URL(address);
  for(let i = 0; i < 5; i++) {
    if(!isSafeHttps(url)) reject('Address');
    const response = await request(url.href, {
      signal, redirect: 'manual', credentials: 'omit',
      headers: {range: 'bytes=' + start + '-' + end, 'accept-encoding': 'identity'}
    });
    if([200, 206].includes(response.status)) return response;
    await response.body?.cancel();
    if(![301, 302, 303, 307, 308].includes(response.status)) reject('Download');
    url = new URL(response.headers.get('location'), url);
  }
  reject('Address');
}

// Only a contiguous, flushed prefix is ever exposed to the upload worker.
async function download(path, job, api, request, signal, save, limit, resume, report) {
  const {file} = job;
  let offset = Math.min(resume, (await stat(path).catch(() => null))?.size || 0);
  if(!file.md5 && !file.gcid && offset < file.size) offset = 0;
  if(job.uploaded > offset) reject('Restart');
  const disk = await statfs(require('node:path').dirname(path));
  if(disk.bavail * disk.bsize < file.size - offset) reject('Space');
  const handle = await open(path, offset ? 'r+' : 'w');
  let address, ahead;
  // Prefetch just one range. Even if the next response arrives first, only
  // the foreground writer can move the persistent boundary.
  function prefetch(from) {
    const to = Math.min(file.size, from + block) - 1;
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(45000)]);
    const promise = fetchRange(request, address, from, to, combined).then(async response => {
      if(response.status !== 206 || response.headers.get('content-range') !== 'bytes ' + from + '-' + to + '/' + file.size) {
        await response.body?.cancel();
        reject('Range');
      }
      const data = Buffer.alloc(to - from + 1);
      let pos = 0;
      for await (const chunk of response.body) {
        if(pos + chunk.length > data.length) reject('Range');
        data.set(chunk, pos);
        pos += chunk.length;
      }
      if(pos !== data.length) reject('Range');
      return new Response(data, {status: 206, headers: {'content-range': response.headers.get('content-range')}});
    });
    promise.catch(() => {});
    return {controller, promise};
  }
  try {
    await handle.truncate(offset);
    job.offset = offset;
    let failures = 0;
    let next = Date.now();
    while(offset < file.size) {
      signal.throwIfAborted();
      const end = Math.min(file.size, offset + block) - 1;
      const controller = new AbortController();
      let timer;
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), 45000);
      };
      try {
        if(!address) {
          const current = await describe(api, file.id);
          if(current.size !== file.size || current.md5 !== file.md5 || current.gcid !== file.gcid ||
            !file.md5 && !file.gcid && current.updated !== file.updated) reject('Changed');
          const link = await api('/userres/v1/get_res_download_url', {fileId: file.id});
          address = link.signedURL || link.downloadUrl || link.url;
        }
        reset();
        const response = ahead ? await ahead.promise :
          await fetchRange(request, address, offset, end, AbortSignal.any([signal, controller.signal]));
        ahead = undefined;
        const partial = response.status === 206;
        if(partial && response.headers.get('content-range') !== 'bytes ' + offset + '-' + end + '/' + file.size) reject('Range');
        const stop = partial ? end + 1 : file.size;
        if(!partial && offset) {
          // A server ignoring Range must never splice a new stream into a resumed upload.
          reject('Restart');
        }
        if(partial && !limit && stop < file.size) ahead = prefetch(stop);
        let pos = offset;
        for await (const bytes of response.body) {
          clearTimeout(timer);
          signal.throwIfAborted();
          if(pos + bytes.length > stop) reject('Range');
          if(limit > 0) {
            next = Math.max(next, Date.now()) + bytes.length * 1000 / limit;
            await require('node:timers/promises').setTimeout(next - Date.now(), null, {signal});
          }
          const {bytesWritten} = await handle.write(bytes, 0, bytes.length, pos);
          if(bytesWritten !== bytes.length) reject('Storage');
          pos += bytesWritten;
          // Display only. Reads and restarts still use the flushed boundary.
          report(pos);
          if(!partial && pos - offset >= block && pos < stop) {
            await handle.datasync();
            job.offset = offset = pos;
            save();
          }
          reset();
        }
        if(pos !== stop) reject('Download');
        await handle.datasync();
        job.offset = offset = pos;
        save();
        failures = 0;
      } catch(error) {
        report(offset);
        if(error.reason && !['Download', 'Range'].includes(error.reason) || ++failures > 3 || signal.aborted) throw error;
        ahead?.controller.abort();
        ahead = undefined;
        address = undefined;
        await require('node:timers/promises').setTimeout(400 * 2 ** failures, null, {signal});
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }
  } finally {
    ahead?.controller.abort();
    await handle.close();
  }
  try {
    job.sha = await verify(path, file, signal);
  } catch(error) {
    if(error.reason === 'Checksum') {
      job.offset = 0;
      await rm(path, {force: true});
    }
    throw error;
  }
}

module.exports = {download, describe, block, reject};
