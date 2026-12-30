// Node port of DDSRem-Dev/guangyaclient 48a2c0f. See LICENSE.
const {randomBytes, createHash} = require('node:crypto');
const {upload, abortMultipart} = require('./upload.cjs');

const clientId = 'aMe-8VSlkrbQXpUR';
const origin = 'https://www.guangyapan.com';
const files = '/nd.bizuserres.s/v1/';
const cloud = '/cloudcollection/v1/';
const cloudV2 = '/cloudcollection/v2/';
const random = () => randomBytes(16).toString('hex');

function fail(reason = 'Failed', providerCode) {
  throw Object.assign(new Error(reason), {reason, providerCode});
}

function required(value) {
  if(typeof value !== 'string' || !value.trim()) fail('Invalid');
  return value.trim();
}

function positiveSize(raw) {
  const size = Number(raw);
  return Number.isSafeInteger(size) && size > 0 ? size : 0;
}

function parseTimestamp(raw) {
  if(raw == null || raw === '') return 0;
  let num = Number(raw);
  if(!Number.isFinite(num) && typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if(Number.isFinite(parsed)) num = parsed;
  }
  if(!Number.isFinite(num) || num <= 0) return 0;
  return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
}

function pickTimestamp(obj) {
  if(!obj || typeof obj !== 'object') return 0;
  return parseTimestamp(obj.utime || obj.updateTime || obj.modifyTime || obj.mtime || obj.ctime || obj.createTime);
}

function pickVideoGcid(detail) {
  const raw = Array.isArray(detail?.videoResource) ? detail.videoResource : [];
  const sourceOf = (item) => Number(item?.info?.source ?? item?.source ?? 0);
  const isDefault = (item) => item?.defaultResolution === true || item?.info?.defaultResolution === true;
  const vipType = (item) => Number(item?.needVipType ?? item?.need_vip_type ?? item?.info?.needVipType ?? item?.info?.need_vip_type ?? 0);
  const pixels = (item) => {
    const res = item?.info?.resolution;
    const width = Number(res?.width ?? item?.info?.width ?? 0);
    const height = Number(res?.height ?? item?.info?.height ?? 0);
    return width > 0 && height > 0 ? width * height : Infinity;
  };
  const variants = raw.filter((item) => item && [0, 1].includes(sourceOf(item)) && (item.gcid || item.media_id));
  const byDefault =
    variants.find((item) => sourceOf(item) === 1 && isDefault(item)) ||
    variants.find((item) => sourceOf(item) === 0 && isDefault(item));
  if(byDefault) return byDefault.gcid || byDefault.media_id;
  const free = variants.filter((item) => vipType(item) !== 2);
  const pool = free.length ? free : variants;
  const sorted = [...pool].sort((a, b) => pixels(a) - pixels(b))[0];
  return sorted?.gcid || sorted?.media_id || detail?.fileInfo?.gcid;
}

function normalizeTs(raw) {
  const value = Number(raw);
  if(!Number.isFinite(value) || value <= 0) return 0;
  return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
}

const recentActionMap = {1: 'view', 2: 'download', 3: 'upload', 4: 'delete', 5: 'share'};

function resolveRecentAction(batch) {
  const rawLabel = [
    batch.actionDesc, batch.actionName, batch.actionText, batch.opDesc, batch.opName, batch.desc, batch.title
  ].find((value) => typeof value === 'string' && value.trim());
  const recentLabel = rawLabel ? rawLabel.trim() : undefined;
  const numeric = Number(batch.actionType ?? batch.action ?? batch.opType ?? batch.type);
  let recentOp = recentActionMap[numeric];
  if(!recentOp && typeof batch.actionType === 'string') {
    const lower = batch.actionType.toLowerCase();
    if(lower.includes('upload')) recentOp = 'upload';
    else if(lower.includes('download')) recentOp = 'download';
    else if(lower.includes('delete')) recentOp = 'delete';
    else if(lower.includes('share')) recentOp = 'share';
    else if(lower.includes('view') || lower.includes('preview') || lower.includes('read')) recentOp = 'view';
  }
  return {recentOp, recentLabel};
}

