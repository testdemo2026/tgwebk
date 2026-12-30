const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createBridge, middleware} = require('../drive/bridge.cjs');
const {partSize} = require('../drive/upload.cjs');

async function login(handle, storage) {
  const key = randomUUID();
  const bridge = createBridge(async(url, options) => {
    const path = new URL(url).pathname;
    const fixture = {
      '/v1/shield/captcha/init': {captcha_token: 'challenge'},
      '/v1/auth/verification': {verification_id: 'verification'},
      '/v1/auth/verification/verify': {verification_token: 'verified'},
      '/v1/auth/signin': {access_token: 'first', refresh_token: 'refresh'},
      '/v1/auth/token': {access_token: 'second'}
    }[path];
    if(fixture) return Response.json(fixture);
    return handle(new URL(url), options);
  }, storage);
  const call = (args, bytes) => bridge(key, args, bytes);
  assert.deepEqual(await call({op: 'send', phone: '+86 13800138000'}), {});
  assert.deepEqual(await call({op: 'login', code: '123456'}), {signedIn: true});
  assert.deepEqual(await bridge(randomUUID(), {op: 'status'}), {signedIn: false});
  return call;
}

test('persists SMS login per account, rotates grants and keeps them across transient failures', async() => {
  const records = new Map();
  const storage = {load: (id) => records.get(id), save: (id, value) => records.set(id, value), remove: (id) => records.delete(id)};
  await login(undefined, storage);
  const [key, saved] = records.entries().next().value;
  assert.deepEqual(Object.keys(saved).sort(), ['access_token', 'device', 'expiresAt', 'refresh_token']);
  const expired = () => new Response(null, {status: 401});
  const afterRestart = createBridge(async(url, {headers}) => {
    if(url.endsWith('/auth/token')) throw new Error('offline');
    assert.equal(headers.did, saved.device);
    return expired();
  }, storage);
  assert.deepEqual(await afterRestart(key, {op: 'status'}), {signedIn: true});
  assert.deepEqual(await afterRestart(randomUUID(), {op: 'status'}), {signedIn: false});
  assert.deepEqual(await afterRestart(key, {op: 'files'}), {error: 'Failed'});
  assert.equal(records.get(key), saved);
  const online = createBridge(async(url, {headers}) => {
    if(url.endsWith('/auth/token')) return Response.json({access_token: 'rotated', refresh_token: 'new'});
    if(headers.authorization === 'Bearer rotated') return Response.json({data: {}});
    return expired();
  }, storage);
  assert.deepEqual(await online(key, {op: 'files'}), {items: []});
  assert.equal(records.get(key).refresh_token, 'new');
  const revoked = createBridge(async(url) => url.endsWith('/auth/token') ?
    Response.json({error: 'invalid_grant'}, {status: 400}) : expired(), storage);
  assert.deepEqual(await revoked(key, {op: 'files'}), {error: 'Expired'});
  assert.equal(records.size, 0);
});

test('a damaged encrypted file can be forgotten without opening it', async() => {
  let damaged = true;
  const invoke = createBridge(undefined, {
    load() {
      if(damaged) throw new Error('decryption failed');
    },
    remove() {
      damaged = false;
    }
  });
  const key = randomUUID();
  assert.deepEqual(await invoke(key, {op: 'status'}), {error: 'Storage'});
  assert.deepEqual(await invoke(key, {op: 'logout'}), {});
  assert.deepEqual(await invoke(key, {op: 'status'}), {signedIn: false});
});

test('refreshes once, maps files, separates the recycle bin and signs out', async() => {
  const bodies = [];
  const call = await login(async(url, {headers, body}) => {
    if(headers.authorization === 'Bearer first') return new Response('', {status: 401});
    assert.equal(headers.authorization, 'Bearer second');
    assert.equal(url.pathname, '/userres/v1/file/get_file_list');
    bodies.push(JSON.parse(body));
    return Response.json({data: {list: [{fileName: 'Folder', fileId: '12345', resType: 2}]}});
  });
  assert.equal((await call({op: 'files', parentId: '123', page: 1})).items[0].folder, true);
  await call({op: 'trash'});
  assert.equal(bodies[0].parentId, '123');
  assert.equal(bodies[0].page, 1);
  assert.equal(bodies[1].dirType, 4);
  await call({op: 'logout'});
  assert.deepEqual(await call({op: 'files'}), {error: 'Expired'});
});

