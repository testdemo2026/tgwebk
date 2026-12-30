import type {AppManagers} from '@lib/managers';
import {afterEach, beforeAll, expect, it, vi} from 'vitest';
import type {ExternalMedia} from '@components/mediaViewer/base';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
let Guangya: typeof import('@components/sidebarLeft/tabs/guangya').default;
// Exercise the real source binding without mounting the entire Telegram shell in jsdom.
let slides: ExternalMedia[];
class TestViewer {
  private controller = new AbortController();

  open(sources: ExternalMedia[], index: number) {
    slides = sources;
    const source = sources[index];
    const element = document.createElement(source.video ? 'video' : 'img');
    document.body.append(element);
    source.bind(element, this.controller.signal, () => {throw new Error('Media failed');});
  }

  closeWhenIdle() {
    this.controller.abort();
  }
}

beforeAll(async() => {
  stubComponentGlobals();
  registerHotReloadGuard({AppMediaViewerExternal: TestViewer as unknown as typeof import('@components/mediaViewer/static').AppMediaViewerExternal});
  Guangya = (await import('@components/sidebarLeft/tabs/guangya')).default;
});

afterEach(() => {
  document.documentElement.dir = '';
  document.body.replaceChildren();
});

it('finds the same desktop login after reopening and isolates Telegram users', async() => {
  const {driveClient} = await import('@lib/files/guangya');
  const {default: rootScope} = await import('@lib/rootScope');
  const previous = rootScope.myId;
  const bridge = vi.fn(async(_key: string) => ({signedIn: false}));
  vi.stubGlobal('guangya', bridge);
  try {
    for(const user of [123456, 234567, 123456]) {
      rootScope.myId = user as PeerId;
      const client = driveClient(() => true);
      expect(client.persistent).toBe(true);
      await client.call({op: 'status'});
    }
    const [first, other, again] = bridge.mock.calls.map(([key]) => key);
    expect(first).toBe(again);
    expect(first).not.toBe(other);
  } finally {
    rootScope.myId = previous;
    for(const user of [123456, 234567]) localStorage.removeItem('guangya.' + user);
  }
});

it('sends a code only on request and keeps the drive login separate', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: false};
    if(op === 'files') return {items: []};
    if(op === 'profile') return {name: 'Drive user'};
    return {};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const fill = (selector: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(selector);
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    container.querySelector<HTMLButtonElement>('button.btn-color-primary').click();
  };
  try {
    await vi.waitFor(() => expect(container.querySelector('input')).toBeTruthy());
    expect(bridge).toHaveBeenCalledTimes(1);
    fill('input', '13800138000');
    await vi.waitFor(() => expect(container.querySelectorAll('input')).toHaveLength(2));
    expect(bridge.mock.calls[1][1]).toEqual({op: 'send', phone: '+86 13800138000'});
    fill('input[autocomplete="one-time-code"]', '123456');
    await vi.waitFor(() => expect(container.querySelector('button[title="Drive user"]')).toBeTruthy());
    expect(bridge.mock.calls[2][1]).toEqual({op: 'login', code: '123456'});
  } finally {
    dispose();
  }
});

it('draws the provider QR as SVG and returns to SMS without sending a code', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) =>
    op === 'qrStart' ? {url: 'https://example.org/scan', interval: 30} : {signedIn: false});
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  try {
    await vi.waitFor(() => expect(container.querySelector('input')).toBeTruthy());
    container.querySelector<HTMLButtonElement>('button.btn-transparent').click();
    await vi.waitFor(() => expect(container.querySelectorAll('svg[width="224"] rect').length).toBeGreaterThan(100));
    expect(container.querySelector('input')).toBeNull();
    container.querySelector<HTMLButtonElement>('button.btn-transparent').click();
    expect(container.querySelector('input')).toBeTruthy();
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual(['status', 'qrStart']);
  } finally {
    dispose();
  }
});

it('switches to shares and cloud tasks even if the first list fails', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'shares') return {error: 'Failed'};
    if(op === 'tasks') return {items: [{name: 'example.zip', status: 1, progress: 42}]};
    return {items: []};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const tabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  try {
    await vi.waitFor(() => expect(tabs()).toHaveLength(4));
    tabs()[2].click();
    await vi.waitFor(() => expect(tabs()[2].getAttribute('aria-pressed')).toBe('true'));
    await vi.waitFor(() => expect(tabs()[1].disabled).toBe(false));
    tabs()[1].click();
    await vi.waitFor(() => expect(container.textContent).toContain('example.zip'));
    expect(container.textContent).toContain('42%');
  } finally {
    dispose();
  }
});

it('uses native icons by provider type and falls back to file extensions', async() => {
  const {driveIcon} = await import('@lib/files/guangya');
  expect(driveIcon({name: 'folder.mp4', folder: true})).toBe('folder');
  expect(driveIcon({name: 'no extension', fileType: 2})).toBe('videocamera');
  expect(['JPG', 'mkv', 'ogg', '7z', 'srt', 'ttf', 'exe', 'torrent', 'py', 'xls', 'pptx', 'txt', 'pdf', 'bin']
  .map((ext) => driveIcon({name: 'file.' + ext}))).toEqual([
    'image', 'videocamera', 'note', 'archive_box', 'stories_caption', 'fontframe', 'devices',
    'clouddownload', 'monospace', 'table', 'statistics_chart', 'text', 'document', 'document'
  ]);
});

it('enters an empty folder and returns to the previous level', async() => {
  const bridge = vi.fn(async(_key: string, {op, parentId}: {op: string, parentId?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') return {items: parentId ? [] : [{id: '10', name: '来自：分享', folder: true}]};
    return {};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const folder = () => container.querySelector<HTMLElement>('[data-entry]');
  try {
    await vi.waitFor(() => expect(folder()).toBeTruthy());
    expect(folder().querySelector('[data-folder-variant="share"]')).toBeTruthy();
    folder().click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.Empty'));
    const parent = Array.from(container.querySelectorAll<HTMLElement>('button')).find((row) => row.textContent.includes('Drive.FileTitle'));
    parent.click();
    await vi.waitFor(() => expect(folder()).toBeTruthy());
    expect(bridge.mock.calls.filter(([, args]) => args.op === 'files').map(([, args]) => args.parentId)).toEqual(['', '10', '']);
  } finally {
    dispose();
  }
});

it.each(['ltr', 'rtl'])('separates folder actions from navigation in %s', async(dir) => {
  document.documentElement.dir = dir;
  const bridge = vi.fn(async(_key: string, {op, parentId}: {op: string, parentId?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'profile') return {used: 12, total: 100, name: 'Alice'};
    if(op === 'files') return {items: parentId ? [{id: '2', name: 'child.txt', size: 42}] :
      [{id: '1', name: 'Projects', folder: true}]};
    return {};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const folder = () => container.querySelector<HTMLElement>('[data-entry]');
  try {
    await vi.waitFor(() => expect(container.querySelector('button[title="Alice"]')).toBeTruthy());
    container.querySelector<HTMLButtonElement>('button[title="Alice"]').click();
    expect(container.textContent).toContain('Alice');
    const space = container.querySelector('progress');
    expect(space.value).toBe(12);
    expect(space.max).toBe(100);
    (container.querySelector('[role=dialog]').parentElement as HTMLElement).click();
    expect(container.querySelector('[role=radio][aria-checked=true]')).toBeTruthy();
    expect(folder().textContent).toContain('Projects');
    folder().querySelector<HTMLButtonElement>('button[aria-label="Drive.More"]').click();
    await vi.waitFor(() => expect(container.querySelector('[role=dialog]')?.textContent).toContain('Drive.EnableDirectLink'));
    expect(container.querySelector('[role=dialog]')?.textContent).toContain('Drive.CopyTo');
    expect(container.querySelector('[role=dialog]')?.textContent).not.toContain('Drive.DeleteLabel');
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual(['status', 'files', 'profile', 'quickAccess']);
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    folder().click();
    await vi.waitFor(() => expect(container.textContent).toContain('child.txt'));
    expect(bridge.mock.calls[4][1]).toMatchObject({op: 'files', parentId: '1'});
  } finally {
    dispose();
  }
});

function drivePanel(bridge: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const control = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.row, button, [data-entry]'))
  .sort((a, b) => Number(!!a.title) - Number(!!b.title))
  .find((row) => (row.textContent.includes(label) || row.title === label) && !row.hasAttribute('disabled') && !row.classList.contains('is-disabled'));
  const click = async(label: string) => {
    await vi.waitFor(() => expect(control(label)).toBeTruthy());
    control(label).click();
  };
  return {container, dispose, click};
}

it.each(['ltr', 'rtl'])('shows thumbnails without downloading the originals and previews on click in %s', async(dir) => {
  document.documentElement.dir = dir;
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') return {items: [
      {id: '1', name: 'movie.mp4', thumbnail: '/thumb1'}, {id: '2', name: 'photo.jpg', thumbnail: '/thumb2'}
    ]};
    if(op === 'preview') return {url: '/original'};
    return {};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('img[loading="lazy"]')).toHaveLength(2));
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual(['status', 'files', 'profile', 'quickAccess']);
    await click('photo.jpg');
    await vi.waitFor(() => expect(document.querySelector('img[src="/original"]')).toBeTruthy());
    expect(bridge.mock.calls[4][1]).toMatchObject({op: 'preview', kind: 'image', id: '2'});
  } finally {
    dispose();
  }
});

