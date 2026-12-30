import {expect, it, vi} from 'vitest';
import {downloadModeKey} from '@lib/files/downloadMode';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import type {MyMessage} from '@appManagers/appMessagesManager';

vi.mock('@lib/files/downloadPreferences', () => ({readPreferences: async() => ({partSize: 1048576, threads: 4, tasks: 2, pool: 8})}));
vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));

vi.mock('@components/wrappers/getPeerTitleText', () => ({default: async() => '电影/频道'}));

it.each([false, true])('queues with the account download mode (fast=%s) independently of folder grouping', async fast => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {openTransfers} = await import('@components/telegramTransfers');
  const {hideToast} = await import('@components/toast');
  const previous = rootScope.myId;
  rootScope.myId = 8236;
  const bridge = vi.fn(async(_key, args) => ({owner: 'drive', skipped: 0, active: false}));
  vi.stubGlobal('guangya', bridge);
  const path = [{id: 'root', name: '收藏'}];
  localStorage.setItem('guangya.destination.drive.8236', JSON.stringify(path));
  const docs = ['movie.mp4', 'PIC.JPG', 'song.mp3', 'book.pdf', 'pack.7z', 'app.apk', 'test.xyz', 'movie.bin'].map((name, i) => ({
    _: 'message', peerId: -12, mid: i + 1, pFlags: {}, media: {_: 'messageMediaDocument', document: {
      _: 'document', id: String(i + 1), size: 10, file_name: name, attributes: [] as never[], mime_type: i === 7 ? 'video/mp4' : ''
    }}
  })) as unknown as MyMessage[];
  try {
    localStorage.setItem(downloadModeKey(rootScope.myId), fast ? '1' : '0');
    for(const settings of [{}, {telegramByChat: false}, {telegramByType: false}, {telegramByChat: false, telegramByType: false}]) {
      bridge.mockClear();
      localStorage.setItem('guangya.settings.8236', JSON.stringify({...settings, telegramKeepCache: fast}));
      openTransfers(docs);
      await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.action === 'add')).toBe(true));
      expect(document.querySelector('dialog')).toBeNull();
      const args = bridge.mock.calls.find(([, args]) => args.action === 'add')[1];
      expect(args).toMatchObject({path, organize: true, force: false, stream: true, keepCache: fast, fast, part: fast ? 1048576 : undefined});
      expect(args.files.map((f: {folders: string[]}) => f.folders)).toEqual(
        ['视频', '图片', '音频', '文档', '压缩包', '应用程序', '其他', '视频'].map(category =>
          [settings.telegramByChat !== false && '电影_频道', settings.telegramByType !== false && category].filter(Boolean)));
    }
  } finally {
    hideToast();
    localStorage.removeItem(downloadModeKey(rootScope.myId));
    localStorage.removeItem('guangya.settings.8236');
    localStorage.removeItem('guangya.destination.drive.8236');
    rootScope.myId = previous;
    vi.unstubAllGlobals();
  }
});