test('recent accepts a cursor-only final page without losing earlier batches or following a stale cursor', async() => {
  const cursor = '1900000000000000001';
  const page = {total: 1, cursor, hasMore: true, list: [{
    actionType: 3, collectionId: 'group', actionDetails: [
      {fileId: '1', fileName: 'a.mp4'}, {fileId: '2', fileName: 'b.pdf'}
    ]
  }]};
  const call = await login((url, options) => {
    assert.equal(url.pathname, '/userres/v1/get_user_action');
    const requested = JSON.parse(options.body).cursor;
    assert.ok(requested === '' || requested === cursor);
    return Response.json({data: requested ? {total: 1, cursor} : page});
  });
  const first = await call({op: 'recent'});
  assert.equal(first.cursor, cursor);
  assert.equal(first.items[0].recentOp, 'upload');
  assert.deepEqual(first.items[0].recentFiles.map(file => file.name), ['a.mp4', 'b.pdf']);
  assert.deepEqual(await call({op: 'recent', cursor: first.cursor}), {items: [], cursor: undefined});
});

test('recent opens an empty first page but still reports malformed lists', async() => {
  let data = {total: 1, cursor: '1900000000000000001'};
  const call = await login(() => Response.json({data}));
  assert.deepEqual(await call({op: 'recent'}), {items: [], cursor: undefined});
  for(data of [{total: 1}, {list: {}, cursor: '1'}, {hasMore: true, cursor: '1'}, []]) {
    assert.deepEqual(await call({op: 'recent'}), {error: 'InvalidList'});
  }
});

test('opens an empty share folder even when list and total are omitted, preserving long IDs', async() => {
  const call = await login(async(_, {body}) => {
    const {parentId} = JSON.parse(body);
    if(!parentId) return new Response('{"code":0,"data":{"list":[{"fileId":9223372036854775807,"fileName":"来自：分享","resType":"2"}]}}');
    assert.equal(parentId, '9223372036854775807');
    return Response.json({code: 0, data: {}});
  });
  const {items: [folder]} = await call({op: 'files'});
  assert.ok(folder.folder);
  assert.deepEqual(await call({op: 'files', parentId: folder.id}), {items: []});
});

test('distinguishes missing entries, partial file lists and actual service errors', async() => {
  const replies = [
    {data: {list: null}},
    {data: {list: [null, {fileId: '1'}, {fileId: '2', fileName: 'movie', fileType: 2}]}},
    {data: {total: 3}},
    {code: 403, msg: 'private detail'}
  ];
  const call = await login(async() => Response.json(replies.shift()));
  const list = () => call({op: 'files', parentId: 'nested'});
  assert.deepEqual(await list(), {items: []});
  const page = await list();
  assert.equal(page.skipped, 2);
  assert.equal(page.items[0].fileType, 2);
  assert.deepEqual(await list(), {error: 'InvalidList'});
  assert.deepEqual(await list(), {error: 'Rejected', providerCode: 403});
});

test('requires interactive verification if the provider requests it', async() => {
  const bridge = createBridge(async() => Response.json({url: 'https://example.org/'}));
  assert.deepEqual(await bridge(randomUUID(), {op: 'send', phone: '+86 13800138000'}), {error: 'Captcha'});
});

test('uploads two ordered parts and checks the final file before reporting completion', async() => {
  const parts = [];
  const call = await login(async(url, {body, headers, method}) => {
    if(url.hostname === 'example.org') {
      assert.match(headers.authorization, /^OSS /);
      if(url.searchParams.has('uploads')) return new Response('<UploadId>upload</UploadId>');
      if(method === 'PUT') {
        parts.push(body.length);
        return new Response('', {headers: {etag: '"part"'}});
      }
      assert.match(body.toString(), /<PartNumber>2<\/PartNumber>/);
      return new Response('<CompleteMultipartUploadResult/>');
    }
    if(url.pathname.endsWith('/get_res_center_token')) return Response.json({data: {
      taskId: 'task', fullEndPoint: 'https://example.org', objectPath: 'object', bucketName: 'bucket',
      creds: {accessKeyID: 'test', secretAccessKey: 'fixture', sessionToken: 'test'}
    }});
    if(url.pathname.endsWith('/check_can_flash_upload')) return Response.json({data: {canFlashUpload: false}});
    assert.ok(url.pathname.endsWith('/get_info_by_task_id'));
    return Response.json({data: {fileId: 'file'}});
  });
  const args = {op: 'upload', size: partSize + 1, name: 'test', gcid: 'A'.repeat(40)};
  assert.deepEqual(await call({...args, offset: 0}, Buffer.alloc(partSize)), {done: false});
  assert.deepEqual(await call({...args, offset: 3}, Buffer.alloc(1)), {error: 'Invalid'});
  assert.deepEqual(await call({...args, offset: partSize}, Buffer.alloc(1)), {done: true});
  assert.deepEqual(parts, [partSize, 1]);
});