it('unlocks a vault, hides sharing and deletion and locks it before returning to files', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'unlock') return {root: 'root', ref: 'session'};
    if(op === 'vault') return {items: [{id: '1', name: 'private.bin'}]};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Vault');
    expect(container.querySelector('[role=dialog]')).toBeNull();
    expect(container.querySelector('[aria-current=page]')?.textContent).toBe('Drive.Vault');
    expect(container.textContent).toContain('Drive.VaultWelcome');
    await click('Drive.FileTitle');
    expect(container.textContent).not.toContain('Drive.VaultWelcome');
    await click('Drive.Vault');
    const field = container.querySelector<HTMLInputElement>('input[type=password]:not([aria-hidden=true])');
    field.value = 'example';
    await click('Drive.Unlock');
    await click('private.bin');
    expect(field.value).toBe('');
    expect(bridge.mock.calls[4][1]).toMatchObject({op: 'unlock', password: 'example'});
    expect(container.querySelector('[role=dialog]').textContent).not.toContain('Drive.Share');
    expect(container.textContent).not.toContain('Drive.Remove');
    (container.querySelector('[role=dialog]').parentElement as HTMLElement).click();
    await click('Drive.Lock');
    expect(container.textContent).toContain('Drive.VaultWelcome');
    expect(container.textContent).not.toContain('private.bin');
    expect(container.querySelector<HTMLInputElement>('input[type=password]:not([aria-hidden=true])')?.value).toBe('');
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual([
      'status', 'files', 'profile', 'quickAccess', 'unlock', 'vault', 'lock'
    ]);
    await click('Drive.FileTitle');
    await vi.waitFor(() => expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual([
      'status', 'files', 'profile', 'quickAccess', 'unlock', 'vault', 'lock', 'files'
    ]));
    expect(container.textContent).not.toContain('private.bin');
    expect(bridge.mock.calls[5][1]).toMatchObject({vault: 'session'});
    expect(bridge.mock.calls[7][1]).not.toHaveProperty('vault');
  } finally {
    dispose();
  }
});

it('selects all files for a batch move and submits only at the destination', async() => {
  const files = [{id: '1', name: 'one'}, {id: '2', name: 'two'}];
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    return {items: files.map((file) => ({...file}))};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(2));
    container.querySelector<HTMLInputElement>('input[aria-label="Drive.All"]').click();
    await click('Drive.More');
    await click('Drive.MoveTo');
    await click('Drive.Here');
    await vi.waitFor(() => expect(bridge.mock.calls[5][1]).toEqual({op: 'move', ids: ['1', '2'], parentId: ''}));
  } finally {
    dispose();
  }
});

it('toggles thumbnail grid view, steps through media previews and retries raw video on VOD error', async() => {
  const {previewKind} = await import('@lib/files/guangya');
  expect(previewKind({name: 'clip.ts'})).toBe('video');
  expect(previewKind({name: 'module.ts', fileType: 10})).toBe('text');
  const bridge = vi.fn(async(_key: string, {op, id, raw}: {op: string, id?: string, raw?: boolean}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') return {items: [
      {id: 'v1', name: 'demo.mp4', fileType: 2, size: 1024, thumbnail: '/vthumb'},
      {id: 'p1', name: 'shot.png', fileType: 1, size: 512, thumbnail: '/pthumb'}
    ]};
    if(op === 'preview') return {url: raw ? '/raw-video.mp4' : id === 'v1' ? '/vod-video' : '/photo.png'};
    return {};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Grid');
    expect(container.querySelectorAll('img[loading="lazy"]')).toHaveLength(2);
    await click('demo.mp4');
    await vi.waitFor(() => expect(document.querySelector('video[src="/vod-video"]')).toBeTruthy());
    document.querySelector('video').dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(document.querySelector('video[src="/raw-video.mp4"]')).toBeTruthy());
    expect(slides.map((slide) => slide.name)).toEqual(['demo.mp4', 'shot.png']);
    new TestViewer().open(slides, 1);
    await vi.waitFor(() => expect(document.querySelector('img[src="/photo.png"]')).toBeTruthy());
    await click('Drive.List');
    expect(container.querySelectorAll('[data-entry] img[loading="lazy"]')).toHaveLength(2);
  } finally {
    dispose();
  }
});

it('manages cloud download task retries/deletions and permanent recycle bin deletion', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, ids?: string[]}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'tasks') return {items: [{id: 't9', name: 'ubuntu.iso', status: 3, progress: 15, size: 4096}]};
    if(op === 'cloudTask') return {name: 'ubuntu.iso', status: 3, progress: 15, size: 4096};
    if(op === 'trash') return {items: [{id: 'r1', name: 'old.zip', size: 100}]};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    const tabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    await vi.waitFor(() => expect(tabs()[1]?.disabled).toBe(false));
    tabs()[1].click();
    await click('ubuntu.iso');
    await click('Drive.CheckTask');
    await vi.waitFor(() => expect(container.textContent).toContain('15%'));
    await click('Drive.RetryTask');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'retryTask' && args.id === 't9')).toBe(true));
    await vi.waitFor(() => expect(tabs()[3]?.disabled).toBe(false));
    tabs()[3].click();
    await click('old.zip');
    await click('Drive.DeleteForever');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.PermanentSelection'));
    await click('Drive.DeleteForever');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'delete' && args.ids?.[0] === 'r1')).toBe(true));
  } finally {
    dispose();
  }
});

it('opens text documents in the document viewer with details and actions', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') return {items: [{id: 't1', name: 'PORTABLE.txt', size: 2150, updated: 1797219540}]};
    if(op === 'preview') return {url: '/_guangya/media/portable.txt'};
    return {items: []};
  });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('tgwebk - folder portable edition\nSecond line'));
  const {dispose, click} = drivePanel(bridge);
  try {
    await click('PORTABLE.txt');
    await vi.waitFor(() => expect(document.querySelector('[aria-label="PORTABLE.txt"] pre')?.textContent).toContain('tgwebk - folder portable edition'));
    expect(bridge.mock.calls.some(([, args]) => args.op === 'preview' && args.id === 't1' && args.kind === 'text')).toBe(true);
    document.querySelector<HTMLButtonElement>('[aria-label="PORTABLE.txt"] button[title="DocumentViewer.ShowDetails"]').click();
    await vi.waitFor(() => expect(document.querySelector('[aria-label="DocumentViewer.Details"]')?.textContent).toContain('PORTABLE.txt'));
    document.querySelector<HTMLButtonElement>('[aria-label="PORTABLE.txt"] button[title="Close"]').click();
  } finally {
    fetchSpy.mockRestore();
    dispose();
  }
});

function minimalPdfBytes(): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n'
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for(const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for(let i = 1; i < offsets.length; ++i) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

it('opens PDF files in the unified document viewer instead of an inline iframe sheet', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string, id?: string, kind?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') return {items: [{id: 'pdf1', name: 'N5-2018.pdf', size: 5347737, updated: 1790395140}]};
    if(op === 'preview') return {url: '/_guangya/media/n5-2018.pdf'};
    return {items: []};
  });
  const pdfBytes = minimalPdfBytes();
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(pdfBytes.buffer.slice(0) as ArrayBuffer));
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('N5-2018.pdf');
    const viewerSelector = '[role="dialog"][aria-label="N5-2018.pdf"]';
    await vi.waitFor(() => expect(document.querySelectorAll(`${viewerSelector} canvas`)).toHaveLength(2), {timeout: 5000});
    expect(container.querySelector('iframe')).toBeNull();
    expect(bridge.mock.calls.some(([, args]) => args.op === 'preview' && args.id === 'pdf1' && args.kind === 'pdf')).toBe(true);
    expect(document.querySelector(viewerSelector)?.textContent).toContain('/ 2');
    expect(document.querySelector(`${viewerSelector} button[title="Drive.Share"]`)).toBeTruthy();
    document.querySelector<HTMLButtonElement>(`${viewerSelector} button[title="Close"]`).click();
  } finally {
    fetchSpy.mockRestore();
    dispose();
  }
});