function recentRows(data, media) {
  if(!data || typeof data !== 'object' || Array.isArray(data)) fail('InvalidList');
  // An empty final page can contain just total and cursor, even with a nonzero total.
  const hasCursor = typeof data.cursor === 'string' && data.cursor.length > 0;
  const emptyPage = !data.hasMore && (hasCursor || data.total == null || Number(data.total) === 0);
  const batches = data.list ?? (emptyPage ? [] : undefined);
  if(!Array.isArray(batches)) fail('InvalidList');
  const items = [];
  for(const batch of batches) {
    if(!batch || typeof batch !== 'object') continue;
    const {recentOp, recentLabel} = resolveRecentAction(batch);
    const batchTime = normalizeTs(batch.ctime ?? batch.createTime ?? batch.actionTime ?? batch.utime);
    const details = Array.isArray(batch.actionDetails) ? batch.actionDetails : [];
    const mapped = [];
    for(const detail of details) {
      if(!detail || typeof detail !== 'object') continue;
      const fileId = detail.fileId ?? detail.id;
      const fileName = detail.fileName ?? detail.name;
      if((typeof fileId !== 'string' && typeof fileId !== 'number') || !fileId || typeof fileName !== 'string' || !fileName) {
        continue;
      }
      const thumb = detail.thumbnail || detail.thumbnailUrl || detail.thumb || detail.coverUrl;
      const actedAt = normalizeTs(detail.utime ?? detail.ctime ?? detail.actionTime ?? detail.time) || batchTime;
      mapped.push({
        id: String(fileId),
        name: fileName,
        size: positiveSize(detail.fileSize ?? detail.size),
        folder: Number(detail.resType) === 2,
        fileType: Number(detail.fileType || 0),
        updated: actedAt,
        actedAt,
        ...(recentOp && {recentOp}),
        ...(recentLabel && {recentLabel}),
        thumbnail: thumb && media?.(thumb, 'image', true)
      });
    }
    if(!mapped.length) continue;
    const collectionId = batch.collectionId != null ? String(batch.collectionId) : batch.id != null ? String(batch.id) : undefined;
    if(mapped.length === 1) {
      items.push({...mapped[0], ...(collectionId && {collectionId})});
    } else {
      const first = mapped[0];
      const actedAt = batchTime || first.actedAt;
      items.push({
        id: String(collectionId || first.id),
        ...(collectionId && {collectionId}),
        name: first.name,
        fileType: first.fileType,
        folder: false,
        updated: actedAt,
        actedAt,
        ...(recentOp && {recentOp}),
        ...(recentLabel && {recentLabel}),
        recentCount: mapped.length,
        recentFiles: mapped,
        thumbnail: first.thumbnail
      });
    }
  }
  return {items, cursor: data.hasMore && data.cursor ? String(data.cursor) : undefined};
}

function rows(data, kind, media, privateList = false) {
  // The provider can omit both list and total for an empty folder.
  if(!data || typeof data !== 'object' || Array.isArray(data)) fail('InvalidList');
  const list = data.list ?? data.files ?? data.tasks ?? data.shares ?? (Number(data.total) > 0 ? undefined : []);
  if(!Array.isArray(list)) fail('InvalidList');
  const items = [];
  let hidden = 0, vaultUpdated;
  for(const item of list) {
    if(!item || typeof item !== 'object') continue;
    if(kind === 'tasks') {
      const size = positiveSize(item.totalSize ?? item.fileSize);
      items.push({
        name: item.name || item.fileName || item.title || item.url || String(item.taskId),
        id: item.taskId == null ? undefined : String(item.taskId),
        status: item.status, progress: item.progress,
        ...(size && {size}), ...(item.utime && {updated: item.utime})
      });
    } else if(kind === 'shares') {
      const thumb = item.thumbnail || item.thumbnailUrl || item.thumb || item.coverUrl;
      const created = Number(item.createTime || item.ctime || 0);
      items.push({
        name: item.title || '', id: String(item.id ?? item.shareId), url: item.shareUrl, code: item.code,
        folder: Number(item.resType) === 2, fileType: Number(item.fileType || 0),
        ...(created > 0 && {updated: created}),
        shareStatus: item.shareStatus != null ? Number(item.shareStatus) : 1,
        ...(item.leftTime != null && {leftTime: Number(item.leftTime)}),
        usedTraffic: Number(item.usedTraffic || 0),
        ...(item.enableShareCode && {enableShareCode: true}),
        ...(item.shareCode && {shareCode: String(item.shareCode)}),
        ...(item.hasAuditReject && {hasAuditReject: true}),
        ...(item.rejectedCount > 0 && {rejectedCount: Number(item.rejectedCount)}),
        thumbnail: thumb && media?.(thumb, 'image', true),
        options: {shareType: item.shareType, autoFillCode: item.autoFillCode, validateDuration: item.validateDuration,
          trafficLimit: item.trafficLimit, maxRestoreCount: item.maxRestoreCount, downloadType: item.downloadType}
      });
    } else if((Number(item.dirType) === 20 || String(item.fileId) === 'safebox') && !privateList) {
      const ts = pickTimestamp(item);
      if(ts) vaultUpdated = ts;
      ++hidden;
      continue;
    } else if((typeof item.fileId === 'string' || typeof item.fileId === 'number') && item.fileId &&
      typeof item.fileName === 'string' && item.fileName) {
      const thumb = item.thumbnail || item.thumbnailUrl || item.thumb || item.coverUrl;
      const parentName = [item.parentName, item.parentFileName, item.dirName, item.folderName]
      .find((value) => typeof value === 'string' && value.trim());
      const deletedAt = kind === 'trash' ?
        parseTimestamp(item.deleteTime || item.dtime || item.delTime || item.utime) :
        0;
      const expireTime = kind === 'trash' ?
        parseTimestamp(item.expireTime || item.expiredTime || item.deleteExpireTime || item.clearTime || item.recycleExpireTime) :
        0;
      const rawLeftDays = kind === 'trash' ?
        (item.leftDays ?? item.remainDays ?? item.retentionDays ?? item.expireDays) :
        undefined;
      const leftDays = rawLeftDays != null && Number.isFinite(Number(rawLeftDays)) && Number(rawLeftDays) >= 0 ?
        Number(rawLeftDays) :
        undefined;
      const rawLeftTime = kind === 'trash' ? (item.leftTime ?? item.remainTime) : undefined;
      const leftTime = rawLeftTime != null && Number.isFinite(Number(rawLeftTime)) && Number(rawLeftTime) > 0 ?
        Number(rawLeftTime) :
        undefined;
      items.push({
        id: String(item.fileId), name: item.fileName, size: positiveSize(item.fileSize),
        folder: kind === 'quickAccess' ? item.resType == null || Number(item.resType) === 2 : Number(item.resType) === 2,
        fileType: Number(item.fileType || 0), updated: deletedAt || item.utime,
        ...(Number(item.dirType) === 5 && {directLink: true}),
        ...((kind === 'quickAccess' || item.collected) && {collected: true}),
        ...(item.parentId && {parentId: String(item.parentId)}),
        ...(parentName && {parentName: parentName.trim()}),
        ...(expireTime > 0 && {expireTime}),
        ...(leftDays != null && {leftDays}),
        ...(leftTime != null && {leftTime}),
        thumbnail: thumb && media?.(thumb, 'image', true)
      });
    }
  }
  if(list.length > hidden && !items.length) fail('InvalidList');
  const skipped = list.length - items.length - hidden;
  const total = data.total == null ? undefined : Number(data.total);
  return {
    items,
    ...(kind === 'search' && Number.isFinite(total) && total >= 0 && {total}),
    ...(vaultUpdated && {vaultUpdated}),
    ...(hidden && {hidden}),
    ...(skipped && {skipped})
  };
}