it('queues an album, continues reading after the confirmation dialog closes', async() => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {openTransfers} = await import('@components/telegramTransfers');
  const previous = rootScope.myId;
  const previousManagers = rootScope.managers;
  rootScope.myId = 8234;
  localStorage.setItem('guangya.settings.8234', JSON.stringify({telegramConfirm: true, telegramStream: false}));
  const read = vi.fn(async() => new Uint8Array([1, 2, 3]));
  Object.defineProperty(rootScope, 'managers', {value: {appMessagesManager: {readTelegramTransfer: read}}, configurable: true});
  let submitted: {name: string, source: string}[];
  let fast: boolean;
  let received: Uint8Array;
  let release: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  const bridge = vi.fn(async(_key, args, bytes) => {
    if(args.op === 'files') return {items: [{folder: true, name: 'Films', id: 'dir'}]};
    if(args.action === 'check') return {skipped: 0};
    if(args.action === 'add') {
      submitted = args.files;
      fast = args.fast;
      return {active: true, skipped: 0};
    }
    if(args.action === 'plan') return received ? {active: false, jobs: []} :
      {active: true, jobs: [{...submitted[0], fast, id: '1', phase: 'download', offset: 0}]};
    if(args.action === 'step') {
      await gate;
      if(!bytes) return {active: true, read: {...submitted[0], id: '1', offset: 0}};
      received = bytes;
      return {active: false};
    }
    return {jobs: []};
  });
  vi.stubGlobal('guangya', bridge);
  vi.stubGlobal('confirm', () => true);
  if(!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function() {this.open = true;};
    HTMLDialogElement.prototype.close = function() {this.dispatchEvent(new Event('close'));};
  }
  const click = async(text: string) => {
    const target = await vi.waitFor(() => {
      const el = Array.from(document.querySelectorAll('dialog button')).find(b => b.textContent.trim() === text || b.getAttribute('aria-label') === text || b.textContent.includes(text) && text !== '清除') as HTMLButtonElement;
      expect(el?.matches(':disabled'), text + ' ' + document.body.textContent).toBe(false);
      return el;
    });
    target.click();
  };
  try {
    const base = {_: 'message', pFlags: {}, peerId: -12, mid: 22};
    const doc = {...base, media: {_: 'messageMediaDocument', document: {
      _: 'document', id: '555', size: 3, file_name: 'test.mp4', attributes: [] as never[]
    }}};
    const photo = {...base, mid: 23, media: {_: 'messageMediaPhoto', photo: {
      _: 'photo', id: '88', sizes: [{_: 'photoSize', type: 's', size: 1}, {_: 'photoSize', type: 'y', size: 3}]
    }}};
    openTransfers([doc, photo, {...doc, pFlags: {noforwards: true}}] as unknown as MyMessage[]);
    expect(Array.from(document.querySelectorAll('dialog button[aria-pressed=true]')).some(b => b.textContent === '下载后上传')).toBe(true);
    await click('边下边传');
    await click('Films');
    await click('开始转存');
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull());
    expect(document.querySelector('dialog')).toBeNull();
    release();
    await vi.waitFor(() => expect(received).toEqual(new Uint8Array([1, 2, 3])));
    expect(submitted.map(f => f.source)).toEqual(['document:555', 'photo:88:y']);
    expect(bridge.mock.calls.find(([, args]) => args.action === 'add')[1].path[0].id).toBe('dir');
    expect(bridge.mock.calls.find(([, args]) => args.action === 'add')[1].stream).toBe(true);
    expect(fast).toBe(false);
    expect(read).toHaveBeenCalledWith(-12, 22, 'document:555', 3, 0, 524288, undefined);
  } finally {
    localStorage.removeItem('guangya.settings.8234');
    rootScope.myId = previous;
    Object.defineProperty(rootScope, 'managers', {value: previousManagers, configurable: true});
    vi.unstubAllGlobals();
  }
});

it.each([[false, false], [true, false], [false, true], [true, true]])('keeps ordered cursors across scheduler turns (fast=%s, stream=%s)', async(fast, stream) => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {startTransfers} = await import('@lib/files/transferRunner');
  const previous = rootScope.myId;
  const previousManagers = rootScope.managers;
  rootScope.myId = 8235;
  const part = 524288;
  const job = {id: 'test', peerId: -12, mid: 22, source: 'document:123', size: part * 20, offset: 0, phase: 'download', part, fast, stream};
  let prefixAt: number;
  let release: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  const requested: number[] = [];
  const received: number[] = [];
  let boundary: number;
  let finished = false;
  const read = async(_peer: number, _mid: number, _source: string, _size: number, offset: number) => {
    requested.push(offset / part);
    return new Uint8Array([offset / part]);
  };
  Object.defineProperty(rootScope, 'managers', {value: {appMessagesManager: {readTelegramTransfer: read}}, configurable: true});
  vi.stubGlobal('guangya', async(_key: string, args: {action: string}, bytes?: Uint8Array) => {
    if(args.action === 'plan') {
      finished = job.offset === job.size;
      const jobs = finished ? [] : [{...job}];
      if(stream && job.offset === 10 * part && !prefixAt) {
        return {active: true, jobs: [{...job, phase: 'upload', prefix: true, uploaded: 0}, ...jobs]};
      }
      return {active: !finished, jobs};
    }
    if(args.action === 'prefix') {
      prefixAt = received.length;
      await gate;
      return {active: true};
    }
    if(args.action === 'list') return {jobs: [] as never[]};
    received.push(bytes[0]);
    if(received.length === 11) release();
    if(received.length === 8) boundary = requested.length;
    job.offset += part;
    return {active: true, read: job.offset < job.size && {...job}};
  });
  try {
    startTransfers();
    await vi.waitFor(() => expect(finished).toBe(true));
    const sequence = Array.from({length: 20}, (_, i) => i);
    expect(requested).toEqual(sequence);
    expect(received).toEqual(sequence);
    // Seven committed parts plus two windows of four, including the pending write.
    expect(boundary).toBe(fast ? 7 + 2 * 4 : 8);
    expect(prefixAt).toBe(stream ? 10 : undefined);
  } finally {
    release();
    rootScope.myId = previous;
    Object.defineProperty(rootScope, 'managers', {value: previousManagers, configurable: true});
    vi.unstubAllGlobals();
  }
});