it('shows centred cloud loading overlay while loading and reveals selection toolbar and more menu on check', async() => {
  let resolveSubfolder: (value: {items: {id: string, name: string, size: number}[]}) => void;
  const bridge = vi.fn(async(_key: string, {op, parentId}: {op: string, parentId?: string, id?: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'files') {
      if(parentId === 'dir1') {
        return new Promise((resolve) => {
          resolveSubfolder = resolve;
        });
      }
      return {items: [
        {id: 'dir1', name: 'N5-2017.7', folder: true, updated: 1790395140},
        {id: 'pdf1', name: 'N5-2018.pdf', size: 5347737, updated: 1790395140}
      ]};
    }
    if(op === 'detail') return {size: 5347737, created: 1790395000, updated: 1790395140, hash: 'abc123hash'};
    return {items: []};
  });

  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(2));

    // Every file and folder has a checkbox in front of it
    const rowChecks = container.querySelectorAll<HTMLInputElement>('[data-entry] input[type="checkbox"]');
    expect(rowChecks).toHaveLength(2);

    // Selecting a single file marks header checkbox indeterminate and reveals Download / Share / More
    rowChecks[1].click();
    const allCheck = container.querySelector<HTMLInputElement>('input[aria-label="Drive.All"]');
    expect(allCheck.indeterminate).toBe(true);

    const toolbar = container.querySelector('[role="toolbar"]');
    expect(toolbar).toBeTruthy();
    expect(toolbar.textContent).toContain('Drive.DownloadFile');
    expect(toolbar.textContent).toContain('Drive.Share');
    expect(toolbar.textContent).not.toContain('Drive.BatchShare');
    expect(toolbar.textContent).not.toContain('Drive.CopyTo');
    expect(toolbar.textContent).not.toContain('Drive.MoveTo');
    expect(toolbar.textContent).toContain('Drive.More');

    // Clicking More on single file selection hides Drive.Pin (quick access is folder-only)
    const moreBtn = Array.from(toolbar.querySelectorAll('button')).find((btn) => btn.textContent.includes('Drive.More'));
    moreBtn.click();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const dropdownText = container.querySelector('[role="dialog"]').textContent;
    expect(dropdownText).toContain('Drive.CopyTo');
    expect(dropdownText).toContain('Drive.MoveTo');
    expect(dropdownText).toContain('Drive.MoveIn');
    expect(dropdownText).not.toContain('Drive.Pin');
    expect(dropdownText).toContain('Drive.DeleteLabel');
    expect(dropdownText).toContain('Drive.Rename');
    expect(dropdownText).toContain('Drive.Details');
    expect(dropdownText).not.toContain('Drive.BatchRename');

    // Viewing details opens a clean details sheet without the action menu clutter
    await click('Drive.Details');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('abc123hash'));
    expect(container.querySelector('[role="dialog"]').textContent).toContain('DocumentViewer.Details');
    expect(container.querySelector('[role="dialog"]').textContent).not.toContain('Drive.MoveIn');
    container.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]').click();

    // Selecting a second item switches toolbar to Download / Share / BatchShare / CopyTo / More
    rowChecks[0].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).toContain('Drive.BatchShare'));
    const multiToolbar = container.querySelector('[role="toolbar"]');
    expect(multiToolbar.textContent).toContain('Drive.DownloadFile');
    expect(multiToolbar.textContent).toContain('Drive.Share');
    expect(multiToolbar.textContent).toContain('Drive.BatchShare');
    expect(multiToolbar.textContent).toContain('Drive.CopyTo');
    expect(multiToolbar.textContent).not.toContain('Drive.MoveTo');
    expect(multiToolbar.textContent).toContain('Drive.More');

    const multiMoreBtn = Array.from(multiToolbar.querySelectorAll('button')).find((btn) => btn.textContent.includes('Drive.More'));
    multiMoreBtn.click();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const multiDropdown = container.querySelector('[role="dialog"]').textContent;
    expect(multiDropdown).not.toContain('Drive.CopyTo');
    expect(multiDropdown).toContain('Drive.MoveTo');
    expect(multiDropdown).toContain('Drive.MoveIn');
    expect(multiDropdown).not.toContain('Drive.Pin');
    expect(multiDropdown).toContain('Drive.DeleteLabel');
    expect(multiDropdown).toContain('Drive.BatchRename');
    expect(multiDropdown).not.toContain('Drive.Details');
    (container.querySelector('[role="dialog"]').parentElement as HTMLElement).click();
    rowChecks[0].click();
    rowChecks[1].click();

    // Navigating into a folder shows the centred cloud loading overlay without shifting layout
    await click('N5-2017.7');
    await vi.waitFor(() => expect(container.querySelector('[role="status"][aria-label="Loading"] svg')).toBeTruthy());
    resolveSubfolder({items: [{id: 'txt1', name: 'PORTABLE.txt', size: 2150}]});
    await vi.waitFor(() => expect(container.querySelector('[role="status"][aria-label="Loading"]')).toBeNull());
    expect(container.textContent).toContain('PORTABLE.txt');
  } finally {
    dispose();
  }
});

it('loads grouped Recent batches and drills into batch file details on click', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string, id?: string, ids?: string[], parentId?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'recent') return {items: [
      {
        id: 'mp3-1',
        collectionId: 'col-single',
        name: '2004-N4.mp3',
        size: 6100000,
        recentOp: 'view',
        recentLabel: '电脑播放',
        actedAt: 1797220000
      },
      {
        id: 'batch1',
        collectionId: 'col-group',
        name: 'script.js',
        recentOp: 'upload',
        recentLabel: '电脑上传',
        recentCount: 2,
        actedAt: 1797219960,
        recentFiles: [
          {id: 'r1', name: 'script.js', size: 3174, updated: 1797219960},
          {id: 'r2', name: 'script_v2.js', size: 8806, updated: 1797219960}
        ]
      }
    ]};
    if(args.op === 'detail') return {size: 6100000, path: [{id: 'folder-jp', name: 'N4', folder: true}]};
    if(args.op === 'deleteRecent') return {};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Latest');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.RecentAndMore'));
    expect(bridge.mock.calls.some(([, args]) => args.op === 'recent')).toBe(true);
    expect(container.textContent).toContain('Drive.RecentAction');
    expect(container.textContent).toContain('Drive.ActionTime');
    expect(container.textContent).toContain('电脑上传');
    expect(container.textContent).toContain('Drive.Upload');
    expect(container.textContent).not.toContain('Drive.New');
    expect(container.querySelector('button[title="Drive.Refresh"]')).toBeTruthy();
    expect(container.querySelector('button[title="Drive.Grid"]')).toBeNull();

    // Selecting 1 single file in Recent shows Download / Share / OpenLocation / ClearRecent
    const recentChecks = () => container.querySelectorAll<HTMLInputElement>('[data-entry] input[type="checkbox"]');
    recentChecks()[0].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')).toBeTruthy());
    const singleBar = container.querySelector('[role="toolbar"]');
    expect(singleBar.textContent).toContain('Drive.DownloadFile');
    expect(singleBar.textContent).toContain('Drive.Share');
    expect(singleBar.textContent).toContain('Drive.OpenLocation');
    expect(singleBar.textContent).toContain('Drive.ClearRecent');
    expect(singleBar.textContent).not.toContain('Drive.More');

    // Adding a multi-file group selection leaves only ClearRecent on the toolbar
    recentChecks()[1].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).not.toContain('Drive.DownloadFile'));
    const multiBar = container.querySelector('[role="toolbar"]');
    expect(multiBar.textContent).toContain('Drive.ClearRecent');
    expect(multiBar.textContent).not.toContain('Drive.Share');
    expect(multiBar.textContent).not.toContain('Drive.OpenLocation');

    // Confirming ClearRecent sends deleteRecent with both collectionIds
    await click('Drive.ClearRecent');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Drive.ClearRecentHint'));
    container.querySelector<HTMLButtonElement>('[role="dialog"] button.danger').click();
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) =>
      args.op === 'deleteRecent' && args.ids?.includes('col-single') && args.ids?.includes('col-group')
    )).toBe(true));

    // Clicking the multi-file batch drills into its detail list with "Recent files > 电脑上传"
    container.querySelectorAll<HTMLElement>('[data-entry]')[1].click();
    await vi.waitFor(() => expect(container.textContent).toContain('script_v2.js'));
    expect(container.textContent).toContain('Drive.RecentFiles');
    expect(container.textContent).toContain('电脑上传');
    expect(container.querySelectorAll('[data-entry]')).toHaveLength(2);
    expect(container.textContent).not.toContain('Drive.RecentAction');

    // Clicking "Recent files" returns to the top-level Recent batches
    await click('Drive.RecentFiles');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.RecentAndMore'));

    // OpenLocation navigates into the file's containing folder in Files view
    recentChecks()[0].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).toContain('Drive.OpenLocation'));
    await click('Drive.OpenLocation');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'files' && args.parentId === 'folder-jp')).toBe(true));
  } finally {
    dispose();
  }
});

