import {afterEach, beforeAll, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import Provider, {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
let Guangya: typeof import('@components/sidebarLeft/tabs/guangya').default;
beforeAll(async() => {
  stubComponentGlobals();
  registerHotReloadGuard({});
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
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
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
    await vi.waitFor(() => expect(container.textContent).toContain('Drive user'));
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
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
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
    tabs()[1].click();
    await vi.waitFor(() => expect(tabs()[1].getAttribute('aria-pressed')).toBe('true'));
    await vi.waitFor(() => expect(tabs()[2].disabled).toBe(false));
    tabs()[2].click();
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
  const folder = () => container.querySelector('bdi')?.closest<HTMLElement>('.row');
  try {
    await vi.waitFor(() => expect(folder()).toBeTruthy());
    folder().click();
    await vi.waitFor(() => expect(container.textContent).toContain('Drive.Empty'));
    const parent = Array.from(container.querySelectorAll<HTMLElement>('.row')).find((row) => row.textContent.includes('Drive.Parent'));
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
  const folder = () => container.querySelector('bdi')?.closest<HTMLElement>('.row');
  try {
    await vi.waitFor(() => expect(container.textContent).toContain('Alice'));
    const space = container.querySelector('progress');
    expect(space.value).toBe(12);
    expect(space.max).toBe(100);
    expect(container.querySelector('[role=radio][aria-checked=true]')).toBeTruthy();
    expect(folder().textContent).toContain('Projects');
    folder().querySelector('button').click();
    await vi.waitFor(() => expect(container.querySelector('.row-clickable.danger, .hover-danger-effect')).toBeTruthy());
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual(['status', 'files', 'profile']);
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent.includes('Drive.BackToList')).click();
    folder().click();
    await vi.waitFor(() => expect(container.textContent).toContain('child.txt'));
    expect(bridge.mock.calls[3][1]).toMatchObject({op: 'files', parentId: '1'});
  } finally {
    dispose();
  }
});

function drivePanel(bridge: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('guangya', bridge);
  const container = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <Provider><Guangya /></Provider>, container);
  const control = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.row, button'))
  .find((row) => row.textContent.includes(label) && !row.hasAttribute('disabled') && !row.classList.contains('is-disabled'));
  const click = async(label: string) => {
    await vi.waitFor(() => expect(control(label)).toBeTruthy());
    control(label).click();
  };
  return {container, dispose, click};
}

it.each(['ltr', 'rtl'])('shows thumbnails without downloading the originals and previews on click in %s', async(dir) => {
  document.documentElement.dir = dir;
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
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
    expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual(['status', 'files', 'profile']);
    await click('photo.jpg');
    await vi.waitFor(() => expect(container.querySelector('img[src="/original"]')).toBeTruthy());
    expect(bridge.mock.calls[3][1]).toMatchObject({op: 'preview', kind: 'image', id: '2'});
  } finally {
    dispose();
  }
});

it('unlocks a vault, hides sharing and deletion and locks it before returning to files', async() => {
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
    if(op === 'status') return {signedIn: true};
    if(op === 'unlock') return {root: 'root', ref: 'session'};
    if(op === 'vault') return {items: [{id: '1', name: 'private.bin'}]};
    return {items: []};
  });
  const {container, dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Vault');
    const field = container.querySelector<HTMLInputElement>('input[type=password]:not([aria-hidden=true])');
    field.value = 'example';
    await click('Drive.Unlock');
    await click('private.bin');
    expect(field.value).toBe('');
    expect(bridge.mock.calls[3][1]).toMatchObject({op: 'unlock', password: 'example'});
    expect(container.textContent).not.toContain('Drive.Share');
    expect(container.textContent).not.toContain('Drive.Remove');
    await click('Drive.BackToList');
    await click('Drive.Lock');
    await vi.waitFor(() => expect(bridge.mock.calls.map(([, args]) => args.op)).toEqual([
      'status', 'files', 'profile', 'unlock', 'vault', 'lock', 'files'
    ]));
    expect(container.textContent).not.toContain('private.bin');
    expect(bridge.mock.calls[4][1]).toMatchObject({vault: 'session'});
    expect(bridge.mock.calls[6][1]).not.toHaveProperty('vault');
  } finally {
    dispose();
  }
});

it('selects all files for a batch move and submits only at the destination', async() => {
  const files = [{id: '1', name: 'one'}, {id: '2', name: 'two'}];
  const bridge = vi.fn(async(_key: string, {op}: {op: string}) => {
    if(op === 'status') return {signedIn: true};
    return {items: files.map((file) => ({...file}))};
  });
  const {dispose, click} = drivePanel(bridge);
  try {
    await click('Drive.Batch');
    await click('Drive.All');
    await click('MultiAccount.More');
    await click('Drive.Move');
    await click('Drive.Here');
    await vi.waitFor(() => expect(bridge.mock.calls[4][1]).toEqual({op: 'move', ids: ['1', '2'], parentId: ''}));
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
    await vi.waitFor(() => expect(container.querySelector('video[src="/vod-video"]')).toBeTruthy());
    container.querySelector('video').dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(container.querySelector('video[src="/raw-video.mp4"]')).toBeTruthy());
    await click('Downloads.Next');
    await vi.waitFor(() => expect(container.querySelector('img[src="/photo.png"]')).toBeTruthy());
    await click('Drive.BackToList');
    await click('Drive.List');
    expect(container.querySelectorAll('.row img[loading="lazy"]')).toHaveLength(2);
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
    await vi.waitFor(() => expect(tabs()).toHaveLength(4));
    tabs()[2].click();
    await click('ubuntu.iso');
    await click('Drive.CheckTask');
    await vi.waitFor(() => expect(container.textContent).toContain('15%'));
    await click('Drive.RetryTask');
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, args]) => args.op === 'retryTask' && args.id === 't9')).toBe(true));
    await vi.waitFor(() => expect(tabs()).toHaveLength(4));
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
