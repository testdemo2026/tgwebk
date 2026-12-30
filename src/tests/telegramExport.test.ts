import '@helpers/peerIdPolyfill';
import {createRequire} from 'node:module';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {AppMessagesManager} from '@appManagers/appMessagesManager';
import makeUploadFileManager from '@/tests/helpers/uploadFileManager';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import rootScope from '@lib/rootScope';
import type {ExportOptions} from '@lib/files/telegramExportRunner';

vi.mock('@components/popups/pickUser', () => ({showSharingPicker2Popup: vi.fn()}));
vi.mock('@components/wrappers/getPeerTitleText', () => ({default: async() => 'Fixture'}));
vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
const {createBridge} = createRequire(import.meta.url)('../../desktop/drive/bridge.cjs');
const {createExports} = createRequire(import.meta.url)('../../desktop/drive/telegramExports.cjs');
const block = 4 * 1024 * 1024;

it('runs both transfer modes through disk, upload scheduler, message confirmation and SQLite receipts', async() => {
  stubComponentGlobals();
  const {exportRunner} = await import('@lib/files/telegramExportRunner');
  const dir = mkdtempSync(join(tmpdir(), 'drive-export-'));
  const original = rootScope.managers;
  const user = rootScope.myId;
  let store = createExports(dir);
  const data = Buffer.alloc(2 * block + 37);
  for(let i = 0; i < data.length; i++) data[i] = (i + (i >>> 16)) % 251;
  const md5 = createHash('md5').update(data).digest('hex');
  const api = async(path: string) => path.includes('detail') ?
    {fileSize: data.length, md5, width: 800, height: 600, duration: 10} : {url: 'https://cdn.example/file'};
  let tail: Promise<void>;
  let atTail = false;
  const request = async(_: string, {headers}: {headers: {range: string}}) => {
    const [start, end] = headers.range.slice(6).split('-').map(Number);
    if(start >= block) {
      atTail = true;
      await tail;
    }
    return new Response(data.subarray(start, end + 1), {status: 206, headers: {'content-range': 'bytes ' + start + '-' + end + '/' + data.length}});
  };
  const dispatch = createBridge(async(url: string, init: {headers: {range: string}}) => {
    if(url.endsWith('/v1/user/me')) return Response.json({sub: 'owner'});
    if(url.endsWith('get_file_list')) return Response.json({data: {list: [
      {fileName: 'cover.jpg', fileId: 'ignore'}, {fileName: 'episode.mp4', fileId: 'file'}
    ]}});
    if(url.startsWith('https://cdn.example/')) return request(url, init);
    return Response.json({data: await api(url)});
  }, {load: async() => ({access_token: 'fixture'})}, {run: (...args: unknown[]) => store.run(...args)});
  const bridge = async(key: string, args: Record<string, unknown>) => structuredClone(await dispatch(key, structuredClone(args)));
  const {manager} = makeUploadFileManager();
  const parts: Buffer[] = [];
  const posted = new Map<number, any>();
  const messages = Object.create(AppMessagesManager.prototype);
  const target = {peerId: -100, threadId: 42, title: 'fixture'};
  let sent = 0;
  Object.assign(manager, {apiManager: {invokeApi: async(_: string, args: any) => {
    parts[args.file_part] = Buffer.from(args.bytes);
    return true;
  }}});
  Object.assign(messages, {
    canSendToPeer: async() => true,
    checkSendOptions: (options: any) => options.replyTo = {reply_to_msg_id: options.threadId},
    appPeersManager: {getInputPeerById: (id: number) => id, getPeerId: (id: number) => id},
    apiUpdatesManager: {processUpdateMessage: vi.fn()},
    requestMessagesById: async(_: number, ids: {id: number}[]) => ({
      messages: ids.map(({id}) => posted.get(id) || {_: 'messageEmpty', id})
    }),
    apiManager: {invokeApi: async(method: string, args: any) => {
      expect(method).toBe('messages.sendMedia');
      expect(args.peer).toBe(target.peerId);
      expect(args.reply_to.reply_to_msg_id).toBe(target.threadId);
      expect(args.media.attributes[0]._).toBe('documentAttributeVideo');
      expect(Buffer.concat(parts).equals(data)).toBe(true);
      const id = ++sent;
      const message = {_: 'message', id, peer_id: args.peer,
        reply_to: {_: 'messageReplyHeader', pFlags: {forum_topic: true}, reply_to_msg_id: target.threadId},
        media: {_: 'messageMediaDocument', document: {_: 'document', id: String(id + 100)}}};
      posted.set(id, message);
      return {_: 'updates', updates: [{_: 'updateMessageID', id, random_id: args.random_id}, {_: 'updateNewChannelMessage', message}]};
    }}
  });
  rootScope.myId = 8787;
  Object.defineProperty(rootScope, 'managers', {configurable: true, value: {appMessagesManager: messages, apiFileManager: manager, appPeersManager: {getStarsAmount: () => 0}}});
  vi.stubGlobal('guangya', bridge);
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {request: (_: string, run: () => void) => run()}});
  const runner = exportRunner();
  const {driveClient} = await import('@lib/files/guangya');
  const {downloads} = await import('@lib/files/activeDownloads');
  const client = driveClient(() => true);
  const uploads = () => downloads(rootScope.myId).filter(task => task.exportInfo);
  try {
    const files = await runner.scan([{id: 'folder', name: 'folder', folder: true}], () => true);
    expect(files).toHaveLength(1);
    for(const stream of [false, true]) {
      atTail = false;
      parts.length = 0;
      let release: () => void;
      tail = new Promise<void>(resolve => release = resolve);
      const {defaults, savePreferences} = await import('@lib/files/downloadPreferences');
      await savePreferences(rootScope.myId, {...defaults, fastUpload: stream});
      const options: ExportOptions = {keepCache: stream, stream, order: 'ascending', video: true, caption: true, force: false, poster: false};
      expect(await runner.check([...files, ...files], target, options, true)).toEqual(['', 'batch']);
      try {
        await vi.waitFor(() => expect(atTail).toBe(true), {timeout: 4000});
        if(stream) await vi.waitFor(() => expect(parts.length).toBe(8));
        else expect(parts).toHaveLength(0);
        await runner.list();
        expect(client.linkedDownloads()[0]).toMatchObject({toTelegram: true, status: 1, name: 'episode.mp4'});
        expect(uploads().filter(task => task.phase() === 'active')).toHaveLength(stream ? 1 : 0);
        expect(await runner.check(files, target, options)).toEqual(['queued']);
      } finally {
        release();
      }
      await vi.waitFor(async() => expect((await runner.list()).slice(-1)[0]).toMatchObject({state: 'done', uploaded: data.length}), {timeout: 5000});
      expect(readdirSync(dir).filter(name => name.endsWith('.part'))).toEqual([]);
      if(stream) expect(readFileSync(join(dir, 'Kept', 'episode.mp4')).equals(data)).toBe(true);
      else expect(readdirSync(dir)).not.toContain('Kept');
      store.close();
      store = createExports(dir);
      expect(await runner.check([{...files[0], id: 'copy', name: 'renamed.mp4'}], target, options)).toEqual(['saved']);
      expect(await runner.check(files, {...target, threadId: 43}, options)).toEqual(['']);
      expect(await runner.check(files, target, {...options, force: true})).toEqual(['']);
      posted.clear();
      expect(await runner.check(files, target, options)).toEqual(['']);
      console.log({stream, bytes: Buffer.concat(parts).length, parts: parts.length, mid: sent, md5});
    }
    expect(sent).toBe(2);
    const {default: start} = await import('@components/driveToTelegram');
    const {showSharingPicker2Popup} = await import('@components/popups/pickUser');
    const {exportDestination, exportSettingsFor} = await import('@lib/files/exportSettings');
    const destination = exportDestination(rootScope.myId);
    const items = [{id: 'file', name: 'episode.mp4'}];
    exportSettingsFor(rootScope.myId).update({stream: false});
    const {defaults, savePreferences} = await import('@lib/files/downloadPreferences');
    await savePreferences(rootScope.myId, {...defaults, uploadPoster: false, uploadCaption: true});
    try {
      vi.mocked(showSharingPicker2Popup).mockRejectedValueOnce(undefined);
      expect(await start(document, items, () => true)).toBeUndefined();
      expect(sent).toBe(2);
      destination.save(target);
      expect(await start(document, items, () => true)).toContain(target.title);
      expect(showSharingPicker2Popup).toHaveBeenCalledOnce();
      expect(document.querySelector('dialog')).toBeNull();
      await vi.waitFor(() => expect(sent).toBe(3), {timeout: 4000});
      await vi.waitFor(() => expect(uploads().filter(task => task.phase() === 'completed')).toHaveLength(3));
      expect(client.linkedDownloads().every(item => item.status === 2)).toBe(true);
      expect(uploads()[2].data).toMatchObject({upload: true, source: {peerId: target.peerId, mid: 3}});
      client.linkedDownloads()[0].control('cancel');
      await vi.waitFor(() => expect(client.linkedDownloads()).toHaveLength(2));
      expect(uploads()).toHaveLength(3);
      expect((await runner.list())[2].options.stream).toBe(false);
      uploads()[2].remove();
      await vi.waitFor(() => expect(uploads()).toHaveLength(2));
      expect(client.linkedDownloads()).toHaveLength(2);
      destination.save();
      vi.mocked(showSharingPicker2Popup).mockResolvedValueOnce(target);
      expect(await start(document, items, () => true)).toContain('已跳过');
      expect(showSharingPicker2Popup).toHaveBeenCalledTimes(2);
      expect(destination.read()).toBeUndefined();
      expect(sent).toBe(3);
    } finally {
      destination.save();
      localStorage.removeItem('drive.toTelegram.options.8787');
    }
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
    Object.defineProperty(rootScope, 'managers', {configurable: true, value: original});
    rootScope.myId = user;
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'locks');
  }
}, 20000);