it('toggles direct link space on root folders and gets short/long direct links for files inside it', async() => {
  let enabled = false;
  const bridge = vi.fn(async(_key: string, args: {op: string, id?: string, shortLink?: boolean}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'files') return {items: [
      {id: 'dir1', name: 'public-assets', folder: true, directLink: enabled},
      {id: 'file1', name: 'logo.png', size: 1024, directLink: true}
    ]};
    if(args.op === 'setDirectLink') {
      enabled = true;
      return {};
    }
    if(args.op === 'unsetDirectLink') {
      enabled = false;
      return {};
    }
    if(args.op === 'getDirectLink') {
      return {url: args.shortLink ? 'https://dl.guangyapan.com/s/short1' : 'https://dl.guangyapan.com/l/long1'};
    }
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(2));
    const checks = () => container.querySelectorAll<HTMLInputElement>('[data-entry] input[type="checkbox"]');

    // Root folder without direct link shows EnableDirectLink
    checks()[0].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).toContain('Drive.EnableDirectLink'));
    await click('Drive.EnableDirectLink');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'setDirectLink' && args.id === 'dir1')).toBe(true));

    // After enabling, selecting the folder shows DisableDirectLink
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')).toBeNull());
    checks()[0].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).toContain('Drive.DisableDirectLink'));
    await click('Drive.DisableDirectLink');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'unsetDirectLink' && args.id === 'dir1')).toBe(true));

    // Direct-link file shows GetDirectLink with short/long dropdown
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')).toBeNull());
    checks()[1].click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')?.textContent).toContain('Drive.GetDirectLink'));
    await click('Drive.GetDirectLink');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Drive.ShortDirectLink'));
    await click('Drive.ShortDirectLink');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'getDirectLink' && args.id === 'file1' && args.shortLink === true)).toBe(true));
  } finally {
    dispose();
  }
});

it('shows OpenLocation/Download/Share/Remove/More hover buttons and clean More dropdown on category tabs', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string, category?: number, id?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'files' && args.category === 4) {
      return {items: [{id: 'doc1', name: 'N5-2018.pdf', size: 5100000, fileType: 4, updated: 1797220000}]};
    }
    if(args.op === 'detail') return {size: 5100000, path: [{id: 'dir-doc', name: 'JLPT', folder: true}]};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Downloads.Document');
    await vi.waitFor(() => expect(container.textContent).toContain('N5-2018.pdf'));
    const entry = container.querySelector<HTMLElement>('[data-entry]');
    const quickButtons = Array.from(entry.querySelectorAll<HTMLButtonElement>('button')).map((btn) => btn.getAttribute('aria-label'));
    expect(quickButtons).toEqual(['Drive.OpenLocation', 'Drive.DownloadFile', 'Drive.Share', 'Drive.Remove', 'Drive.More']);

    // Hovering More on the category row opens the dropdown immediately with CopyTo, MoveTo, MoveIn, Rename, Details
    const rowMore = entry.querySelector<HTMLButtonElement>('button[aria-label="Drive.More"]');
    rowMore.parentElement.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const menuItems = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).map((btn) => btn.lastElementChild?.textContent?.trim());
    expect(menuItems).toEqual(['Drive.CopyTo', 'Drive.MoveTo', 'Drive.MoveIn', 'Drive.Rename', 'Drive.Details']);
    // All 5 hover buttons remain mounted inside the hovered row while the dropdown is open
    expect(entry.querySelectorAll('button[aria-label="Drive.OpenLocation"]')).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));

    // Selecting 1 item in a category tab shows Download / Share / OpenLocation / CopyTo / MoveTo / MoveIn / Delete / More
    entry.querySelector<HTMLInputElement>('input[type="checkbox"]').click();
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"]')).toBeTruthy());
    const catToolbar = container.querySelector('[role="toolbar"]');
    expect(catToolbar.textContent).toContain('Drive.DownloadFile');
    expect(catToolbar.textContent).toContain('Drive.Share');
    expect(catToolbar.textContent).toContain('Drive.OpenLocation');
    expect(catToolbar.textContent).toContain('Drive.CopyTo');
    expect(catToolbar.textContent).toContain('Drive.MoveTo');
    expect(catToolbar.textContent).toContain('Drive.MoveIn');
    expect(catToolbar.textContent).toContain('Drive.DeleteLabel');
    expect(catToolbar.textContent).toContain('Drive.More');
    const tbMore = Array.from(catToolbar.querySelectorAll('button')).find((btn) => btn.textContent.includes('Drive.More'));
    tbMore.click();
    await vi.waitFor(() => expect(catToolbar.querySelector('[role="dialog"]')).toBeTruthy());
    const overflowLabels = Array.from(catToolbar.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).map((btn) => btn.lastElementChild?.textContent?.trim());
    expect(overflowLabels).toEqual(['Drive.Rename', 'Drive.Details']);
  } finally {
    dispose();
  }
});

it('loads 50 items per page and appends the next page automatically on scroll without pager buttons', async() => {
  const page0 = Array.from({length: 50}, (_, index) => ({id: `f-${index}`, name: `track-${index}.mp3`, size: 1024, fileType: 3}));
  const page1 = [{id: 'f-50', name: 'track-50.mp3', size: 2048, fileType: 3}];
  const bridge = vi.fn(async(_key: string, args: {op: string, page?: number}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'files') return {items: args.page === 1 ? page1 : page0};
    return {items: []};
  });
  const {container, dispose} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(50));
    expect(container.textContent).not.toContain('Downloads.Next');
    expect(container.textContent).not.toContain('Downloads.Previous');

    const scroller = container.querySelector('[data-entry]').parentElement.parentElement;
    scroller.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(51));
    expect(container.textContent).toContain('track-50.mp3');
    expect(bridge.mock.calls.some(([, args]) => args.op === 'files' && args.page === 1)).toBe(true);
  } finally {
    dispose();
  }
});

it('renders Shares with sub-navigation, clear invalid links, share columns, and traffic packs', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string, bizType?: number, dailyLimit?: number, dailyIpLimit?: number}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'shares') {
      return {
        items: [{
          id: 's1',
          name: 'Release Notes.zip',
          url: 'https://www.guangyapan.com/s/abc',
          code: '1234',
          updated: 1700000000,
          shareStatus: 1,
          leftTime: -1,
          usedTraffic: 0,
          options: {downloadType: 1, trafficLimit: '0'}
        }]
      };
    }
    if(args.op === 'clearInvalidShares') return {};
    if(args.op === 'trafficStats') {
      return {
        traffic: {
          totalRemained: 5368709120,
          totalTraffic: 10737418240,
          totalUsed: 5368709120,
          usedLastDay: 10485760,
          usedThisMonth: 104857600,
          callsLastDay: 12,
          purchaseRemainedTraffic: 5368709120,
          rewardRemainedTraffic: 0,
          purchaseTotalTraffic: 10737418240,
          rewardTotalTraffic: 0,
          statistics: [{date: '2026-12-13', traffic: 10485760, count: 12}]
        }
      };
    }
    if(args.op === 'directLinkLimits') return {dailyLimit: 1073741824, dailyIpLimit: 0};
    if(args.op === 'setDirectLinkLimits') return {};
    if(args.op === 'trafficHistory') return {records: [], total: 0};
    if(args.op === 'directLinkLogs') return {logs: [], total: 0};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  const railTabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  try {
    await vi.waitFor(() => expect(railTabs()).toHaveLength(4));
    railTabs()[2].click();
    await vi.waitFor(() => expect(container.textContent).toContain('Release Notes.zip'));
    expect(container.textContent).toContain('Drive.AllShares');
    expect(container.textContent).toContain('Drive.Shares');
    expect(container.textContent).toContain('Drive.DirectTraffic');
    expect(container.textContent).toContain('Drive.ShareTraffic');
    expect(container.textContent).toContain('Drive.ClearInvalidShares');
    expect(container.textContent).toContain('Drive.ShareFileStatus');
    expect(container.textContent).toContain('Drive.TrafficStatus');
    expect(container.textContent).toContain('Drive.PermanentValid');
    expect(container.textContent).toContain('Drive.TrafficOff');

    // Shares sort menu matches Guangya's exact option order and only shows an arrow on the active option
    container.querySelector<HTMLButtonElement>('button[aria-label="Drive.Order"]').click();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const shareSortButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'));
    expect(shareSortButtons.map((btn) => btn.querySelector('span:not(.tgico)')?.textContent?.trim())).toEqual([
      'Drive.FileName', 'Drive.TrafficStatus', 'Drive.ShareTime', 'Drive.Status'
    ]);
    expect(shareSortButtons.map((btn) => btn.querySelectorAll('.tgico').length)).toEqual([0, 0, 1, 0]);
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));

    // Clear invalid shares confirms and calls backend
    await click('Drive.ClearInvalidShares');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find((btn) => btn.textContent.includes('Drive.ClearInvalidShares'));
    confirmBtn.click();
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'clearInvalidShares')).toBe(true));

    // Switch to Direct Link Traffic Pack (no purchase buttons)
    await click('Drive.DirectTraffic');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'trafficStats' && args.bizType === 8)).toBe(true));
    expect(container.textContent).not.toContain('Drive.PurchaseHistory');
    expect(container.textContent).toContain('Drive.TrafficLimits');
    expect(container.textContent).toContain('Drive.DirectLinkLogs');

    // Open Traffic Limits modal
    await click('Drive.TrafficLimits');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'directLinkLimits')).toBe(true));
    container.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]').click();

    // Switch to Share (No-login) Traffic Pack (no purchase buttons)
    await click('Drive.ShareTraffic');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'trafficStats' && args.bizType === 15)).toBe(true));
    expect(container.textContent).not.toContain('Drive.PurchaseHistory');
    expect(container.textContent).toContain('Drive.ShareLogs');
  } finally {
    dispose();
  }
});