test('yt-dlp uploads are bound to a drive owner and keep independent multipart cursors', async() => {
  const events = [];
  const call = await login(async(url, {method, body}) => {
    if(url.pathname === '/v1/user/me') return Response.json({sub: 'owner'});
    if(url.pathname.endsWith('/get_res_center_token')) {
      const {name} = JSON.parse(body);
      return Response.json({data: {
        taskId: name, fullEndPoint: 'https://example.org', objectPath: name, bucketName: 'bucket',
        creds: {accessKeyID: 'test', secretAccessKey: 'fixture', sessionToken: 'test'}
      }});
    }
    if(url.pathname.endsWith('/get_info_by_task_id')) return Response.json({data: {fileId: 'file'}});
    assert.equal(url.hostname, 'example.org');
    if(url.searchParams.has('uploads')) return new Response('<UploadId>upload</UploadId>');
    events.push([url.pathname, method]);
    return new Response('', {headers: {etag: '"part"'}});
  });
  const args = {op: 'ytDlpUpload', owner: 'owner', id: 'one', name: 'one', parentId: 'root', size: partSize + 1, offset: 0};
  assert.deepEqual(await call({op: args.op}), {owner: 'owner'});
  assert.deepEqual(await call({...args, owner: 'other'}), {error: 'AccountChanged'});
  assert.deepEqual(await call(args, Buffer.alloc(partSize)), {done: false});
  assert.deepEqual(await call({...args, id: 'two', name: 'two'}, Buffer.alloc(partSize)), {done: false});
  await call({...args, id: 'two', control: 'cancel'});
  assert.deepEqual(await call({...args, offset: partSize}, Buffer.alloc(1)), {done: true});
  assert.deepEqual(events, [['/one', 'PUT'], ['/two', 'PUT'], ['/two', 'DELETE'], ['/one', 'PUT'], ['/one', 'POST']]);
});

test('saves all top-level items from a share in the selected folder', async() => {
  const call = await login(async(url, {body}) => {
    const args = JSON.parse(body);
    if(url.pathname.endsWith('/get_share_access_token')) {
      assert.deepEqual(args, {shareId: 'demo', code: 'ABCD'});
      return Response.json({data: {accessToken: 'test'}});
    }
    if(url.pathname.endsWith('/get_share_page_files_list')) {
      assert.equal(args.parentId, '');
      return Response.json({data: {list: [{fileId: '123', fileName: 'example.txt'}]}});
    }
    assert.ok(url.pathname.endsWith('/restore_share'));
    assert.deepEqual(args, {fileIds: ['123'], accessToken: 'test', parentId: '456'});
    return Response.json({code: 0});
  });
  assert.deepEqual(await call({op: 'import', url: 'https://www.guangyapan.com/s/demo?shareCode=ABCD', parentId: '456'}), {});
});

test('QR login waits for confirmation, then loads shares and paginates tasks by cursor', async() => {
  let polls = 0;
  const invoke = createBridge(async(url, {body}) => {
    const args = JSON.parse(body);
    switch(new URL(url).pathname) {
      case '/v1/auth/device/code':
        return Response.json({device_code: 'private', short_uri_complete: 'https://example.org', interval: 2});
      case '/v1/auth/token':
        assert.equal(args.device_code, 'private');
        if(!polls++) return Response.json({error: 'authorization_pending'}, {status: 400});
        return Response.json({access_token: 'test'});
      case '/userres/v1/get_share_list':
        return Response.json({data: {}});
      case '/cloudcollection/v1/list_task':
        assert.equal(args.cursor, 'next');
        assert.deepEqual(args.status, [2]);
        return Response.json({data: {list: [{fileName: 'done', status: 2}]}});
      default: throw new Error('Unexpected endpoint');
    }
  });
  const key = randomUUID();
  assert.deepEqual(await invoke(key, {op: 'qrStart'}), {url: 'https://example.org', interval: 2});
  assert.deepEqual(await invoke(key, {op: 'qrPoll'}), {interval: 2});
  assert.deepEqual(await invoke(key, {op: 'qrPoll'}), {signedIn: true});
  assert.deepEqual(await invoke(key, {op: 'shares'}), {items: []});
  assert.equal((await invoke(key, {op: 'tasks', cursor: 'next', completed: true})).items[0].name, 'done');
});

test('local transport accepts same-origin requests only', async() => {
  const handle = middleware();
  const headers = {
    host: 'localhost:8080', origin: 'http://localhost:8080', 'sec-fetch-site': 'same-origin',
    'x-drive-session': randomUUID(), 'x-drive-action': 'json'
  };
  const request = {
    method: 'POST', url: '/_guangya', socket: {remoteAddress: '127.0.0.1'}, headers,
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"op":"status"}'); }
  };
  let status, body;
  const response = {writeHead(code) { status = code; return this; }, end(data) { body = data; }};
  await handle(request, response);
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(body), {signedIn: false});
  headers.origin = 'https://example.org';
  await handle(request, response);
  assert.equal(status, 403);
});