it('migrates an unambiguous target once and prompts for conflicting drive targets', async() => {
  const {exportDestination} = await import('@lib/files/exportSettings');
  const target = {peerId: 123, threadId: 10, title: 'Movies'};
  const first = 'drive.export.target.[false,8331,"one"]';
  const second = 'drive.export.target.[false,8331,"two"]';
  const globalKey = 'drive.export.target.8331';
  try {
    localStorage.setItem(first, JSON.stringify(target));
    const destination = exportDestination(8331);
    expect(destination.read()).toEqual(target);
    destination.save();
    expect(exportDestination(8331).read()).toBeUndefined();
    localStorage.removeItem(globalKey);
    localStorage.setItem(second, JSON.stringify({...target, threadId: 11}));
    expect(destination.read()).toBeUndefined();
  } finally {
    for(const key of [first, second, globalKey]) localStorage.removeItem(key);
  }
});

it('uses numeric file names and preserves selection for the other two send modes', async() => {
  const {orderFiles} = await import('@lib/files/telegramExportRunner');
  const {exportSettingsFor, importSettingsFor, sendOrder} = await import('@lib/files/exportSettings');
  const files = [2, 10, 1].map(n => ({id: String(n), name: 'Episode ' + n, size: n, width: 0, height: 0, duration: 0}));
  expect(orderFiles(files, 'ascending').map(file => file.size)).toEqual([1, 2, 10]);
  expect(orderFiles(files, 'descending').map(file => file.size)).toEqual([10, 2, 1]);
  expect(orderFiles(files, 'selection').map(file => file.size)).toEqual([2, 10, 1]);
  expect(orderFiles(files, 'completion').map(file => file.size)).toEqual([2, 10, 1]);
  expect(sendOrder({ordered: true})).toBe('ascending');
  expect(sendOrder({ordered: false})).toBe('completion');
  expect(exportSettingsFor(4829).read()).toEqual({
    keepCache: false, stream: true, force: false
  });
  expect(importSettingsFor(4829).read()).toEqual({
    telegramKeepCache: false, telegramStream: true, telegramConfirm: false, telegramNotify: true,
    telegramDedup: true, telegramByChat: true, telegramByType: true
  });
});