it('holds fast reads while a prefix is stalled and releases them on receipts or fallback', async() => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {startTransfers} = await import('@lib/files/transferRunner');
  const previous = rootScope.myId;
  const previousManagers = rootScope.managers;
  rootScope.myId = 8235;
  const part = 1048576;
  const job = {id: 'paced', phase: 'download', part, fast: true, stream: true, size: 45 * part, offset: 0, uploaded: 0, deferred: false};
  const requested: number[] = [];
  const read = async(_peer: number, _mid: number, _source: string, _size: number, offset: number) => {
    requested.push(offset / part);
    return Uint8Array.of(1);
  };
  Object.defineProperty(rootScope, 'managers', {value: {appMessagesManager: {readTelegramTransfer: read}}, configurable: true});
  let finished = false;
  vi.stubGlobal('guangya', async(_key: string, args: {action: string}) => {
    if(args.action === 'list') return {jobs: [] as Array<typeof job>};
    if(args.action === 'plan') {
      finished = job.offset === job.size;
      return {active: !finished, jobs: finished ? [] : [{...job}]};
    }
    job.offset += part;
    return {active: true, read: job.offset < job.size && {...job}};
  });
  try {
    startTransfers();
    await vi.waitFor(() => expect(job.offset).toBe(25 * part));
    expect(requested).toHaveLength(25);
    job.uploaded = 5 * part;
    await vi.waitFor(() => expect(job.offset).toBe(30 * part));
    expect(requested).toHaveLength(30);
    job.deferred = true;
    await vi.waitFor(() => expect(finished).toBe(true));
    expect(requested).toEqual(Array.from({length: 45}, (_, i) => i));
  } finally {
    rootScope.myId = previous;
    Object.defineProperty(rootScope, 'managers', {value: previousManagers, configurable: true});
    vi.unstubAllGlobals();
  }
});

it('extracts transferable files for platform-unrelated restrictions, progressive photos, rich messages, and webpage media', async() => {
  const {telegramTransfer} = await import('@appManagers/utils/messages/telegramTransfer');
  const base = {_: 'message', pFlags: {}, peerId: -1001, mid: 10};
  const doc = {_: 'document', id: '901', dc_id: 2, access_hash: '1', file_reference: new Uint8Array([1]), size: 4096, mime_type: 'video/mp4', attributes: [] as never[]};

  const iosRestricted = {
    ...base,
    restriction_reason: [{_: 'restrictionReason', platform: 'ios', reason: 'terms', text: 'iOS only'}],
    media: {_: 'messageMediaDocument', document: doc}
  } as unknown as MyMessage;
  expect(telegramTransfer(iosRestricted)?.file).toMatchObject({source: 'document:901', size: 4096});

  const webRestricted = {
    ...base,
    restriction_reason: [{_: 'restrictionReason', platform: 'all', reason: 'terms', text: 'Restricted'}],
    media: {_: 'messageMediaDocument', document: doc}
  } as unknown as MyMessage;
  expect(telegramTransfer(webRestricted)).toBeUndefined();

  const progressivePhoto = {
    ...base,
    mid: 11,
    media: {
      _: 'messageMediaPhoto',
      photo: {
        _: 'photo', id: '77', dc_id: 2, access_hash: '2', file_reference: new Uint8Array([2]),
        sizes: [{_: 'photoSizeProgressive', type: 'y', w: 1280, h: 720, sizes: [1000, 5000, 12345]}]
      }
    }
  } as unknown as MyMessage;
  expect(telegramTransfer(progressivePhoto)?.file).toMatchObject({source: 'photo:77:y', size: 12345});

  const richVideo = {
    ...base,
    mid: 12,
    rich_message: {
      _: 'richMessage',
      blocks: [{_: 'pageBlockVideo', pFlags: {}, video_id: '901'}],
      documents: [doc],
      photos: [] as never[]
    }
  } as unknown as MyMessage;
  expect(telegramTransfer(richVideo)?.file).toMatchObject({source: 'document:901', size: 4096});

  const webpageVideo = {
    ...base,
    mid: 13,
    media: {_: 'messageMediaWebPage', webpage: {_: 'webPage', id: '1', document: doc}}
  } as unknown as MyMessage;
  expect(telegramTransfer(webpageVideo)?.file).toMatchObject({source: 'document:901', size: 4096});
});