function shareOptions(options = {}, code) {
  const {validateDuration = 604800, shareType = 0, trafficLimit = '0', maxRestoreCount = 0, downloadType = 1} = options;
  if(![0, 86400, 604800, 2592000].includes(validateDuration) || ![0, 1, 2].includes(shareType) ||
    shareType === 2 && !/^[a-z0-9]{4}$/i.test(code || '') || !/^\d+$/.test(trafficLimit) ||
    !Number.isSafeInteger(maxRestoreCount) || maxRestoreCount < 0 || ![0, 1].includes(downloadType)) fail('Invalid');
  return {validateDuration, shareType, code: shareType === 2 ? code : '', autoFillCode: !!shareType && !!options.autoFillCode,
    trafficLimit: String(trafficLimit), maxRestoreCount, downloadType};
}

function createClient(request, saved, persist, media) {
  const did = saved?.device || random();
  let auth = saved, pending, transfer, qr, shared, vault;
  const toolUploads = new Map();
  let inVault = false;
  let owner;

  async function signIn(result) {
    if(!result.access_token) fail('LoginFailed');
    const next = {
      device: did,
      access_token: result.access_token,
      refresh_token: result.refresh_token || auth?.refresh_token,
      expiresAt: result.expires_in > 0 ? Date.now() + Number(result.expires_in) * 1000 : undefined
    };
    await persist?.(next);
    auth = next;
  }
  async function requestHost(host, path, body, headers, method = 'POST') {
    return request('https://' + host + '.guangyapan.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {
        ...(method !== 'GET' && !(body instanceof FormData) && {'content-type': 'application/json'}), origin, referer: origin + '/',
        traceparent: '00-' + random() + '-' + random().slice(0, 16) + '-01', ...headers
      },
      ...(method !== 'GET' && {body: body instanceof FormData ? body : JSON.stringify(body)})
    });
  }

  async function post(host, path, body, headers) {
    return requestHost(host, path, body, headers, 'POST');
  }

  async function account(path, body, extra, polling = false, method = 'POST') {
    const response = await requestHost('account', '/v1/' + path, body, {
      'x-client-id': clientId, 'x-client-version': '0.0.1', 'x-device-id': did,
      'x-device-model': 'chrome%2F147.0.0.0', 'x-device-name': 'PC-Chrome',
      'x-device-sign': 'wdi10.' + did + random(), 'x-net-work-type': 'NONE',
      'x-os-version': 'MacIntel', 'x-platform-version': '1', 'x-protocol-version': '301',
      'x-provider-name': 'NONE', 'x-sdk-version': '9.0.2', ...extra
    }, method);
    const refreshing = body?.grant_type === 'refresh_token';
    if(refreshing && (response.status >= 500 || response.status === 429)) fail();
    const result = await response.json();
    if(refreshing && (response.status === 401 || ['invalid_grant', 'invalid_token', 'expired_token'].includes(result.error))) {
      fail('Expired');
    }
    if(refreshing && (!response.ok || result.error)) fail();
    if(polling && ['authorization_pending', 'slow_down'].includes(result.error)) return result;
    if(polling && result.error === 'expired_token') fail('QrExpired');
    if(result.url && path.startsWith('shield/')) fail('Captcha');
    if(!response.ok || result.error) fail('LoginFailed');
    return result;
  }

  async function refresh() {
    if(!auth.refresh_token) fail('Expired');
    const next = await account('auth/token', {
      client_id: clientId, grant_type: 'refresh_token', refresh_token: auth.refresh_token
    }, {'x-action': '401'});
    await signIn(next);
  }

  async function userMe(retry = true) {
    const response = await requestHost('account', '/v1/user/me', undefined, {
      'x-client-id': clientId, 'x-client-version': '0.0.1', 'x-device-id': did,
      'x-device-model': 'chrome%2F147.0.0.0', 'x-device-name': 'PC-Chrome',
      'x-device-sign': 'wdi10.' + did + random(), 'x-net-work-type': 'NONE',
      'x-os-version': 'MacIntel', 'x-platform-version': '1', 'x-protocol-version': '301',
      'x-provider-name': 'NONE', 'x-sdk-version': '9.0.2',
      authorization: 'Bearer ' + auth.access_token
    }, 'GET');
    if(response.status === 401 && retry && auth.refresh_token) {
      await refresh();
      return userMe(false);
    }
    if(!response.ok) return {};
    return response.text().then(text => JSON.parse(text, (key, value, context) =>
      typeof value === 'number' && !Number.isSafeInteger(value) ? context.source : value)).catch(() => ({}));
  }

  async function api(path, body, retry = true) {
    if(retry && auth.refresh_token && auth.expiresAt <= Date.now()) await refresh();
    const prefix = inVault ? '/userres/v1/' : files;
    const response = await post('api', path.startsWith('/') ? path : prefix + path, body, {
      authorization: 'Bearer ' + auth.access_token, did, dt: '4',
      ...(inVault && {'X-SafeBox-Token': vault.token})
    });
    if(response.status === 401) {
      if(!retry) fail('Expired');
      await refresh();
      return api(path, body, false);
    }
    if(!response.ok) fail('Rejected', response.status);
    // Preserve integer IDs before a conversion to Number can round them.
    const result = JSON.parse(await response.text(), (key, value, context) =>
      /id$/i.test(key) && typeof value === 'number' && !Number.isSafeInteger(value) ? context.source : value);
    const code = Number(result.code || 0);
    // Code 156 on get_res_center_token signals an MD5 flash-upload match for small files.
    if(code !== 0 && !(code === 156 && path.endsWith('get_res_center_token'))) {
      if(inVault && [179, 180].includes(code)) fail('Locked');
      if(result.msg === '文件上传中' || (path.endsWith('get_info_by_task_id') && [145, 146, 155, 163].includes(code))) {
        fail('Pending');
      }
      if(Number.isSafeInteger(code)) fail('Rejected', code);
      fail();
    }
    return result.data ?? {};
  }

  return async({op, phone, code, id, name, page = 0, parentId = '', url, ...args}, bytes, runTransfer) => {
    if(op === 'status') return {signedIn: !!auth};
    if(!auth && op === 'qrStart') {
      pending = qr = undefined;
      const result = await account('auth/device/code', {client_id: clientId, scope: 'user'});
      const verifyUrl = required(result.short_uri_complete || result.verification_uri_complete);
      qr = {
        device_code: required(result.device_code),
        expires: Date.now() + 1000 * (Number(result.expires_in) || 120),
        interval: Math.max(1, Number(result.interval) || 3)
      };
      return {url: verifyUrl, interval: qr.interval};
    }
    if(!auth && op === 'qrPoll') {
      if(!qr || Date.now() >= qr.expires) fail('QrExpired');
      const result = await account('auth/token', {
        client_id: clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: qr.device_code
      }, undefined, true);
      if(result.error) return {interval: qr.interval * (result.error === 'slow_down' ? 2 : 1)};
      await signIn(result);
      qr = undefined;
      return {signedIn: true};
    }
    if(!auth && op === 'send') {
      if(!/^\+\d{1,4} \d{5,15}$/.test(phone)) fail('Invalid');
      pending = qr = undefined;
      const init = await account('shield/captcha/init', {
        client_id: clientId, action: 'POST:/v1/auth/verification', device_id: did, meta: {phone_number: phone}
      });
      const headers = {'x-captcha-token': required(init.captcha_token)};
      const sent = await account('auth/verification', {phone_number: phone, target: 'ANY', client_id: clientId}, headers);
      pending = {phone, headers, verification_id: required(sent.verification_id)};
      return {};
    }
    if(!auth && op === 'login' && pending) {
      const verification = {client_id: clientId, verification_code: required(code)};
      const result = await account('auth/verification/verify', {...verification, verification_id: pending.verification_id});
      const signed = await account('auth/signin', {
        ...verification, username: pending.phone, verification_token: required(result.verification_token)
      }, pending.headers);
      await signIn(signed);
      pending = undefined;
      return {signedIn: true};
    }
    if(!auth) fail('Expired');
    inVault = !!args.vault;
    if(inVault && (!vault || args.vault !== vault.ref)) fail('Locked');
    if(inVault && !['vault', 'detail', 'preview', 'download', 'mkdir', 'rename', 'copy', 'move', 'moveIn', 'moveOut', 'upload', 'taskStatus', 'offline'].includes(op)) fail('Invalid');
    if(runTransfer || op === 'ytDlpUpload') {
      if(inVault) fail('Invalid');
      if(!owner) {
        const user = await userMe();
        const info = user?.data || user?.user_info || user?.user || user;
        const id = info?.sub || info?.id || info?.user_id || info?.userId;
        if(!id || (typeof id === 'number' && !Number.isSafeInteger(id))) fail('Identity');
        owner = String(id);
      }
      if(runTransfer) return runTransfer(owner, api, request, fail);
      if(!id) return {owner};
      if(args.owner !== owner) fail('AccountChanged');
      const state = toolUploads.get(id);
      if(args.control === 'cancel') {
        toolUploads.delete(id);
        await abortMultipart(request, state).catch(() => {});
        return {};
      }
      if(!args.offset && state || args.offset && !state) fail('Invalid');
      const next = await upload(api, state, {name, parentId, ...args}, bytes, request, fail,
        async value => toolUploads.set(id, value), undefined, true);
      if(!next) toolUploads.delete(id);
      return {done: !next};
    }
    if(op === 'vault') {
      if(!inVault) fail('Locked');
      parentId ||= vault.root;
    }
    if(op === 'lock') {
      if(vault && vault.ref === args.ref) {
        vault = undefined;
        if(transfer?.vault) transfer = undefined;
        await api('/userres/v1/lock_safe_box', {});
      }
      return {};
    }
    if(op === 'unlock') {
      if(typeof args.password !== 'string' || args.password.length < 4 || args.password.length > 16) fail('Invalid');
      const password = createHash('md5').update(args.password).digest('hex');
      const data = await api('/userres/v1/get_safe_box_access_token', {password});
      vault = {ref: random(), token: required(data.access_token)};
      inVault = true;
      try {
        const root = await api('/userres/v1/file/get_info_by_file_id', {fileId: 'safebox'});
        if(!root.fileId || root.fileId === 'safebox') fail();
        vault.root = String(root.fileId);
        const vaultUpdated = pickTimestamp(root.fileInfo || root);
        return {ref: vault.ref, root: vault.root, ...(vaultUpdated && {vaultUpdated})};
      } catch(error) {
        vault = undefined;
        throw error;
      }
    }
    const paging = {page, pageSize: 50};
    const directory = {...paging, parentId, orderBy: args.orderBy ?? 0, sortType: args.sortType ?? 0};
    const ids = () => {
      const fileIds = args.ids ?? [id];
      if(!Array.isArray(fileIds) || !fileIds.length || fileIds.length > 50) fail('Invalid');
      return {fileIds: fileIds.map(required)};
    };
    const task = (data) => data.taskId ? {taskId: String(data.taskId)} : {};
    const access = () => {
      if(!shared || shared.ref !== args.ref) fail('Invalid');
      return {accessToken: shared.accessToken};
    };
    const shareLink = () => {
      const text = required(url);
      const match = /https:\/\/(?:www\.)?guangyapan\.com\/s\/([\w-]+)(?:\?[^\s"'\u3000-\u9fff]*)?/.exec(text);
      if(!match) fail('Invalid');
      const extracted = code || new URL(match[0]).searchParams.get('shareCode') ||
        /(?:提取码|密码)\s*[:：]?\s*([a-z0-9]{4})(?![a-z0-9])/i.exec(text)?.[1] || '';
      return {shareId: match[1], code: extracted};
    };
    const getShareAccess = async() => required((await api('get_share_access_token', shareLink())).accessToken);
    const listing = (data) => rows(data, op, media, inVault);
    switch(op) {
      case 'profile': {
        const assets = await api('/assets/v1/get_assets', {});
        const user = await userMe().catch(() => ({}));
        const info = user?.data || user?.user_info || user?.user || user || {};
        const rawAvatar = [
          info.picture, info.avatar, info.portrait, info.headUrl, info.avatarUrl,
          info.head_img, info.photo, info.icon, assets.avatar, assets.picture
        ].find((value) => typeof value === 'string' && value.trim());
        const trimmedAvatar = rawAvatar ? rawAvatar.trim() : '';
        const avatarUrl = trimmedAvatar ?
          (trimmedAvatar.startsWith('//') ? 'https:' + trimmedAvatar :
            trimmedAvatar.startsWith('/') ? origin + trimmedAvatar :
              trimmedAvatar.startsWith('http://') ? 'https://' + trimmedAvatar.slice(7) : trimmedAvatar) :
          undefined;
        const avatar = avatarUrl && media?.(avatarUrl, 'image');
        let vaultUpdated = parseTimestamp(assets.safeBoxUtime || assets.safeBoxUpdateTime || assets.safeboxUtime);
        if(!vaultUpdated) {
          const safeInfo = await api('/userres/v1/file/get_info_by_file_id', {fileId: 'safebox'}).catch(() => null);
          vaultUpdated = pickTimestamp(safeInfo?.fileInfo || safeInfo);
        }
        if(!vaultUpdated) {
          const safeDetail = await api('/userres/v1/file/get_file_detail', {fileId: 'safebox'}).catch(() => null);
          vaultUpdated = pickTimestamp(safeDetail?.fileInfo || safeDetail);
        }
        if(!vaultUpdated) {
          const safeList = await api('/userres/v1/file/get_file_list', {parentId: '', page: 0, pageSize: 10, dirType: 20}).catch(() => null);
          const safeEntry = Array.isArray(safeList?.list) ? safeList.list.find((entry) => Number(entry?.dirType) === 20 || String(entry?.fileId) === 'safebox') : null;
          vaultUpdated = pickTimestamp(safeEntry);
        }
        const vip = assets.vipStatus === 2 || assets.svipStatus === 2;
        const vipExpired = !vip && (assets.vipStatus === 3 || assets.svipStatus === 3);
        const rawRetention = assets.recycleBinRetentionDays ?? assets.recycleDays ?? assets.trashRetentionDays ?? assets.recycleBinDays ?? assets.trashDays;
        const trashRetentionDays = Number.isFinite(Number(rawRetention)) && Number(rawRetention) > 0 ? Number(rawRetention) : undefined;
        return {
          name: info.name || info.nickname || info.nickName || info.username,
          ...(avatar && {avatar}),
          used: assets.usedSpaceSize, total: assets.totalSpaceSize,
          vip, ...(vipExpired && {vipExpired}), expiry: assets.vipExpireTime,
          ...(trashRetentionDays && {trashRetentionDays}),
          ...(vaultUpdated && {vaultUpdated})
        };
      }
      case 'vault':
      case 'files':
      case 'trash':
        if(op === 'trash') Object.assign(directory, {parentId: '', orderBy: args.orderBy ?? 12, sortType: args.sortType ?? 1, dirType: 4});
        else if([1, 2, 3, 4, 5, 8, 9].includes(args.category)) {
          Object.assign(directory, {parentId: '*', resType: 1, fileTypes: [args.category]});
          if(args.category === 2) directory.needPlayRecord = true;
        } else if(Array.isArray(args.fileTypes) && args.fileTypes.length) {
          const fileTypes = [...new Set(args.fileTypes)];
          if(fileTypes.some(type => !Number.isInteger(type) || type < 0 || type > 10)) fail('Invalid');
          Object.assign(directory, {resType: 1, fileTypes});
        }
        return listing(await api('/userres/v1/file/get_file_list', directory));
      case 'search': {
        const requestedSize = Number(args.pageSize);
        const searchPageSize = Number.isInteger(requestedSize) && requestedSize >= 1 && requestedSize <= 50 ? requestedSize : paging.pageSize;
        return listing(await api('/userres/v1/file/search_files', {page: paging.page, pageSize: searchPageSize, name: required(name)}));
      }
      case 'recent':
        return recentRows(await api('/userres/v1/get_user_action', {
          pageSize: paging.pageSize,
          cursor: args.cursor || '',
          excludeFileTypes: [2],
          clientId
        }), media);
      case 'deleteRecent': {
        const list = ids().fileIds;
        await api('/userres/v1/delete_user_action', {
          actionCollections: list.map((collectionId) => ({collectionId}))
        });
        break;
      }
      case 'tasks': {
        const data = await api(cloud + 'list_task', {
          pageSize: paging.pageSize, cursor: args.cursor, status: args.completed ? [2] : [0, 1, 3, 4, 5]
        });
        const mapped = rows(data, op);
        const total = Number(data.total);
        return {...mapped, ...(Number.isFinite(total) && total >= 0 && {total}), cursor: data.hasMore ? data.cursor : undefined};
      }
      case 'cloudTask': {
        const taskId = required(id);
        const data = await api(cloud + 'list_task', {taskIds: [taskId]});
        const item = (data.list || data.tasks || []).find((entry) => String(entry?.taskId) === taskId) || data.list?.[0];
        if(!item) fail();
        return {
          name: item.fileName || item.name || item.title || item.url,
          size: Number(item.totalSize ?? item.fileSize),
          status: item.status, progress: item.progress,
          created: item.ctime, updated: item.utime
        };
      }
      case 'retryTask':
        await api(cloudV2 + 'retry_task', {taskIds: ids().fileIds});
        break;
      case 'deleteTask':
        await api(cloudV2 + 'delete_task', {taskIds: ids().fileIds, ...(args.deleteFile && {deleteFile: true})});
        break;
      case 'shares':
        return rows(await api('/userres/v1/get_share_list', {...paging, orderType: args.orderBy ?? 1, sortType: args.sortType ?? 1}), op, media);
      case 'clearInvalidShares':
        await api('/userres/v1/delete_invalid_share', {});
        break;
      case 'trafficStats': {
        const bizType = Number(args.bizType);
        const groupBy = Number(args.groupBy) === 1 ? 1 : 0;
        if(![8, 15].includes(bizType)) fail('Invalid');
        const data = await api('/assets/v1/get_traffic_statistics', {
          bizType,
          groupBy,
          startDate: required(args.startDate),
          endDate: required(args.endDate)
        });
        const statistics = Array.isArray(data.statistics) ? data.statistics.map((point) => ({
          date: String(point?.key || ''),
          traffic: Number(point?.traffic || 0),
          count: Number(point?.count || 0)
        })) : [];
        return {
          traffic: {
            totalRemained: Number(data.totalRemained || 0),
            totalTraffic: Number(data.totalTraffic || 0),
            totalUsed: Number(data.totalUsed || 0),
            usedLastDay: Number(data.usedLastDay || 0),
            usedThisMonth: Number(data.usedThisMonth || 0),
            callsLastDay: Number(data.callsLastDay || 0),
            purchaseRemainedTraffic: Number(data.purchaseRemainedTraffic || 0),
            rewardRemainedTraffic: Number(data.rewardRemainedTraffic || 0),
            purchaseTotalTraffic: Number(data.purchaseTotalTraffic || 0),
            rewardTotalTraffic: Number(data.rewardTotalTraffic || 0),
            statistics
          }
        };
      }
      case 'trafficHistory': {
        const bizType = Number(args.bizType);
        if(![7, 14].includes(bizType)) fail('Invalid');
        const data = await api('/assets/v1/get_traffic_purchase_history', {
          bizType,
          page: page + 1,
          pageSize: 100
        });
        const records = Array.isArray(data.records) ? data.records.map((entry) => ({
          type: entry?.type == null ? undefined : Number(entry.type),
          size: Number(entry?.size || 0),
          startDate: Number(entry?.startDate || 0),
          endDate: Number(entry?.endDate || 0),
          source: entry?.source == null ? 0 : Number(entry.source),
          status: entry?.status == null ? 0 : Number(entry.status),
          description: entry?.description ? String(entry.description) : ''
        })) : [];
        return {records, total: Number(data.total || 0)};
      }
      case 'directLinkLogs': {
        const data = await api('/assets/v1/get_download_records', {
          bizType: 8,
          page: page + 1,
          pageSize: 100,
          startDate: required(args.startDate),
          endDate: required(args.endDate)
        });
        const logs = Array.isArray(data.records) ? data.records.map((entry) => ({
          fileId: entry?.fileId ? String(entry.fileId) : '',
          createTime: Number(entry?.createTime || 0),
          downloadTime: Number(entry?.downloadTime || 0),
          fileName: entry?.fileName ? String(entry.fileName) : '',
          filePath: entry?.filePath ? String(entry.filePath) : '',
          fileSize: Number(entry?.fileSize || 0),
          fileSource: entry?.fileSource == null ? 0 : Number(entry.fileSource),
          traffic: Number(entry?.traffic || 0),
          url: entry?.url ? String(entry.url) : ''
        })) : [];
        return {logs, total: Number(data.total || 0)};
      }
      case 'directLinkLimits': {
        const data = await api('/assets/v1/get_direct_link_limits', {});
        return {
          dailyLimit: Number(data.dailyLimit || 0),
          dailyIpLimit: Number(data.dailyIpLimit || 0)
        };
      }
      case 'setDirectLinkLimits': {
        const dailyLimit = Number(args.dailyLimit || 0);
        const dailyIpLimit = Number(args.dailyIpLimit || 0);
        if(!Number.isFinite(dailyLimit) || dailyLimit < 0 || !Number.isFinite(dailyIpLimit) || dailyIpLimit < 0) fail('Invalid');
        await api('/assets/v1/set_direct_link_limits', {dailyLimit, dailyIpLimit});
        break;
      }
      case 'detail': {
        const result = await api('file/get_file_detail', {fileId: required(id)});
        const data = result.fileInfo || result;
        const parentIds = typeof data.fullParentIds === 'string' ? data.fullParentIds.split('/').filter(Boolean) : [];
        const locParts = typeof result.location === 'string' ? result.location.split('/').filter(Boolean) : [];
        const path = parentIds.length && locParts.length === parentIds.length + 1 ?
          parentIds.map((folderId, index) => ({id: folderId, name: locParts[index], folder: true})) : [];
        return {size: Number(data.fileSize ?? data.totalSize), created: data.ctime, updated: data.utime,
          count: data.fileCount ?? data.fileNum, duration: data.duration ?? data.videoInfo?.duration,
          width: data.width ?? data.videoInfo?.width, height: data.height ?? data.videoInfo?.height, hash: data.md5 || data.gcid,
          ...(path.length && {path})};
      }
      case 'taskStatus': {
        const data = await api('get_task_status', {taskId: required(id)});
        return {status: data.status ?? data.taskStatus, progress: data.progress};
      }
      case 'preview':
      case 'download': {
        const fileId = required(id);
        let data;
        if(args.ref) {
          data = await api('get_share_download_url', {fileId, ...access()});
        } else if(op === 'preview' && args.kind === 'video' && !args.raw) {
          try {
            const detail = await api('/userres/v1/file/get_file_detail', {fileId});
            const gcid = pickVideoGcid(detail);
            if(gcid) data = await api('/userres/v1/file/get_vod_download_url', {fileId, gcid});
          } catch(error) {
            if(error.reason === 'Expired' || error.reason === 'Locked') throw error;
          }
        } else if(op === 'preview' && args.kind === 'image') {
          try {
            data = await api('/userres/v1/get_res_download_url', {fileId});
          } catch(error) {
            if(error.reason === 'Expired' || error.reason === 'Locked') throw error;
            const detail = await api('/userres/v1/file/get_file_detail', {fileId});
            const info = detail.fileInfo || detail;
            const thumb = info.thumbnail || info.thumbnailUrl || info.thumb;
            if(thumb) return {url: required(media(thumb, 'image', 'preview'))};
            throw error;
          }
        }
        data ||= await api('/userres/v1/get_res_download_url', {fileId});
        const address = data.signedURL || data.downloadUrl || data.url;
        if(op === 'preview') return {url: required(media(address, args.kind))};
        const link = new URL(address);
        if(link.protocol !== 'https:' || link.username || link.password) fail();
        return {url: link.href};
      }
      case 'mkdir': {
        const created = await api('file/create_dir', {dirName: required(name), parentId, failIfNameExist: true});
        return created?.fileId ? {folderId: String(created.fileId)} : {};
      }
      case 'quickAccess': {
        const data = await api('/userres/v1/get_collected_folder_list', {});
        const mapped = listing(data);
        const maxCount = Number(data.maxCount);
        return {
          ...mapped,
          ...(Number.isFinite(maxCount) && maxCount > 0 && {maxCount})
        };
      }
      case 'collectFolder':
        await api('/userres/v1/collect_folder', {fileId: required(id)});
        break;
      case 'uncollectFolder':
        await api('/userres/v1/uncollect_folder', {fileId: required(id)});
        break;
      case 'rename':
        await api('file/rename', {fileId: required(id), newName: required(name)});
        break;
      case 'setDirectLink':
        await api('/userres/v1/set_direct_link', {fileId: required(id)});
        break;
      case 'unsetDirectLink':
        await api('/userres/v1/unset_direct_link', {fileId: required(id)});
        break;
      case 'getDirectLink': {
        const data = await api('/userres/v1/get_direct_link', {fileId: required(id), shortLink: !!args.shortLink});
        return {url: required(data.directLink)};
      }
      case 'moveIn':
      case 'moveOut':
        if(!inVault || args.confirm !== true) fail('Invalid');
        return task(await api('file/move_file', {...ids(), parentId: op === 'moveIn' ? vault.root : ''}));
      case 'copy':
      case 'move':
        return task(await api('file/' + op + '_file', {...ids(), parentId}));
      case 'delete':
      case 'recycle':
        return task(await api('file/' + op + '_file', ids()));
      case 'clearTrash':
        if(args.confirm !== true) fail('Invalid');
        return task(await api('file/clear_recycle_bin', {}));
      case 'torrent':
      case 'resolve': {
        let data;
        if(op === 'torrent') {
          if(!bytes?.length) fail('Invalid');
          const form = new FormData();
          form.append('torrent', new Blob([bytes], {type: 'application/octet-stream'}), 'file.torrent');
          data = await api('/nd.bizcloudcollection.s/v1/resolve_torrent', form);
          url = 'magnet:?xt=urn:btih:' + required(data.btResInfo?.infoHash);
        } else {
          data = await api('/nd.bizcloudcollection.s/v1/resolve_res', {url: required(url)});
        }
        const info = data.btResInfo || data.urlResInfo || data.emuleResInfo || data;
        return {url, name: info.name || info.fileName || info.title, size: Number(info.totalSize ?? info.fileSize),
          count: info.fileCount ?? info.fileList?.length};
      }
      case 'offline':
        if(!/^(https?:\/\/|magnet:\?|ed2k:\/\/)/i.test(required(url))) fail('Invalid');
        return task(await api(cloud + 'create_task', {url, parentId}));
      case 'share':
      case 'updateShare': {
        const update = op === 'updateShare';
        const data = await api(update ? 'update_share' : 'share_file', {
          ...(update ? {id: required(id)} : ids()), title: required(name), ...shareOptions(args.options, code)
        });
        return {url: update ? data.shareUrl : required(data.shareUrl), code: data.code};
      }
      case 'unshare':
        await api('delete_share', {ids: ids().fileIds});
        break;
      case 'summary': {
        const data = await api('get_share_summary', {shareId: shareLink().shareId});
        return {name: data.title, size: Number(data.totalFileSize), count: data.totalFileNum};
      }
      case 'shared': {
        if(!args.ref) {
          shared = {accessToken: await getShareAccess(), ref: random()};
          args.ref = shared.ref;
        }
        const data = await api('get_share_page_files_list', {...directory, page: page + 1, ...access()});
        return {...listing(data), ref: shared.ref};
      }
      case 'shareSize': {
        const data = await api('get_share_files_size', {...access(), ...ids(), download: args.download !== false});
        return {size: Number(data.totalFileSize ?? data.totalSize ?? data.fileSize ?? data.size)};
      }
      case 'restoreShare':
        return task(await api('restore_share', {...access(), ...ids(), parentId}));
      case 'import': {
        const accessToken = await getShareAccess();
        const fileIds = [];
        for(let current = 1; ; ++current) {
          const {items, skipped} = rows(await api('get_share_page_files_list', {...directory, page: current, parentId: '', accessToken}));
          if(skipped) fail('InvalidList');
          fileIds.push(...items.map((file) => file.id));
          if(items.length < 50) break;
          if(current >= 99) fail();
        }
        if(!fileIds.length) fail();
        return task(await api('restore_share', {accessToken, fileIds, parentId}));
      }
      case 'upload':
        if(args.offset && transfer?.vault !== args.vault) fail('Invalid');
        transfer = await upload(api, transfer, {name, parentId, ...args}, bytes, request, fail);
        if(transfer) transfer.vault = args.vault;
        return {done: !transfer};
      default: fail('Invalid');
    }
    return {};
  };
}

module.exports = {createClient};