it('hides the table header in Shares when there are no shared files', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string}) => {
    if(args.op === 'status') return {signedIn: true};
    return {items: []};
  });
  const {container, dispose} = drivePanel(bridge);
  const railTabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  try {
    await vi.waitFor(() => expect(railTabs()).toHaveLength(4));
    railTabs()[2].click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.ShareEmpty'));
    expect(container.textContent).not.toContain('Drive.ShareFileStatus');
    expect(container.textContent).not.toContain('Drive.TrafficStatus');
  } finally {
    dispose();
  }
});

it('shows hover dropdown menus for Upload and Cloud Add on the Transfers page', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string}) => {
    if(args.op === 'status') return {signedIn: true};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  const railTabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  try {
    await vi.waitFor(() => expect(railTabs()).toHaveLength(4));
    railTabs()[1].click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.UploadFiles'));
    expect(container.textContent).toContain('Drive.UploadFolder');
    expect(container.textContent).toContain('Drive.AddLink');
    expect(container.textContent).toContain('Drive.AddBt');

    // Clicking AddLink opens the cloud download link dialog
    await click('Drive.AddLink');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"] textarea')).toBeTruthy());
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));

    // Cloud tab shows Ongoing + RefreshAll / RetryAll / DeleteAll (all disabled when empty)
    expect(container.textContent).toContain('Drive.Ongoing');
    expect(container.textContent).toContain('Drive.RefreshAll');
    expect(container.textContent).toContain('Drive.RetryAll');
    expect(container.textContent).toContain('Drive.DeleteAll');
    const refreshAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((btn) => btn.textContent.includes('Drive.RefreshAll'));
    expect(refreshAllBtn.disabled).toBe(true);

    // Upload tab shows Uploading + StartAll / PauseAll / DeleteAll
    await click('Drive.TransferUpload');
    expect(container.textContent).toContain('Drive.Uploading');
    expect(container.textContent).toContain('Drive.StartAll');
    expect(container.textContent).toContain('Drive.PauseAll');
    expect(container.textContent).toContain('Drive.DeleteAll');

    // Download tab shows Downloading + StartAll / PauseAll / DeleteAll, and Completed shows DeleteAll
    await click('Drive.DownloadFile');
    expect(container.textContent).toContain('Drive.Downloading');
    expect(container.textContent).toContain('Drive.StartAll');
    expect(container.textContent).toContain('Drive.PauseAll');
    expect(container.textContent).toContain('Drive.DeleteAll');
    await click('Drive.TransferDone');
    expect(container.textContent).toContain('Drive.DeleteAll');
    expect(container.textContent).not.toContain('Drive.ClearRecords');
  } finally {
    dispose();
  }
});

it('offers the four folder actions and downloads nested files once', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string, parentId?: string, id?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op !== 'files') return {};
    if(!args.parentId) return {items: [{id: 'folder', name: 'my', folder: true}]};
    if(args.parentId === 'folder') return {items: [{id: 'child', name: 'child', folder: true}]};
    return {items: [{id: 'file', name: 'sample.txt'}]};
  });
  const {container, dispose} = drivePanel(bridge);
  try {
    const row = () => container.querySelector<HTMLElement>('[data-entry][aria-label="my"]');
    await vi.waitFor(() => expect(row()).toBeTruthy());
    expect(row().querySelector('input[type="checkbox"]')).toBeTruthy();
    const actions = Array.from(row().querySelectorAll('button'));
    expect(actions.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Drive.DownloadFile', 'Drive.Share', 'Drive.Remove', 'Drive.More'
    ]);
    actions[0].click();
    await vi.waitFor(() => expect(bridge.mock.calls.filter(([, args]) => args.op === 'download')
    .map(([, args]) => args.id)).toEqual(['file']));
  } finally {
    dispose();
  }
});

it('keeps row checkboxes present and selectable when navigating from tasks to search or files', async() => {
  const bridge = vi.fn(async(_key: string, args: {op: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'tasks') return {items: [{id: 't1', name: 'job.zip', status: 1, progress: 10}]};
    if(args.op === 'search' || args.op === 'files') return {items: [{id: 'f1', name: '来自：分享', folder: true}]};
    return {items: []};
  });
  const {container, dispose} = drivePanel(bridge);
  const railTabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  try {
    await vi.waitFor(() => expect(railTabs()).toHaveLength(4));
    railTabs()[1].click();
    await vi.waitFor(() => expect(container.textContent).toContain('job.zip'));

    // Search directly from the tasks view (calls navigate/load without switchView)
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    searchInput.value = '分享';
    searchInput.dispatchEvent(new Event('input', {bubbles: true}));
    searchInput.form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));

    await vi.waitFor(() => expect(container.querySelector('[data-entry] input[type="checkbox"]')).toBeTruthy());
    const checkbox = container.querySelector<HTMLInputElement>('[data-entry] input[type="checkbox"]');
    checkbox.click();
    await vi.waitFor(() => expect(checkbox.checked).toBe(true));
  } finally {
    dispose();
  }
});

it('dismisses the drive context menu and starts a transfer without a configuration dialog', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const previous = rootScope.myId;
  rootScope.myId = 9235;
  const exporter = await import('@components/driveToTelegram');
  const start = vi.spyOn(exporter, 'default').mockResolvedValueOnce('queued in Movies');
  const item = {id: 'video', name: 'episode.mp4'};
  const bridge = vi.fn(async(_key, args) => {
    if(args.op === 'status') return {signedIn: true};
    return {items: args.op === 'files' ? [item] : []};
  });
  const {container, dispose} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelector('[data-entry]')).toBeTruthy());
    container.querySelector('[data-entry]').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    const button = await vi.waitFor(() => {
      const option = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button:enabled'))
      .find(row => row.textContent.includes('Drive.ExportTelegram'));
      expect(option).toBeTruthy();
      return option;
    });
    button.click();
    await vi.waitFor(() => expect(container.textContent).toContain('queued in Movies'));
    expect(start).toHaveBeenCalledWith(document, [item], expect.any(Function));
    expect(container.querySelector('[role="dialog"], dialog')).toBeNull();
  } finally {
    start.mockRestore();
    dispose();
    rootScope.myId = previous;
  }
});

it('picks the Telegram download folder in a drive modal and saves only on confirmation', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const previous = rootScope.myId;
  rootScope.myId = 9236;
  const bridge = vi.fn(async(_key, args) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'test-account'};
    if(args.op === 'files') return {items: args.parentId ? [] : [{id: 'dir', name: 'Films', folder: true}]};
    if(args.op === 'mkdir') return {folderId: 'new-dir'};
    if(args.op === 'telegramTransfer') return {owner: 'test-drive'};
    return {};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelector('button[title="test-account"]')).toBeTruthy());
    container.querySelector<HTMLButtonElement>('button[title="test-account"]').click();
    await click('Drive.AccountSettings');
    await click('Drive.TelegramSettings');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.Files / tg'));
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.textContent).not.toContain('Drive.AskTarget');
    expect(container.textContent).not.toContain('Drive.ToTelegram');
    const open = () => container.querySelector<HTMLButtonElement>('[role="tabpanel"] button').click();
    open();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Films'));
    expect(container.querySelector('[role="tabpanel"]').textContent).not.toContain('Films');
    expect(container.querySelector('[role="dialog"]').textContent).toContain('Drive.New');
    await click('Films');
    await click('Cancel');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem('guangya.destination.test-drive.9236')).toBeNull();
    open();
    await click('Films');
    await click('Drive.Here');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull());
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.Files / Films'));
    open();
    await click('Drive.New');
    const input = container.querySelector<HTMLInputElement>('[role="dialog"] input');
    input.value = 'Clips';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    await click('Drive.Confirm');
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]').textContent).toContain('Clips'));
    expect(bridge.mock.calls.some(([, args]) => args.op === 'mkdir' && args.parentId === 'dir' && args.name === 'Clips')).toBe(true);
    await click('Cancel');
    expect(JSON.parse(localStorage.getItem('guangya.destination.test-drive.9236'))).toEqual([{id: 'dir', name: 'Films'}]);
    expect(bridge.mock.calls.some(([, args]) => args.action === 'add')).toBe(false);
  } finally {
    dispose();
    rootScope.myId = previous;
    localStorage.removeItem('guangya.settings.9236');
    localStorage.removeItem('guangya.destination.test-drive.9236');
  }
});