test('keeps vault access separate, streams byte ranges and invalidates media on lock', async() => {
  const key = randomUUID();
  const urls = [];
  const bridge = createBridge(async(url, init) => {
    if(url instanceof URL) {
      urls.push(url);
      assert.equal(init.headers.authorization, undefined);
      assert.equal(init.headers.range, 'bytes=10-12');
      return new Response('abc', {status: 206, headers: {'content-range': 'bytes 10-12/15', 'content-type': 'text/html'}});
    }
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    const token = init.headers['X-SafeBox-Token'];
    if(path.endsWith('/get_safe_box_access_token')) {
      assert.equal(token, undefined);
      assert.match(body.password, /^[a-f0-9]{32}$/);
      return Response.json({data: {access_token: 'fixture-private'}});
    }
    if(path.endsWith('/lock_safe_box')) {
      assert.equal(token, undefined);
      return Response.json({});
    }
    if(path.endsWith('/get_file_list') && !body.parentId) {
      assert.equal(token, undefined);
      return Response.json({data: {list: [{fileId: 'vault', dirType: 20, fileName: 'hidden'}]}});
    }
    assert.equal(token, 'fixture-private');
    if(path.endsWith('/get_info_by_file_id')) {
      assert.equal(body.fileId, 'safebox');
      return Response.json({data: {fileId: 'root'}});
    }
    if(path.endsWith('/move_file')) {
      assert.equal(body.parentId, body.fileIds[0] === 'outside' ? 'root' : '');
      return Response.json({data: {taskId: 'moved'}});
    }
    if(path.endsWith('/get_file_list')) {
      assert.equal(body.parentId, 'root');
      return Response.json({data: {list: [{fileId: 'movie', fileName: '1.mp4', thumbnail: 'https://cdn.example/thumb?a=1'}]}});
    }
    if(path.endsWith('/get_file_detail')) {
      return Response.json({data: {
        fileInfo: {gcid: 'original'}, videoResource: [{gcid: 'preferred', info: {defaultResolution: true}}]
      }});
    }
    assert.ok(path.endsWith('/get_vod_download_url'));
    assert.deepEqual(body, {fileId: 'movie', gcid: 'preferred'});
    return Response.json({data: {signedURL: 'https://cdn.example/movie'}});
  }, {load: async() => ({access_token: 'fixture'})});
  const call = (args) => bridge(key, args);
  assert.equal((await call({op: 'vault'})).error, 'Locked');
  const {ref, root} = await call({op: 'unlock', password: 'example'});
  assert.equal(root, 'root');
  assert.notEqual(ref, 'fixture-private');
  assert.deepEqual((await call({op: 'status'})).unlocked, {ref, root});
  const restarted = createBridge(fetch, {load: async() => ({access_token: 'fixture'})});
  assert.equal((await restarted(key, {op: 'status'})).unlocked, undefined);
  assert.equal((await restarted(key, {op: 'vault', vault: ref})).error, 'Locked');
  assert.equal((await bridge(randomUUID(), {op: 'status'})).unlocked, undefined);
  assert.equal((await call({op: 'files'})).items.length, 0);
  assert.equal((await call({op: 'delete', vault: ref, id: 'movie'})).error, 'Invalid');
  for(const [op, id] of [['moveIn', 'outside'], ['moveOut', 'inside']]) {
    assert.equal((await call({op, id, vault: ref, confirm: true})).taskId, 'moved');
  }
  const {items: [{thumbnail}]} = await call({op: 'vault', vault: ref});
  const {url} = await call({op: 'preview', id: 'movie', kind: 'video', vault: ref});
  assert.equal(urls.length, 0);
  for(const [path, mime] of [[thumbnail, 'image/jpeg'], [url, 'video/mp4']]) {
    assert.match(path, /^\/_guangya\/media\/[\da-f-]+$/);
    const response = await bridge.media(path, 'bytes=10-12');
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 10-12/15');
    assert.equal(response.headers.get('content-type'), mime);
    assert.equal(await response.text(), 'abc');
  }
  assert.equal(urls[0].searchParams.get('w'), '192');
  await call({op: 'lock', ref});
  assert.equal((await call({op: 'vault', vault: ref})).error, 'Locked');
  assert.equal((await bridge.media(url)).status, 404);
  assert.equal((await bridge.media(thumbnail)).status, 404);
});

