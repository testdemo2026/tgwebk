import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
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

let ImportSection: typeof import('@components/sidebarLeft/tabs/downloadImport').DownloadImportSection;
beforeAll(async() => {
  stubComponentGlobals();
  registerHotReloadGuard({toastNew: vi.fn()});
  ImportSection = (await import('@components/sidebarLeft/tabs/downloadImport')).DownloadImportSection;
});

const row = (id: number) => ({type: 'message', id, file: id + '.jpg'});
let dispose: () => void;
function open(text: string, getChatImportPage = vi.fn(), both = false) {
  const self = {managers: {
    appPeersManager: {getPeer: (id: number) => id < 0 ? {_: 'channel', title: 'Example'} : both && {_: 'user', first_name: 'Person'}},
    appMessagesManager: {getChatImportPage}
  }} as unknown as SliderSuperTab;
  const parent = document.body.appendChild(document.createElement('div'));
  dispose = render(() => <Provider><ImportSection managers={self.managers} /></Provider>, parent);
  if(text === undefined) return parent;
  const input = parent.querySelector<HTMLInputElement>('input[type=file]');
  const pick = vi.spyOn(input, 'click');
  parent.querySelector<HTMLButtonElement>('button[data-download-drop]').click();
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
    const over = new Event('dragover', {bubbles: true, cancelable: true});
    Object.defineProperty(over, 'dataTransfer', {value: {}});
    target.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(target.getAttribute('data-dragging')).toBe('true');
    target.dispatchEvent(new Event('dragleave'));
    expect(target.getAttribute('data-dragging')).toBe('false');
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

  it('keeps queue controls and progress out of the import section', async() => {
    const {registerDownload} = await import('@lib/files/activeDownloads');
    const task = registerDownload(rootScope.myId, {name: 'active.mp4', size: 1000, mediaId: '990', fast: false});
    task.start();
    try {
      const parent = open(undefined);
      expect(parent.textContent).toContain('Downloads.Import');
      expect(parent.textContent).not.toContain('Downloads.Center');
      expect(parent.querySelector('article, progress, button[aria-pressed]')).toBeNull();
      expect(parent.textContent).not.toMatch(/active\.mp4|Downloads\.(Select|PauseAll|CancelAll|Empty)/);
      expect(task.phase()).toBe('active');
    } finally {
      task.remove();
    }
  });

  it('controls the live queue without a sidebar or a settings entry and keeps downloading on close', async() => {
    const {DownloadList} = await import('@components/sidebarLeft/tabs/downloadCenter');
    const {registerDownload} = await import('@lib/files/activeDownloads');
    const parent = document.body.appendChild(document.createElement('div'));
    const task = registerDownload(rootScope.myId, {name: 'clip.mp4', size: 1000, mediaId: '987', fast: true});
    const failed = registerDownload(rootScope.myId, {name: 'failed.zip', size: 300, mediaId: '988', fast: true});
    failed.set('failed');
    const done = registerDownload(rootScope.myId, {name: 'done.jpg', size: 20, mediaId: '989', fast: true});
    done.set('completed');
    task.start();
    task.retry = () => task.start();
    dispose = render(() => <Provider><DownloadList managers={{} as SliderSuperTab['managers']} close={vi.fn()} /></Provider>, parent);
    try {
      task.update({done: 500, total: 1000, offset: 0, fileName: 'clip.mp4'}, task.progress().at + 500);
      expect(parent.querySelector('progress')?.value).toBe(500);
      expect(parent.textContent).not.toContain('Transfers.Settings');
      expect(parent.querySelector('[data-download-drop], input[type=file]')).toBeNull();
      expect(parent.textContent).not.toContain('Downloads.HintResume');
      expect(parent.textContent).not.toContain('Downloads.Import');
      expect(parent.querySelectorAll('article')).toHaveLength(3);
      const click = (label: string) => Array.from(parent.querySelectorAll<HTMLElement>('button, label')).find(b => b.textContent.includes(label)).click();
      expect(parent.querySelectorAll('button[aria-pressed]')).toHaveLength(9);
      click('Transfers.Upload');
      expect(parent.querySelectorAll('article')).toHaveLength(0);
      click('Transfers.Download');
      expect(parent.querySelectorAll('article')).toHaveLength(3);
      click('Downloads.Completed');
      expect(parent.textContent).toContain('done.jpg');
      expect(parent.querySelector('article small').textContent).toContain('Downloads.Fast');
      expect(parent.textContent).toContain('Downloads.Clear');
      expect(parent.textContent).not.toContain('Downloads.CancelAll');
      click('Downloads.ActiveTab');
      expect(parent.textContent).not.toContain('failed.zip');
      click('Downloads.Select');
      click('Downloads.PauseSelected');
      expect(task.phase()).toBe('paused');
      expect(failed.phase()).toBe('failed');
      expect(parent.textContent).toContain('Downloads.NoMatches');
      click('Downloads.Paused');
      click('Downloads.Select');
      click('Downloads.ResumeSelected');
      expect(task.phase()).toBe('active');
      task.set('waiting');
      click('Downloads.Queued');
      expect(parent.textContent).toContain('clip.mp4');
      expect(parent.textContent).not.toContain('failed.zip');
      click('Downloads.FailedTab');
      expect(parent.textContent).not.toContain('clip.mp4');
      expect(parent.textContent).toContain('failed.zip');
      click('Drive.Everything');
      click('Downloads.PauseAll');
      expect(task.phase()).toBe('paused');
      click('Downloads.ResumeAll');
      expect(task.phase()).toBe('active');
      dispose();
      expect(task.phase()).toBe('active');
    } finally {
      task.remove();
      failed.remove();
      done.remove();
    }
  });

  it('manages individual rows, mixed selections and retries within the visible queue', async() => {
    const {DownloadList} = await import('@components/sidebarLeft/tabs/downloadCenter');
    const {registerDownload} = await import('@lib/files/activeDownloads');
    const parent = document.body.appendChild(document.createElement('div'));
    const first = registerDownload(rootScope.myId, {name: 'a.mp4', size: 1000, mediaId: '991', fast: true, partSize: 512});
    const second = registerDownload(rootScope.myId, {name: 'b.mp4', size: 1000, mediaId: '992', fast: false});
    first.prioritize = vi.fn();
    first.retry = () => first.start();
    second.retry = () => second.start();
    second.set('failed');
    const speed = vi.fn();
    dispose = render(() => <Provider><DownloadList managers={{} as SliderSuperTab['managers']} close={vi.fn()} onSpeed={speed} /></Provider>, parent);
    const click = (key: string) => parent.querySelector<HTMLButtonElement>(`[aria-label="Downloads.${key}"]`).click();
    try {
      const modes = () => Array.from(parent.querySelectorAll('article [data-fast]'), el => el.textContent);
      expect(modes()).toEqual(['Downloads.Fast', 'Downloads.Normal']);
      click('StartNext');
      expect(first.prioritize).toHaveBeenCalledOnce();
      click('Pause');
      expect(first.phase()).toBe('paused');
      expect(modes()).toEqual(['Downloads.Fast', 'Downloads.Normal']);
      click('Continue');
      first.update({done: 250, total: 1000, offset: 0, fileName: 'a.mp4'}, first.progress().at + 500);
      expect(speed).toHaveBeenLastCalledWith(500);
      expect(parent.textContent).toContain('25%');
      expect(parent.textContent).toContain('Downloads.Remaining');
      parent.querySelector<HTMLElement>('article label').click();
      expect(parent.textContent).toContain('Downloads.Deselect');
      expect(parent.textContent).not.toContain('Downloads.ResumeSelected');
      parent.querySelector<HTMLElement>('label').click();
      expect(parent.textContent).toContain('Downloads.ResumeSelected');
      parent.querySelector<HTMLElement>('label').click();
      click('RetryFailed');
      expect(second.phase()).toBe('active');
      second.pause();
      click('Restart');
      expect(second.phase()).toBe('active');
      click('CancelTask');
      expect(parent.querySelectorAll('article')).toHaveLength(1);
      expect(second.phase()).toBe('active');
    } finally {
      first.remove();
      second.remove();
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

  it.each([true, false])('keeps direction and download mode in both phases (fast=%s)', async(fast) => {
    const {DownloadList} = await import('@components/sidebarLeft/tabs/downloadCenter');
    const {downloads, loadDownloads} = await import('@lib/files/activeDownloads');
    const {restoreTransfers} = await import('@lib/files/transferRunner');
    const {driveClient} = await import('@lib/files/guangya');
    const previous = rootScope.myId;
    rootScope.myId = 8577;
    const job = {fast, id: 'drive-save', peerId: -12, mid: 3, name: 'movie.mp4', phase: 'upload', size: 16, offset: 16, uploaded: 9, status: 'paused'};
    let finished = false;
    vi.stubGlobal('guangya', async(_key: string, {action}: {action: string}) => {
      if(action === 'resume') job.status = 'running';
      if(action === 'step') {
        finished = true;
        return {finished: job};
      }
      return {jobs: finished ? [] : [job], active: !finished && job.status === 'running'};
    });
    const client = driveClient(() => true);
    const parent = document.body.appendChild(document.createElement('div'));
    try {
      await loadDownloads(rootScope.myId);
      await restoreTransfers();
      dispose = render(() => <Provider><DownloadList managers={{} as SliderSuperTab['managers']} close={vi.fn()} /></Provider>, parent);
      expect(parent.querySelectorAll('article')).toHaveLength(1);
      expect(parent.querySelector('article small').textContent).toContain(fast ? 'tg->光鸭 Downloads.Fast' : 'tg->光鸭 Downloads.Normal');
      expect(client.uploadHistory().some(row => row.id === job.id)).toBe(false);
      expect(client.linkedUploads()[0].position).toBe(9);
      parent.querySelector<HTMLButtonElement>('button[aria-label="Downloads.Continue"]').click();
      await vi.waitFor(() => expect(downloads(rootScope.myId)[0]?.phase()).toBe('completed'));
      expect(client.linkedUploads()).toHaveLength(0);
      expect(client.uploadHistory().filter(row => row.id === job.id)).toMatchObject([{status: 2, name: job.name, fromTelegram: true}]);
      expect(downloads(rootScope.myId)).toHaveLength(1);
      expect(parent.querySelector('article small').textContent).toContain(fast ? 'tg->光鸭 Downloads.Fast' : 'tg->光鸭 Downloads.Normal');
    } finally {
      downloads(rootScope.myId).forEach(task => task.remove());
      client.saveUploadHistory(rows => rows.filter(row => row.id !== job.id));
      rootScope.myId = previous;
      vi.unstubAllGlobals();
    }
  });
});