it('renders user avatar, simplified account dropdown with VIP/capacity/settings/logout, and general/transfer settings', async() => {
  localStorage.removeItem('guangya.settings.web');
  const bridge = vi.fn(async(_key: string, args: {op: string, config?: Record<string, unknown>}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'files') return {items: []};
    if(args.op === 'profile') {
      return {
        name: 'U_4661',
        avatar: '/_guangya/media/avatar-1',
        used: 90,
        total: 500,
        vip: true,
        expiry: Math.floor(Date.UTC(2029, 7, 10, 12, 0, 0) / 1000)
      };
    }
    return {};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelector('button[title="U_4661"] img')).toBeTruthy());
    const topAvatar = container.querySelector<HTMLImageElement>('button[title="U_4661"] img');
    expect(topAvatar.getAttribute('src')).toBe('/_guangya/media/avatar-1');

    container.querySelector<HTMLButtonElement>('button[title="U_4661"]').click();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/_guangya/media/avatar-1');
    expect(dialog.textContent).toContain('U_4661');
    expect(dialog.textContent).toContain('Drive.VipValidUntil');
    expect(dialog.textContent).toContain('18%');
    expect(dialog.querySelector('progress')?.value).toBe(90);
    expect(dialog.querySelector('progress')?.max).toBe(500);

    const menuButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).map((btn) => btn.textContent.replace(/[^\x20-\x7E]/g, '').trim());
    expect(menuButtons).toEqual(['Drive.AccountSettings', 'Drive.SignOut']);
    expect(dialog.textContent).not.toContain('Drive.Quick');
    expect(dialog.textContent).not.toContain('Drive.Import');
    expect(dialog.textContent).not.toContain('Drive.AdvancedLinks');

    // Open Settings -> General Settings has only the two clipboard Web K toggles
    await click('Drive.AccountSettings');
    await vi.waitFor(() => expect(container.querySelector('[role="tablist"]')).toBeTruthy());
    const generalSwitches = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(generalSwitches).toHaveLength(2);
    expect(container.textContent).toContain('Drive.AutoDetectMagnet');
    expect(container.textContent).toContain('Drive.AutoDetectShare');
    generalSwitches[0].click();
    expect(generalSwitches[0].checked).toBe(false);

    expect(container.querySelector('[aria-label="Drive.SettingsProxyMode"]')).toBeNull();

    // Switch to Transfer Settings (Web K dropdowns, CheckboxFieldTsx toggles, RadioFieldTsx radios)
    await click('Drive.SettingsTransfer');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.SettingsDownloadDir'));
    expect(container.querySelectorAll('select')).toHaveLength(0);
    const dropdownButtons = container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(dropdownButtons).toHaveLength(3);
    dropdownButtons[0].click();
    const option4 = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    .find((btn) => btn.textContent.trim() === '4');
    expect(option4).toBeTruthy();
    option4.click();

    expect(container.textContent).toContain('Drive.SettingsUseDefaultDir');
    expect(container.textContent).toContain('Drive.SettingsMaxUploads');
    expect(container.textContent).toContain('Drive.SettingsMaxDownloads');
    expect(container.textContent).toContain('Drive.SettingsSpeedUnlimited');
    expect(container.textContent).toContain('Drive.SettingsSpeedLimitTo');
    expect(container.textContent).toContain('Drive.SettingsMemoryBuffer');
    expect(container.textContent).toContain('Drive.SettingsPreventSleep');

    // Enable speed limit via Web K RadioFieldTsx and type value
    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"][name="input-radio-drive-download-speed"]');
    expect(radios).toHaveLength(2);
    const speedInput = container.querySelector<HTMLInputElement>('input[type="number"]');
    expect(speedInput.disabled).toBe(true);
    radios[1].click();
    expect(speedInput.disabled).toBe(false);
    speedInput.value = '2048';
    speedInput.dispatchEvent(new Event('input', {bubbles: true}));
    const saved = JSON.parse(localStorage.getItem('guangya.settings.web') || '{}');
    expect(saved.autoDetectMagnet).toBe(false);
    expect(saved.autoDetectShare).toBe(true);
    expect(saved.maxUploadTasks).toBe(4);
    expect(saved.downloadSpeedLimitEnabled).toBe(true);
    expect(saved.downloadSpeedLimitKBps).toBe(2048);
  } finally {
    localStorage.removeItem('guangya.settings.web');
    dispose();
  }
});

it('applies proxy settings before signing in to the drive', async() => {
  const {DriveProxySettings} = await import('@components/sidebarLeft/tabs/guangyaSettings');
  const {default: rootScope} = await import('@lib/rootScope');
  const previous = rootScope.myId;
  rootScope.myId = 123456 as PeerId;
  const bridge = vi.fn(async() => ({}));
  vi.stubGlobal('guangya', bridge);
  const container = document.createElement('div');
  document.body.append(container);
  const dispose = render(() => <Provider><DriveProxySettings /></Provider>, container);
  try {
    // Proxy settings default to direct and support switching to custom proxy
    const proxyModeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Drive.SettingsProxyMode"]');
    expect(proxyModeBtn).toBeTruthy();
    expect(proxyModeBtn.textContent).toContain('Drive.SettingsProxyDirect');
    proxyModeBtn.click();
    const customProxyOpt = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    .find((btn) => btn.textContent.includes('Drive.SettingsProxyCustom'));
    expect(customProxyOpt).toBeTruthy();
    const save = container.querySelector<HTMLButtonElement>('button.btn-primary');
    customProxyOpt.click();
    expect(save.disabled).toBe(true);
    expect(bridge).not.toHaveBeenCalled();
    const hostInput = container.querySelector<HTMLInputElement>('input[aria-label="Drive.SettingsProxyServer"]');
    const portInput = container.querySelector<HTMLInputElement>('input[aria-label="Drive.SettingsProxyPortPlaceholder"]');
    expect(hostInput).toBeTruthy();
    expect(portInput).toBeTruthy();
    hostInput.value = '127.0.0.1';
    hostInput.dispatchEvent(new Event('input', {bubbles: true}));
    portInput.value = '7890';
    portInput.dispatchEvent(new Event('input', {bubbles: true}));

    expect(bridge).not.toHaveBeenCalled();
    expect(localStorage.getItem('guangya.settings.123456')).toBeNull();
    expect(save.disabled).toBe(false);
    save.click();
    await vi.waitFor(() => expect(bridge).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(localStorage.getItem('guangya.settings.123456') || '{}');
    expect(saved.proxyMode).toBe('custom');
    expect(saved.proxyHost).toBe('127.0.0.1');
    expect(saved.proxyPort).toBe(7890);
    await vi.waitFor(() => expect(bridge).toHaveBeenLastCalledWith(expect.any(String),
      {op: 'setTransferConfig', config: saved}, undefined));
  } finally {
    dispose();
    localStorage.removeItem('guangya.settings.123456');
    rootScope.myId = previous;
    vi.stubGlobal('guangya', undefined);
  }
});

it('shows search history on focus, live suggestions while typing, and full filtered search results on submit', async() => {
  localStorage.removeItem('guangya.searchHistory.web');
  const searchRows = [
    {id: 'd1', name: '2010-2011年N4', folder: true, parentName: 'N4历年真题', updated: 1700000000},
    {id: 'v1', name: '2011讲解.mp4', folder: false, fileType: 2, size: 4096, parentName: '视频教程', updated: 1700000100}
  ];
  const bridge = vi.fn(async(_key: string, args: {op: string, name?: string, pageSize?: number}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'Tester'};
    if(args.op === 'files') return {items: []};
    if(args.op === 'search') return {items: searchRows, total: 525};
    return {};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  try {
    const input = await vi.waitFor(() => {
      const el = container.querySelector<HTMLInputElement>('input[type="search"]');
      expect(el).toBeTruthy();
      return el;
    });

    // Focus opens search history dropdown (empty initially)
    input.dispatchEvent(new FocusEvent('focus'));
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.SearchHistory'));
    expect(container.textContent).toContain('Drive.SearchNoHistory');

    // Typing fetches live suggestions and shows keyword highlights + total footer
    input.value = '11';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(bridge).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({op: 'search', name: '11', pageSize: 10}), undefined);
    expect(container.querySelector('mark')?.textContent).toBe('11');
    expect(container.textContent).toContain('Drive.SearchViewAll');

    // Submitting enters full search results page, records history, and filters by type
    input.form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    await vi.waitFor(() => expect(container.textContent).toContain('525'));
    expect(container.querySelectorAll('[data-entry]')).toHaveLength(2);
    expect(container.textContent).toContain('N4历年真题');
    expect(JSON.parse(localStorage.getItem('guangya.searchHistory.web') || '[]')).toEqual(['11']);

    // Filter by video type pill -> only 1 item remains
    const videoPill = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    .find((btn) => btn.textContent.includes('Downloads.Video'));
    expect(videoPill).toBeTruthy();
    videoPill.click();
    await vi.waitFor(() => expect(container.querySelectorAll('[data-entry]')).toHaveLength(1));

    // Clearing input and reopening dropdown shows saved history chip, and Clear removes it
    const clearInputBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Clear"]');
    expect(clearInputBtn).toBeTruthy();
    clearInputBtn.click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.SearchClear'));
    const clearHistBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((btn) => btn.textContent.includes('Drive.SearchClear'));
    clearHistBtn.click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.SearchNoHistory'));
    expect(localStorage.getItem('guangya.searchHistory.web')).toBeNull();
  } finally {
    localStorage.removeItem('guangya.searchHistory.web');
    dispose();
  }
});

it('renders recycle bin with clear tool, 4 sortable columns, and inline restore/delete actions', async() => {
  const nowSec = Math.floor(Date.now() / 1000);
  const bridge = vi.fn(async(_key: string, args: {op: string, orderBy?: number, sortType?: number}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'VIP User', vip: true};
    if(args.op === 'trash') {
      return {
        items: [{
          id: 'tr1',
          name: '新建文件夹-2026',
          folder: true,
          updated: nowSec - 86400
        }]
      };
    }
    return {items: []};
  });
  const {container, dispose} = drivePanel(bridge);
  try {
    const tabs = () => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    await vi.waitFor(() => expect(tabs()[3]?.disabled).toBe(false));
    tabs()[3].click();

    await vi.waitFor(() => expect(container.textContent).toContain('新建文件夹-2026'));
    expect(container.textContent).toContain('Drive.ClearTrash');
    expect(container.textContent).toContain('Drive.Retention');
    expect(container.textContent).toContain('Drive.Removed');
    expect(container.textContent).toContain('Drive.TrashDaysLeft');
    // Default trash request sorts by deletion time descending (orderBy: 12, sortType: 1)
    expect(bridge).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({op: 'trash', orderBy: 12, sortType: 1}), undefined);
    // Inline hover actions: restore + permanent delete
    const entry = container.querySelector('[data-entry]');
    expect(entry.querySelector('button[title="Drive.Restore"]')).toBeTruthy();
    expect(entry.querySelector('button[title="Drive.DeleteForever"]')).toBeTruthy();
  } finally {
    dispose();
  }
});