test('scopes filters to the current directory and returns new folder IDs for uploads', async() => {
  const calls = [];
  const call = await login(async(url, {body}) => {
    calls.push([url.pathname, JSON.parse(body)]);
    return Response.json({data: {fileId: 321}});
  });
  await call({op: 'files', category: 8});
  assert.deepEqual(calls[0][1].fileTypes, [8]);
  assert.equal(calls[0][1].parentId, '*');
  await call({op: 'files', parentId: 'folder', fileTypes: [1, 2, 1]});
  assert.deepEqual(calls[1][1].fileTypes, [1, 2]);
  assert.equal(calls[1][1].parentId, 'folder');
  assert.equal((await call({op: 'files', fileTypes: [-1]})).error, 'Invalid');
  assert.deepEqual(await call({op: 'mkdir', name: 'child', parentId: 'folder'}), {folderId: '321'});
  assert.deepEqual(calls[2][1], {dirName: 'child', parentId: 'folder', failIfNameExist: true});
});

test('filters files and applies batch operations only after confirmation', async() => {
  const calls = [];
  const call = await login(async(url, {body}) => {
    calls.push([url.pathname, JSON.parse(body)]);
    return Response.json({data: {taskId: 'job'}});
  });
  await call({op: 'files', category: 2, orderBy: 3, sortType: 1});
  assert.deepEqual(calls[0][1], {page: 0, pageSize: 50, parentId: '*', orderBy: 3, sortType: 1,
    fileTypes: [2], resType: 1, needPlayRecord: true});
  assert.deepEqual(await call({op: 'copy', ids: ['1', '2'], parentId: 'dst'}), {taskId: 'job'});
  assert.deepEqual(calls[1][1], {fileIds: ['1', '2'], parentId: 'dst'});
  assert.equal((await call({op: 'clearTrash'})).error, 'Invalid');
  assert.equal(calls.length, 2);
  await call({op: 'clearTrash', confirm: true});
  assert.match(calls[2][0], /clear_recycle_bin$/);
  await call({op: 'taskStatus', id: 'job'});
  assert.deepEqual(calls[3][1], {taskId: 'job'});
});

test('browses a protected share, checks size, saves only selected items and updates settings', async() => {
  const calls = [];
  const call = await login(async(url, {body}) => {
    calls.push(JSON.parse(body));
    const data = {
      get_share_access_token: {accessToken: 'private'},
      get_share_page_files_list: {list: [{fileId: '1', fileName: 'a.txt'}]},
      get_share_files_size: {totalSize: '42'}
    }[url.pathname.split('/').pop()];
    return Response.json({data});
  });
  const {ref, items} = await call({op: 'shared', url: 'https://www.guangyapan.com/s/demo', code: 'code'});
  assert.equal(items[0].name, 'a.txt');
  assert.notEqual(ref, 'private');
  assert.equal(calls[1].page, 1);
  assert.equal((await call({op: 'shareSize', ref, ids: ['1']})).size, 42);
  await call({op: 'restoreShare', ref, ids: ['1'], parentId: 'folder'});
  assert.deepEqual(calls[3], {accessToken: 'private', fileIds: ['1'], parentId: 'folder'});
  await call({op: 'updateShare', id: '1', name: 'Updated', options: {shareType: 2}, code: '1234'});
  assert.equal(calls[4].validateDuration, 604800);
  assert.equal(calls[4].code, '1234');
});

test('parses torrents with multipart form data before submitting a cloud task', async() => {
  const call = await login(async(url, {body, headers}) => {
    assert.match(url.pathname, /resolve_torrent$/);
    assert.equal(headers['content-type'], undefined);
    assert.equal(await body.get('torrent').text(), 'fixture');
    return Response.json({data: {btResInfo: {infoHash: 'abc', name: 'Example'}}});
  });
  const data = await call({op: 'torrent'}, Buffer.from('fixture'));
  assert.equal(data.url, 'magnet:?xt=urn:btih:abc');
  assert.equal(data.name, 'Example');
});

