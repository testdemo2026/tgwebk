import {expect, it, vi} from 'vitest';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import type {MyMessage} from '@appManagers/appMessagesManager';

vi.mock('@lib/files/downloadPreferences', () => ({readPreferences: async() => ({partSize: 1048576, threads: 4, tasks: 2, pool: 8})}));
vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));

it('queues an album, continues reading after closing the dialog and clears only selected records', async() => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {openTransfers} = await import('@components/telegramTransfers');
  const previous = rootScope.myId;
  const previousManagers = rootScope.managers;
  rootScope.myId = 8234;
  const read = vi.fn(async() => new Uint8Array([1, 2, 3]));
  Object.defineProperty(rootScope, 'managers', {value: {appMessagesManager: {readTelegramTransfer: read}}, configurable: true});
  const records: {name: string, id: string, size: number, date: number}[] = [];
  let submitted: {name: string, source: string}[];
  let received: Uint8Array;
  let release: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  const bridge = vi.fn(async(_key, args, bytes) => {
    if(args.op === 'files') return {items: [{folder: true, name: 'Films', id: 'dir'}]};
    if(args.action === 'check') return {skipped: 0};
    if(args.action === 'add') {
      submitted = args.files;
      return {active: true, skipped: 0};
    }
    if(args.action === 'plan') return received ? {active: false, jobs: []} :
      {active: true, jobs: [{...submitted[0], id: '1', phase: 'download', offset: 0}]};
    if(args.action === 'step') {
      await gate;
      if(!bytes) return {active: true, read: {...submitted[0], id: '1', offset: 0}};
      received = bytes;
      submitted.forEach((file, index) => records.push({...file, id: String(index), size: 3, date: Date.now()}));
      return {active: false};
    }
    if(args.action === 'clear') {
      for(const id of args.ids) records.splice(records.findIndex(row => row.id === id), 1);
      return {};
    }
    return {records: [...records], jobs: []};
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
    await click('Films');
    await click('开始转存');
    await click('关闭');
    expect(document.querySelector('dialog')).toBeNull();
    release();
    await vi.waitFor(() => expect(received).toEqual(new Uint8Array([1, 2, 3])));
    expect(submitted.map(f => f.source)).toEqual(['document:555', 'photo:88:y']);
    expect(bridge.mock.calls.find(([, args]) => args.action === 'add')[1].parentId).toBe('dir');
    expect(read).toHaveBeenCalledWith(-12, 22, 'document:555', 3, 0, 524288, 8);
    openTransfers();
    await click('去重记录 2');
    await click('清除');
    await vi.waitFor(() => expect(records.map(row => row.id)).toEqual(['1']));
    await click('关闭');
  } finally {
    rootScope.myId = previous;
    Object.defineProperty(rootScope, 'managers', {value: previousManagers, configurable: true});
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('keeps ordered cursors across scheduler turns (fast=%s)', async(fast) => {
  stubComponentGlobals();
  const {default: rootScope} = await import('@lib/rootScope');
  const {startTransfers} = await import('@lib/files/transferRunner');
  const previous = rootScope.myId;
  const previousManagers = rootScope.managers;
  rootScope.myId = 8235;
  const part = 524288;
  const job = {id: 'test', peerId: -12, mid: 22, source: 'document:123', size: part * 20, offset: 0, phase: 'download', part, fast};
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
      return {active: !finished, jobs: finished ? [] : [{...job}]};
    }
    received.push(bytes[0]);
    if(received.length === 8) boundary = requested.length;
    job.offset += part;
    return {active: true, read: job.offset < job.size && {...job}};
  });
  try {
    startTransfers(true);
    await vi.waitFor(() => expect(finished).toBe(true));
    const sequence = Array.from({length: 20}, (_, i) => i);
    expect(requested).toEqual(sequence);
    expect(received).toEqual(sequence);
    expect(boundary).toBe(fast ? 11 : 8);
  } finally {
    rootScope.myId = previous;
    Object.defineProperty(rootScope, 'managers', {value: previousManagers, configurable: true});
    vi.unstubAllGlobals();
  }
});
