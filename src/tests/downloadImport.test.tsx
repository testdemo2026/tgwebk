import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {SuperTabProvider} from '@components/solidJsTabs/superTabProvider';
import type SliderSuperTab from '@components/sliderTab';
import {downloadModeKey} from '@lib/files/downloadMode';
import {defaults, readPreferences, savePreferences} from '@lib/files/downloadPreferences';
import rootScope from '@lib/rootScope';

const choose = vi.hoisted(() => vi.fn());
vi.mock('@lib/files/downloadPreferences', async(importOriginal) => ({
  ...await importOriginal<typeof import('@lib/files/downloadPreferences')>(),
  pickDirectory: choose,
  chooseFolder: choose
}));

const downloadBatch = vi.hoisted(() => vi.fn());
vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
vi.mock('@lib/appDownloadManager', () => ({default: {downloadBatch}}));

let Center: typeof import('@components/sidebarLeft/tabs/downloadCenter').default;
beforeAll(async() => {
  stubComponentGlobals();
  registerHotReloadGuard({toastNew: vi.fn()});
  Center = (await import('@components/sidebarLeft/tabs/downloadCenter')).default;
});

const row = (id: number) => ({type: 'message', id, file: id + '.jpg'});
let dispose: () => void;
function open(text: string, getChatImportPage = vi.fn(), both = false) {
  const self = {managers: {
    appPeersManager: {getPeer: (id: number) => id < 0 ? {_: 'channel', title: 'Example'} : both && {_: 'user', first_name: 'Person'}},
    appMessagesManager: {getChatImportPage}
  }} as unknown as SliderSuperTab;
  const parent = document.body.appendChild(document.createElement('div'));
  dispose = render(() => <Provider><SuperTabProvider self={self}><Center /></SuperTabProvider></Provider>, parent);
  if(text === undefined) return parent;
  const input = parent.querySelector<HTMLInputElement>('input[type=file]');
  const pick = vi.spyOn(input, 'click');
  parent.querySelector<HTMLElement>('.row').click();
  expect(pick).toHaveBeenCalledOnce();
  Object.defineProperty(input, 'files', {value: [{name: 'export.json', text: async() => text}]});
  input.dispatchEvent(new Event('change', {bubbles: true}));
  return parent;
}