test('normalizes both signed and legacy download fields', async() => {
  for(const field of ['signedURL', 'downloadUrl']) {
    const url = 'https://cdn.example/photo';
    const call = await login(async() => Response.json({data: {[field]: url}}));
    assert.deepEqual(await call({op: 'download', id: '1'}), {url});
    assert.match((await call({op: 'preview', id: '1', kind: 'image'})).url, /^\/_guangya\/media\//);
  }
});

test('follows safe CDN redirects, rewrites HLS playlists and revokes segments on vault lock', async() => {
  const key = randomUUID();
  const bridge = createBridge(async(url) => {
    if(url instanceof URL) {
      if(url.pathname === '/redirect.m3u8') {
        return new Response(null, {status: 302, headers: {location: 'https://edge.example/hls/index.m3u8'}});
      }
      if(url.pathname === '/hls/index.m3u8') {
        return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="enc.key"\n#EXTINF:4.0,\nseg0.ts\n', {
          status: 200, headers: {'content-type': 'application/vnd.apple.mpegurl'}
        });
      }
      if(url.pathname === '/hls/enc.key') return new Response('0123456789abcdef', {status: 200});
      if(url.pathname === '/hls/seg0.ts') return new Response('ts-bytes', {status: 200, headers: {'content-type': 'video/mp2t'}});
      if(url.pathname === '/unsafe') {
        return new Response(null, {status: 302, headers: {location: 'https://localhost/internal'}});
      }
    }
    const pathname = new URL(url).pathname;
    if(pathname.endsWith('/get_safe_box_access_token')) return Response.json({data: {access_token: 'vault-token'}});
    if(pathname.endsWith('/get_info_by_file_id')) return Response.json({data: {fileId: 'vroot'}});
    if(pathname.endsWith('/lock_safe_box')) return Response.json({});
    if(pathname.endsWith('/get_file_detail')) {
      return Response.json({data: {videoResource: [{gcid: 'hls1', info: {source: 1, defaultResolution: true}}]}});
    }
    if(pathname.endsWith('/get_vod_download_url')) {
      return Response.json({data: {signedURL: 'https://vod.example/redirect.m3u8'}});
    }
    if(pathname.endsWith('/get_res_download_url')) {
      return Response.json({data: {signedURL: 'https://vod.example/unsafe'}});
    }
    throw new Error('Unexpected ' + pathname);
  }, {load: async() => ({access_token: 'fixture'})});
  const {ref} = await bridge(key, {op: 'unlock', password: 'secret'});
  const {url: hlsPath} = await bridge(key, {op: 'preview', id: 'vid1', kind: 'video', vault: ref});
  const playlistRes = await bridge.media(hlsPath, 'bytes=0-63');
  assert.equal(playlistRes.status, 200);
  assert.equal(playlistRes.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  const text = await playlistRes.text();
  const handles = [...text.matchAll(/\/_guangya\/media\/[\da-f-]+/g)].map((m) => m[0]);
  assert.equal(handles.length, 2);
  const segRes = await bridge.media(handles[1]);
  assert.equal(segRes.status, 200);
  assert.equal(await segRes.text(), 'ts-bytes');
  const {url: unsafePath} = await bridge(key, {op: 'preview', id: 'vid1', kind: 'video', raw: true, vault: ref});
  assert.equal((await bridge.media(unsafePath)).status, 502);
  await bridge(key, {op: 'lock', ref});
  for(const handle of [hlsPath, ...handles]) {
    assert.equal((await bridge.media(handle)).status, 404);
  }
});