it('shows just one empty summary instead of a speed on empty upload and download lists', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => op === 'status' ? {signedIn: true} : {items: []});
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Transfers');
    for(const [tab, label] of [['Drive.TransferUpload', 'Drive.NoUpload'], ['Drive.DownloadFile', 'Drive.NoDownload']]) {
      await click(tab);
      await vi.waitFor(() => expect(container.textContent.split(label)).toHaveLength(2));
      expect(container.textContent).not.toContain('/s');
      expect(container.textContent).not.toContain('Drive.Status');
    }
  } finally {
    dispose();
  }
});

it('counts active downloads outside the transfer view and opens their progress from the rail', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const previous = rootScope.myId;
  rootScope.myId = 8453;
  const rows = [
    {name: 'running.zip', status: 1, size: 10240, position: 1024, speed: 1024},
    {name: 'paused.zip', status: 0, size: 10240, speed: 2048},
    {name: 'done.zip', status: 2, size: 10240}
  ];
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
    if(op === 'status') return {signedIn: true};
    return {items: op === 'downloads' ? rows : []};
  });
  const {container, dispose} = drivePanel(bridge);
  try {
    const rail = () => container.querySelector<HTMLButtonElement>('button[aria-label="Drive.Transfers"]');
    await vi.waitFor(() => expect(rail()?.textContent).toContain('1'));
    rail().click();
    await vi.waitFor(() => expect(container.textContent).toContain('running.zip'));
    expect(container.textContent).toContain('Downloads.Remaining');
    expect(container.textContent).not.toContain('tg->光鸭');
    expect(container.textContent).not.toContain('done.zip');
    expect(container.querySelector<HTMLProgressElement>('progress[aria-label="running.zip"]').value).toBe(1024);
  } finally {
    dispose();
    rootScope.myId = previous;
  }
});

it('shows both stages of a drive export in the existing lists and shares pause controls', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const {DownloadList} = await import('@components/sidebarLeft/tabs/downloadCenter');
  const {exportRunner, resetExports} = await import('@lib/files/telegramExportRunner');
  const previous = rootScope.myId;
  const managers = rootScope.managers;
  rootScope.myId = 8457;
  Object.defineProperty(rootScope, 'managers', {configurable: true, value: {}});
  const job = {
    id: 'export', file: {name: 'outgoing.mp4', size: 100}, target: {title: 'Target'},
    state: 'running', offset: 65, uploaded: 30
  };
  const bridge = vi.fn(async(_key: string, args: {op: string, action?: string, id?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op !== 'telegramTransfer') return {items: []};
    if(args.action === 'pause' && args.id === job.id) job.state = 'paused';
    return {owner: 'drive', jobs: [{...job}]};
  });
  const {container, dispose, click} = drivePanel(bridge);
  const parent = document.body.appendChild(document.createElement('div'));
  const close = render(() => <Provider><DownloadList managers={{} as AppManagers} close={vi.fn()} /></Provider>, parent);
  try {
    await exportRunner().list();
    const rail = () => container.querySelector<HTMLButtonElement>('button[aria-label="Drive.Transfers"]');
    await vi.waitFor(() => expect(rail()?.textContent).toContain('1'));
    rail().click();
    await vi.waitFor(() => expect(container.textContent).toContain(job.file.name));
    expect(container.textContent).not.toContain('Drive.ExportQueue');
    expect(container.querySelector('bdi[title^="outgoing.mp4"]').nextElementSibling.textContent).toBe('Drive.TagToTelegram');
    expect(container.querySelector<HTMLProgressElement>('progress[aria-label="outgoing.mp4"]').value).toBe(65);
    expect(parent.querySelector('article small').textContent).toContain('光鸭->tg Transfers.Upload');
    expect(parent.querySelector('article small').textContent).toContain('30%');
    const pause = () => container.querySelector<HTMLButtonElement>('button[aria-label="Pause"]:enabled');
    await vi.waitFor(() => expect(pause()).toBeTruthy());
    pause().click();
    await vi.waitFor(() => expect(parent.querySelector('button[aria-label="Downloads.Continue"]')).toBeTruthy());
    expect(container.textContent).toContain('Drive.StatusPaused');
    job.state = 'running';
    await exportRunner().list();
    await click('Drive.PauseAll');
    await vi.waitFor(() => expect(job.state).toBe('paused'));
    expect(bridge.mock.calls.some(([, args]) => args.op === 'controlDownloads')).toBe(false);
  } finally {
    close();
    dispose();
    resetExports(rootScope.myId);
    Object.defineProperty(rootScope, 'managers', {configurable: true, value: managers});
    rootScope.myId = previous;
  }
});

it('links Telegram downloads and drive uploads through pause, resume, failure, retry and cancellation', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const {restoreTransfers} = await import('@lib/files/transferRunner');
  const {downloads, cancelDownloads} = await import('@lib/files/activeDownloads');
  const previous = rootScope.myId;
  rootScope.myId = 8452;
  const job = {id: 'linked', name: 'linked.zip', size: 20, offset: 15, uploaded: 7, phase: 'download', status: 'running', stream: true};
  const commands: string[] = [];
  const bridge = vi.fn(async(_key: string, args: {op: string, action?: string, ids?: string[]}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op !== 'telegramTransfer') return {items: []};
    if(args.action === 'list') return {owner: 'drive', jobs: job.status === 'cancelled' ? [] : [{...job}]};
    expect(args.ids).toEqual([job.id]);
    commands.push(args.action);
    job.status = args.action === 'cancel' ? 'cancelled' : args.action === 'pause' ? 'paused' : 'running';
    return {owner: 'drive'};
  });
  const {container, dispose, click} = drivePanel(bridge);
  const task = () => downloads(rootScope.myId)[0];
  try {
    await restoreTransfers();
    await vi.waitFor(() => expect(container.querySelectorAll('button[aria-pressed]')).toHaveLength(4));
    container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[1].click();
    await click('Drive.TransferUpload');
    const badge = () => container.querySelectorAll('button[aria-pressed]')[1].textContent;
    expect(badge()).toContain('1');
    expect(container.textContent).toContain('Drive.TagFromTelegram');
    expect(container.textContent).toContain('Drive.Status');
    expect(container.textContent).toContain('linked.zip');
    const file = container.querySelector('bdi[title^="linked.zip"]');
    expect(file.getAttribute('title')).toContain('边下边传');
    expect(file.parentElement.textContent).not.toContain('边下边传');
    expect(file.nextElementSibling.textContent).toBe('Drive.TagFromTelegram');
    expect(file.parentElement.querySelector('button[aria-label="Pause"]')).toBeTruthy();
    expect(file.parentElement.querySelector('button[aria-label="Cancel"]')).toBeTruthy();
    expect(container.querySelector<HTMLProgressElement>('progress[aria-label="linked.zip"]').value).toBe(7);
    expect(task().progress().done).toBe(15);
    const pause = file.parentElement.querySelector<HTMLButtonElement>('button[aria-label="Pause"]');
    pause.focus();
    job.uploaded = 10;
    await restoreTransfers();
    expect(container.querySelector<HTMLProgressElement>('progress[aria-label="linked.zip"]').value).toBe(10);
    expect(document.activeElement).toBe(pause);
    task().pause();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.StatusPaused'));
    expect(badge()).not.toContain('1');
    await click('Continue');
    await vi.waitFor(() => expect(task().phase()).toBe('active'));
    job.status = 'failed';
    await restoreTransfers();
    expect(task().phase()).toBe('failed');
    await click('Drive.RetryTask');
    await vi.waitFor(() => expect(task().phase()).toBe('active'));
    await click('Pause');
    await vi.waitFor(() => expect(task().phase()).toBe('paused'));
    task().control('resume');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.Uploading'));
    cancelDownloads(rootScope.myId, [task()]);
    await vi.waitFor(() => expect(container.textContent).not.toContain('linked.zip'));
    expect(task()).toBeUndefined();
    expect(commands).toEqual(['pause', 'resume', 'resume', 'pause', 'resume', 'cancel']);
  } finally {
    dispose();
    rootScope.myId = previous;
    vi.stubGlobal('guangya', undefined);
  }
});