describe('JSON download import', () => {
  afterEach(() => {
    dispose?.();
    document.body.replaceChildren();
    document.documentElement.dir = '';
    localStorage.removeItem(downloadModeKey(rootScope.myId));
    downloadBatch.mockClear();
  });

  it.each(['ltr', 'rtl'])('checks pages and queues only selected server media in %s', async(dir) => {
    document.documentElement.dir = dir;
    const messages = [...Array.from({length: 101}, (_, i) => row(i + 1)), row(2), row(-1), {...row(102), file: ''}];
    const first = {...row(2), media: {id: 'a'}};
    const last = {...row(101), media: {id: 'b'}};
    const page = vi.fn().mockResolvedValueOnce([first, {...row(1), file: 'changed.jpg'}]).mockResolvedValueOnce([last]);
    const parent = open(JSON.stringify({id: 44, messages}), page);
    const boxes = () => parent.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    await vi.waitFor(() => expect(boxes()).toHaveLength(2));
    expect(page.mock.calls.map(([peer, ids]) => [peer, ids.length])).toEqual([[-44, 100], [-44, 1]]);
    expect(downloadBatch).not.toHaveBeenCalled();
    boxes()[0].click();
    const buttons = parent.querySelectorAll<HTMLButtonElement>('button.btn-primary');
    buttons[buttons.length - 2].click();
    await vi.waitFor(() => expect(downloadBatch).toHaveBeenCalledWith([last], undefined));
    expect(boxes()).toHaveLength(0);
  });

  it('applies deselect all across pages and retains individual selections', async() => {
    const messages = Array.from({length: 9}, (_, i) => row(i + 1));
    const parent = open(JSON.stringify({id: 44, messages}), vi.fn().mockResolvedValue(messages));
    await vi.waitFor(() => expect(parent.querySelectorAll('input[type=checkbox]')).toHaveLength(5));
    const [, toggle, back, next, start] = parent.querySelectorAll<HTMLButtonElement>('button.btn-primary');
    toggle.click();
    expect(start.disabled).toBe(true);
    next.click();
    const last = parent.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(last.checked).toBe(false);
    last.click();
    back.click();
    expect(parent.querySelectorAll('input:checked')).toHaveLength(0);
    start.click();
    await vi.waitFor(() => expect(downloadBatch).toHaveBeenCalledWith([row(6)], undefined));
  });

  it('rejects non-JSON and multiple drops before reading, then downloads only the size matches', async() => {
    const messages = [row(1), row(2)];
    const page = vi.fn().mockResolvedValue(messages.map((item) => ({
      ...item, media: {_: 'document', size: item.id * 1024 ** 2}
    })));
    const parent = open(undefined, page);
    const target = parent.querySelector('[data-download-drop]');
    const text = vi.fn(async() => JSON.stringify({id: 44, messages}));
    function drop(...names: string[]) {
      const event = new Event('drop', {bubbles: true, cancelable: true});
      Object.defineProperty(event, 'dataTransfer', {value: {files: names.map((name) => ({name, text}))}});
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    drop('export.json.txt');
    drop('a.json', 'b.json');
    expect(text).not.toHaveBeenCalled();
    expect(parent.querySelector('[role=alert]')).toBeTruthy();
    drop('export.JSON');
    await vi.waitFor(() => expect(parent.querySelectorAll('input:checked')).toHaveLength(2));
    const min = parent.querySelector<HTMLInputElement>('input[type=number]');
    min.value = '1';
    min.dispatchEvent(new Event('input', {bubbles: true}));
    expect(parent.querySelectorAll('input:checked')).toHaveLength(1);
    const buttons = parent.querySelectorAll<HTMLButtonElement>('button.btn-primary');
    expect(buttons).toHaveLength(4);
    buttons[0].click();
    buttons[2].click();
    await vi.waitFor(() => expect(downloadBatch).toHaveBeenCalledOnce());
    expect(downloadBatch.mock.calls[0][0].map((item: {id: number}) => item.id)).toEqual([2]);
  });

  it('waits for disambiguation and stops scanning on cancel', async() => {
    const messages = Array.from({length: 101}, (_, i) => row(i + 1));
    let finish: (items: unknown[]) => void;
    const page = vi.fn(() => new Promise((resolve) => finish = resolve));
    const parent = open(JSON.stringify({id: 44, messages}), page, true);
    await vi.waitFor(() => expect(parent.textContent).toContain('Person'));
    expect(page).not.toHaveBeenCalled();
    parent.querySelectorAll<HTMLElement>('.row')[1].click();
    expect(page).toHaveBeenCalledWith(44, expect.any(Array));
    parent.querySelector('button').click();
    finish([row(1)]);
    await Promise.resolve();
    expect(page).toHaveBeenCalledOnce();
    expect(downloadBatch).not.toHaveBeenCalled();
  });

  it('keeps the selection on permission denial and saves the folder only on confirmation', async() => {
    localStorage.setItem(downloadModeKey(rootScope.myId), '1');
    const requestPermission = vi.fn().mockResolvedValueOnce('denied').mockResolvedValueOnce('granted');
    const destination = {name: 'Media'};
    Object.defineProperty(destination, 'requestPermission', {value: requestPermission});
    choose.mockResolvedValue({destination, destinationPath: 'D:/Media'});
    const parent = open(JSON.stringify({id: 44, messages: [row(1)]}), vi.fn().mockResolvedValue([row(1)]));
    try {
      await vi.waitFor(() => expect(parent.querySelector('input[type=checkbox]')).toBeTruthy());
      parent.querySelector<HTMLElement>('div.row .row-subtitle').click();
      await vi.waitFor(() => expect(parent.textContent).toContain('D:/Media'));
      const buttons = parent.querySelectorAll<HTMLButtonElement>('button.btn-primary');
      const start = buttons[buttons.length - 2];
      start.click();
      await vi.waitFor(() => expect(start.disabled).toBe(false));
      expect(downloadBatch).not.toHaveBeenCalled();
      expect((await readPreferences(rootScope.myId)).destination).toBeUndefined();
      start.click();
      await vi.waitFor(() => expect(downloadBatch).toHaveBeenCalledOnce());
      expect((await readPreferences(rootScope.myId)).destinationPath).toBe('D:/Media');
    } finally {
      await savePreferences(rootScope.myId, defaults);
    }
  });

  it.each(['{', '{"id":0,"messages":[]}', '{"id":1,"messages":[{"id":1,"file":""}]}'])('rejects invalid or empty exports %s', async(text) => {
    const page = vi.fn();
    const parent = open(text, page);
    await Promise.resolve();
    expect(parent.querySelector('[role=status]')).toBeTruthy();
    expect(page).not.toHaveBeenCalled();
    expect(downloadBatch).not.toHaveBeenCalled();
  });
});