test('falls back when VOD or original image quota is rejected and preserves pre-signed thumbnails', async() => {
  const seen = [];
  const bridge = createBridge(async(url, init) => {
    if(url instanceof URL) {
      seen.push(url.href);
      return new Response('img', {status: 200, headers: {'content-type': 'image/webp'}});
    }
    const pathname = new URL(url).pathname;
    if(pathname.endsWith('/get_vod_download_url')) return Response.json({code: 301, msg: 'transcoding'});
    if(pathname.endsWith('/get_res_download_url')) {
      const {fileId} = JSON.parse(init.body);
      if(fileId === 'vid') return Response.json({data: {signedURL: 'https://cdn.example/raw.mp4'}});
      return Response.json({code: 254, msg: 'original image quota'});
    }
    if(pathname.endsWith('/get_file_detail')) {
      const {fileId} = JSON.parse(init.body);
      if(fileId === 'vid') return Response.json({data: {fileInfo: {gcid: 'g1'}}});
      const thumb = fileId === 'signed' ?
        'https://oss.example/pic.jpg?Signature=abc' :
        'https://img.example/thumb?token=1';
      return Response.json({data: {fileInfo: {thumbnail: thumb}}});
    }
    throw new Error('Unexpected ' + pathname);
  }, {load: async() => ({access_token: 'fixture'})});
  const key = randomUUID();
  const vid = await bridge(key, {op: 'preview', id: 'vid', kind: 'video'});
  assert.match(vid.url, /^\/_guangya\/media\//);
  const resized = await bridge(key, {op: 'preview', id: 'img', kind: 'image'});
  const signed = await bridge(key, {op: 'preview', id: 'signed', kind: 'image'});
  await bridge.media(resized.url);
  await bridge.media(signed.url);
  assert.equal(seen[0], 'https://img.example/thumb?token=1&w=1280&h=720');
  assert.equal(seen[1], 'https://oss.example/pic.jpg?Signature=abc');
});

test('supports small-file flash code 156, archive/torrent categories, pasted share text and cloud task controls', async() => {
  const calls = [];
  const call = await login(async(url, {body}) => {
    const parsed = body ? JSON.parse(body) : {};
    calls.push([url.pathname, parsed]);
    if(url.pathname.endsWith('/get_res_center_token')) return Response.json({code: 156, data: {taskId: 'flash1'}});
    if(url.pathname.endsWith('/get_info_by_task_id')) {
      if(calls.filter(([p]) => p.endsWith('/get_info_by_task_id')).length === 1) {
        return Response.json({code: 145, msg: 'processing'});
      }
      return Response.json({code: 0, data: {fileId: 'done1'}});
    }
    if(url.pathname.endsWith('/get_share_summary')) return Response.json({data: {title: 'Pack', totalFileSize: 10, totalFileNum: 1}});
    if(url.pathname.endsWith('/get_share_access_token')) return Response.json({data: {accessToken: 'tok'}});
    if(url.pathname.endsWith('/get_share_page_files_list')) return Response.json({data: {list: [{fileId: '9', fileName: 'a.zip'}]}});
    if(url.pathname.endsWith('/list_task')) {
      return Response.json({data: {list: [{taskId: 't1', fileName: 'archive.7z', totalSize: 2048, status: 3, progress: 50}]}});
    }
    return Response.json({code: 0, data: {}});
  });
  assert.deepEqual(await call({op: 'upload', name: 'tiny.txt', size: 4, offset: 0}, Buffer.from('test')), {done: true});
  await call({op: 'files', category: 5});
  await call({op: 'files', category: 9});
  assert.deepEqual(calls.find(([p, b]) => p.endsWith('/get_file_list') && b.fileTypes?.[0] === 5)[1].fileTypes, [5]);
  assert.deepEqual(calls.find(([p, b]) => p.endsWith('/get_file_list') && b.fileTypes?.[0] === 9)[1].fileTypes, [9]);
  const shareText = '「资料」https://www.guangyapan.com/s/share99 提取码：Z9a8';
  assert.equal((await call({op: 'summary', url: shareText})).name, 'Pack');
  await call({op: 'import', url: shareText, parentId: 'root'});
  assert.deepEqual(calls.find(([p]) => p.endsWith('/get_share_access_token'))[1], {shareId: 'share99', code: 'Z9a8'});
  const taskInfo = await call({op: 'cloudTask', id: 't1'});
  assert.equal(taskInfo.name, 'archive.7z');
  assert.equal(taskInfo.size, 2048);
  await call({op: 'retryTask', id: 't1'});
  await call({op: 'deleteTask', ids: ['t1']});
  assert.ok(calls.some(([p, b]) => p.endsWith('/retry_task') && b.taskIds[0] === 't1'));
  assert.ok(calls.some(([p, b]) => p.endsWith('/delete_task') && b.taskIds[0] === 't1'));
});

test('fetches user profile with GET /v1/user/me and proxies avatar URL without resizing', async() => {
  const key = randomUUID();
  let avatarFetched;
  let avatarAttempts = 0;
  const bridge = createBridge(async(url, init) => {
    if(url instanceof URL) {
      avatarFetched = url.href;
      avatarAttempts++;
      if(avatarAttempts === 1 && init.headers.referer) return new Response(null, {status: 403});
      return new Response('png-bytes', {status: 200, headers: {'content-type': 'image/png'}});
    }
    const parsed = new URL(url);
    if(parsed.hostname === 'account.guangyapan.com' && parsed.pathname === '/v1/user/me') {
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      assert.equal(init.headers['content-type'], undefined);
      assert.equal(init.headers.authorization, 'Bearer fixture');
      return Response.json({
        sub: 'u1',
        name: 'U_4661',
        picture: 'https://cdn.example/avatar.png?v=1'
      });
    }
    if(parsed.pathname === '/assets/v1/get_assets') {
      return Response.json({data: {
        usedSpaceSize: 907,
        totalSpaceSize: 5000,
        vipStatus: 2,
        vipExpireTime: 1881014400,
        safeBoxUtime: 1700000000
      }});
    }
    throw new Error('Unexpected ' + parsed.href);
  }, {load: async() => ({access_token: 'fixture'})});
  const profile = await bridge(key, {op: 'profile'});
  assert.equal(profile.name, 'U_4661');
  assert.equal(profile.vip, true);
  assert.equal(profile.expiry, 1881014400);
  assert.equal(profile.used, 907);
  assert.equal(profile.total, 5000);
  assert.match(profile.avatar, /^\/_guangya\/media\/[\da-f-]+$/);
  const avatarRes = await bridge.media(profile.avatar);
  assert.equal(avatarRes.status, 200);
  assert.equal(avatarRes.headers.get('content-type'), 'image/png');
  assert.equal(avatarFetched, 'https://cdn.example/avatar.png?v=1');
});

test('normalizes drive proxy settings and defaults to direct connection', () => {
  const {normalizeProxyConfig, toElectronProxyConfig} = require('../drive/proxy.cjs');
  assert.deepEqual(toElectronProxyConfig(), {mode: 'direct'});
  assert.deepEqual(toElectronProxyConfig({proxyMode: 'system'}), {mode: 'system'});
  assert.deepEqual(toElectronProxyConfig({proxyMode: 'custom', proxyProtocol: 'socks5', proxyHost: '127.0.0.1', proxyPort: 7890}), {
    mode: 'fixed_servers',
    proxyRules: 'socks5://127.0.0.1:7890'
  });
  // Missing or invalid host/port falls back safely to direct
  assert.deepEqual(toElectronProxyConfig({proxyMode: 'custom', proxyHost: 'bad host/path', proxyPort: 7890}), {mode: 'direct'});
  assert.deepEqual(toElectronProxyConfig({proxyMode: 'custom', proxyHost: '127.0.0.1', proxyPort: 99999}), {mode: 'direct'});
  const normalized = normalizeProxyConfig({proxyMode: 'custom', proxyProtocol: 'http', proxyHost: ' 127.0.0.1 ', proxyPort: 7890, proxyUsername: ' u '});
  assert.equal(normalized.host, '127.0.0.1');
  assert.equal(normalized.username, 'u');
});

test('a transfer waits for a directory listing without a Busy round trip', async() => {
  const key = randomUUID();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const bridge = createBridge(async url => {
    if(url.endsWith('/user/me')) return Response.json({sub: 'fixture'});
    started.resolve();
    await gate.promise;
    return Response.json({data: {list: []}});
  }, {load: async() => ({access_token: 'fixture'})}, {run: async() => ({ok: true})});
  const listing = bridge(key, {op: 'files'});
  await started.promise;
  const transfer = bridge(key, {op: 'telegramTransfer', action: 'list'});
  gate.resolve();
  await listing;
  assert.deepEqual(await transfer, {ok: true});
});

test('syncs quick access folders via official collect/uncollect/list endpoints and preserves collected flag', async() => {
  const key = randomUUID();
  const requests = [];
  const collectedIds = new Set(['10']);
  const bridge = createBridge(async(url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    requests.push({path: parsed.pathname, body});
    if(parsed.pathname === '/userres/v1/file/get_file_list') {
      return Response.json({data: {list: [
        {fileId: '10', fileName: 'books', resType: 2, utime: 1700000000, collected: collectedIds.has('10')},
        {fileId: '11', fileName: 'notes.txt', resType: 1, fileSize: 120, utime: 1700000001}
      ]}});
    }
    if(parsed.pathname === '/userres/v1/get_collected_folder_list') {
      return Response.json({data: {
        maxCount: 20,
        list: [...collectedIds].map((fileId) => ({
          fileId,
          fileName: fileId === '10' ? 'books' : 'exe',
          resType: 2,
          parentId: fileId === '12' ? 'parent-1' : '',
          utime: 1700000000
        }))
      }});
    }
    if(parsed.pathname === '/userres/v1/collect_folder') {
      collectedIds.add(String(body.fileId));
      return Response.json({code: 0, data: {}});
    }
    if(parsed.pathname === '/userres/v1/uncollect_folder') {
      collectedIds.delete(String(body.fileId));
      return Response.json({code: 0, data: {}});
    }
    throw new Error('Unexpected ' + parsed.href);
  }, {load: async() => ({access_token: 'fixture'})});

  const files = await bridge(key, {op: 'files'});
  assert.equal(files.items[0].collected, true);
  assert.equal(files.items[1].collected, undefined);

  const quick1 = await bridge(key, {op: 'quickAccess'});
  assert.equal(quick1.maxCount, 20);
  assert.equal(quick1.items.length, 1);
  assert.equal(quick1.items[0].id, '10');
  assert.equal(quick1.items[0].folder, true);
  assert.equal(quick1.items[0].collected, true);

  await bridge(key, {op: 'collectFolder', id: '12'});
  const quick2 = await bridge(key, {op: 'quickAccess'});
  assert.deepEqual(quick2.items.map((item) => item.id), ['10', '12']);
  assert.equal(quick2.items[1].parentId, 'parent-1');

  await bridge(key, {op: 'uncollectFolder', id: '10'});
  const quick3 = await bridge(key, {op: 'quickAccess'});
  assert.deepEqual(quick3.items.map((item) => item.id), ['12']);

  assert.deepEqual(requests.filter((r) => r.path.includes('collect')), [
    {path: '/userres/v1/get_collected_folder_list', body: {}},
    {path: '/userres/v1/collect_folder', body: {fileId: '12'}},
    {path: '/userres/v1/get_collected_folder_list', body: {}},
    {path: '/userres/v1/uncollect_folder', body: {fileId: '10'}},
    {path: '/userres/v1/get_collected_folder_list', body: {}}
  ]);
});