it('syncs folder-only quick access, shows pin badges, expands past 6 items and opens nested folders', async() => {
  const collected = [
    {id: 'f1', name: 'my', folder: true, collected: true},
    {id: 'f2', name: 'shared-check', folder: true, collected: true},
    {id: 'f3', name: 'exe', folder: true, collected: true},
    {id: 'f4', name: 'tgwebk', folder: true, collected: true},
    {id: 'f5', name: 'Telegram', folder: true, collected: true},
    {id: 'f6', name: 'virtual', folder: true, collected: true},
    {id: 'f7', name: 'nested-dir', folder: true, parentId: 'p1', collected: true}
  ];
  const rootItems = [
    {id: 'f3', name: 'exe', folder: true, collected: true},
    {id: 'f8', name: 'books', folder: true},
    {id: 'f9', name: 'extra', folder: true},
    {id: 'file1', name: 'readme.txt', size: 120}
  ];
  const bridge = vi.fn(async(_key: string, args: {op: string, id?: string, parentId?: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'Alice'};
    if(args.op === 'quickAccess') return {items: collected.map((entry) => ({...entry})), maxCount: 8};
    if(args.op === 'files') {
      if(args.parentId === 'f7') return {items: [{id: 'inner1', name: 'inside.md', size: 42}]};
      return {items: rootItems.map((entry) => ({...entry, collected: collected.some((q) => q.id === entry.id)}))};
    }
    if(args.op === 'collectFolder') {
      const target = rootItems.find((entry) => entry.id === args.id);
      if(target && !collected.some((entry) => entry.id === target.id)) {
        collected.unshift({...target, folder: true, collected: true});
      }
      return {};
    }
    if(args.op === 'uncollectFolder') {
      const idx = collected.findIndex((entry) => entry.id === args.id);
      if(idx !== -1) collected.splice(idx, 1);
      return {};
    }
    if(args.op === 'detail' && args.id === 'f7') {
      return {path: [{id: 'p1', name: 'Work', folder: true}]};
    }
    return {};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await vi.waitFor(() => expect(container.querySelectorAll('[data-quick-entry]')).toHaveLength(6));
    expect(container.querySelector('section[aria-label="Drive.Quick"]')).toBeTruthy();
    expect(container.textContent).toContain('Drive.QuickExpand');
    expect(container.textContent).not.toContain('nested-dir');

    // Expand quick access beyond 6 items and collapse back
    await click('Drive.QuickExpand');
    await vi.waitFor(() => expect(container.querySelectorAll('[data-quick-entry]')).toHaveLength(7));
    expect(container.textContent).toContain('Drive.QuickCollapse');
    expect(container.textContent).toContain('nested-dir');

    // File context menu must not offer quick access, while folder context menu must
    const entries = () => Array.from(container.querySelectorAll<HTMLElement>('[data-entry]'));
    const fileRow = entries().find((el) => el.textContent.includes('readme.txt'));
    fileRow.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    expect(container.querySelector('[role="dialog"]').textContent).not.toContain('Drive.Pin');
    expect(container.querySelector('[role="dialog"]').textContent).not.toContain('Drive.Unpin');
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));

    // Add unpinned folder 'books' to quick access via context menu -> shows pin badge + syncs to server
    const booksRow = () => entries().find((el) => el.textContent.includes('books'));
    expect(booksRow().querySelector('button[aria-label="Drive.Unpin"]')).toBeNull();
    booksRow().dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Drive.Pin'));
    await click('Drive.Pin');
    await vi.waitFor(() => expect(booksRow().querySelector('button[aria-label="Drive.Unpin"]')).toBeTruthy());
    expect(bridge.mock.calls.some(([, args]) => args.op === 'collectFolder' && args.id === 'f8')).toBe(true);
    expect(container.querySelectorAll('[data-quick-entry]')).toHaveLength(8);

    // At maxCount (8), trying to pin another folder warns with Drive.QuickLimit without calling collectFolder
    const extraRow = () => entries().find((el) => el.textContent.includes('extra'));
    extraRow().dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Drive.Pin'));
    await click('Drive.Pin');
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.QuickLimit'));
    expect(bridge.mock.calls.some(([, args]) => args.op === 'collectFolder' && args.id === 'f9')).toBe(false);

    // Click pin icon directly on 'books' row to unpin without navigating
    booksRow().querySelector<HTMLButtonElement>('button[aria-label="Drive.Unpin"]').click();
    await vi.waitFor(() => expect(booksRow().querySelector('button[aria-label="Drive.Unpin"]')).toBeNull());
    expect(bridge.mock.calls.some(([, args]) => args.op === 'uncollectFolder' && args.id === 'f8')).toBe(true);
    expect(container.querySelectorAll('[data-quick-entry]')).toHaveLength(7);

    // Clicking a nested quick access folder resolves full breadcrumb path and hides quick access outside root
    const nestedCard = Array.from(container.querySelectorAll<HTMLElement>('[data-quick-entry]'))
    .find((el) => el.textContent.includes('nested-dir'));
    nestedCard.click();
    await vi.waitFor(() => expect(container.textContent).toContain('inside.md'));
    expect(container.querySelector('section[aria-label="Drive.Quick"]')).toBeNull();
    expect(container.textContent).toContain('Work');
    expect(container.textContent).toContain('nested-dir');
  } finally {
    dispose();
  }
});

it('hides traffic packs and close buttons on Android APK, shows back-to-tgwebk row, and keeps Vault header accurate', async() => {
  const prevPlatform = document.documentElement.getAttribute('data-platform');
  document.documentElement.setAttribute('data-platform', 'android');
  const onClose = vi.fn();
  const bridge = vi.fn(async(_key: string, args: {op: string}) => {
    if(args.op === 'status') return {signedIn: true};
    if(args.op === 'profile') return {name: 'U_4661', vip: true, used: 1024, total: 10240};
    if(args.op === 'trash') return {items: [{id: 't1', name: 'old.zip', updated: 1760000000}]};
    return {items: []};
  });
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya onClose={onClose} /></Provider>, container);
  try {
    const navButtons = () => container.querySelectorAll<HTMLButtonElement>('nav button');
    await vi.waitFor(() => expect(navButtons()).toHaveLength(4));
    // Home has no close X button
    expect(container.querySelector('button[aria-label="Close"]')).toBeNull();

    // Switch to Me tab: no Close X, no DirectTraffic / ShareTraffic, has Back to tgwebk row
    navButtons()[3].click();
    await vi.waitFor(() => expect(container.textContent).toContain('U_4661'));
    expect(container.querySelector('button[aria-label="Close"]')).toBeNull();
    expect(container.textContent).not.toContain('Drive.DirectTraffic');
    expect(container.textContent).not.toContain('Drive.ShareTraffic');
    const exitRow = container.querySelector<HTMLButtonElement>('button[data-mobile-exit="1"]');
    expect(exitRow).toBeTruthy();

    // Open Trash then return to Me and open Vault: Vault unlock header must say Drive.Vault, not Drive.Trash, and hide bottom nav
    const findBtn = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((btn) => btn.textContent.includes(label));
    findBtn('Drive.Trash').click();
    await vi.waitFor(() => expect(container.textContent).toContain('old.zip'));
    expect(container.querySelector('nav')).toBeNull();
    container.querySelector<HTMLButtonElement>('button[data-mobile-back="1"]').click();
    await vi.waitFor(() => expect(container.querySelector('nav')).toBeTruthy());
    findBtn('Drive.Vault').click();
    await vi.waitFor(() => expect(container.querySelector('input[type="password"]')).toBeTruthy());
    expect(container.querySelector('nav')).toBeNull();
    expect(container.textContent).toContain('Drive.Vault');
    expect(container.textContent).not.toContain('Drive.Trash');
    const vaultInput = container.querySelector<HTMLInputElement>('input[type="password"]');
    const eyeBtn = vaultInput.parentElement.querySelector<HTMLButtonElement>('button[aria-pressed]');
    expect(eyeBtn?.getAttribute('aria-pressed')).toBe('false');
    eyeBtn.click();
    expect(vaultInput.type).toBe('text');
    expect(eyeBtn.getAttribute('aria-pressed')).toBe('true');
    eyeBtn.click();
    expect(vaultInput.type).toBe('password');

    // Back to Me and click Back to tgwebk row
    container.querySelector<HTMLButtonElement>('button[data-mobile-back="1"]').click();
    await vi.waitFor(() => expect(container.querySelector('button[data-mobile-exit="1"]')).toBeTruthy());
    container.querySelector<HTMLButtonElement>('button[data-mobile-exit="1"]').click();
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    if(prevPlatform == null) document.documentElement.removeAttribute('data-platform');
    else document.documentElement.setAttribute('data-platform', prevPlatform);
  }
});