it.each(['completion', 'selection', 'ascending', 'descending'] as const)('sends concurrent uploads in %s order', async(order) => {
  stubComponentGlobals();
  const {exportRunner, resetExports, orderFiles} = await import('@lib/files/telegramExportRunner');
  const original = rootScope.managers;
  const user = rootScope.myId;
  rootScope.myId = 9231;
  resetExports(rootScope.myId);
  const files = [2, 10, 1].map(n => ({id: String(n), name: 'Episode ' + n, size: n, width: 0, height: 0, duration: 0}));
  const jobs = orderFiles(files, order).map((file, i) => ({
    id: file.id, file: {...file, size: i ? i : 100}, batch: 'batch', state: 'queued', uploaded: 0, offset: 0,
    options: {order, video: false}, target: {peerId: 123, title: 'Movies'}
  }));
  const sent: string[] = [];
  let release: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  let pump: Promise<void>;
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {
    request: (_: string, run: () => Promise<void>) => pump = run()
  }});
  Object.defineProperty(rootScope, 'managers', {configurable: true, value: {
    appMessagesManager: {
      canSendToPeer: () => true,
      sendDriveVideo: ({file}: {file: {name: string}}) => ({mid: sent.push(file.name)})
    },
    appPeersManager: {getStarsAmount: () => 0},
    apiFileManager: {
      configureUploads: vi.fn(),
      driveUploadLimit: () => 1024,
      feedDriveUpload: async(id: string) => {
        if(id === jobs[0].id) await gate;
        return {_: 'inputFile'};
      },
      cancelDriveUpload: async() => {}
    }
  }});
  vi.stubGlobal('guangya', async(_: string, {action, id}: {action: string, id: string}) => {
    const job = jobs.find(item => item.id === id);
    const owner = 'fixture';
    if(action === 'list') return {owner, jobs: structuredClone(jobs)};
    if(action === 'start') job.state = 'running';
    if(action === 'read') return {owner, bytes: new Uint8Array(job.file.size)};
    if(action === 'progress') job.uploaded = job.file.size;
    if(action === 'complete') job.state = 'done';
    return {owner};
  });
  const names = jobs.map(job => job.file.name);
  try {
    exportRunner().wake();
    try {
      if(order === 'completion') await vi.waitFor(() => expect(sent).toEqual(names.slice(1)));
      else {
        await vi.waitFor(() => expect(jobs[1].uploaded).toBe(1));
        expect(sent).toEqual([]);
      }
    } finally {
      release();
      await pump;
    }
    expect(sent).toEqual(order === 'completion' ? [names[1], names[2], names[0]] : names);
  } finally {
    resetExports(rootScope.myId);
    Object.defineProperty(rootScope, 'managers', {configurable: true, value: original});
    rootScope.myId = user;
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'locks');
  }
});
