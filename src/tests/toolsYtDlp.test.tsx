import {describe, expect, it, vi, beforeAll, beforeEach, afterEach} from 'vitest';
import {render} from 'solid-js/web';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import {ytDlpSettingsFor} from '@lib/files/exportSettings';
import rootScope from '@lib/rootScope';
import lang, {downloadsZh} from '@/lang';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));

let YtDlpWorkbench: typeof import('@components/sidebarLeft/tabs/ytdlp').default;
beforeAll(async() => {
  stubComponentGlobals();
  YtDlpWorkbench = (await import('@components/sidebarLeft/tabs/ytdlp')).default;
});

describe('Tools & yt-dlp workbench', () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    container.remove();
    delete (globalThis as any).desktopYtDlp;
    localStorage.clear();
  });

  it('registers Tools and yt-dlp translations in both English and Simplified Chinese', () => {
    expect(lang['Tools.Title']).toBe('Tools');
    expect(lang['Tools.YtDlp']).toBe('yt-dlp');
    expect(downloadsZh['Tools.Title']).toBe('工具');
    expect(downloadsZh['Tools.YtDlp']).toBe('yt-dlp');
    expect(downloadsZh['Tools.YtDlpEnvIsolated']).toContain('完全内置');
    expect(lang['Tools.YtDlpAccountsTab']).toBe('Accounts & Cookies');
    expect(downloadsZh['Tools.YtDlpAccountsTab']).toBe('账号与 Cookie');
    expect(lang['Tools.YtDlpEnvironmentTab']).toBe('Environment');
    expect(downloadsZh['Tools.YtDlpEnvironmentTab']).toBe('环境与存储');
    expect(lang['Tools.YtDlpSettings']).toBe('Settings');
    expect(downloadsZh['Tools.YtDlpSettings']).toBe('设置');
  });

  it('renders workbench, inspects a link, and starts a download via desktopYtDlp bridge', async() => {
    const inspect = vi.fn().mockResolvedValue({
      isPlaylist: false,
      id: 'abc123',
      title: 'Sample Video',
      uploader: 'Channel',
      extractor: 'YouTube',
      webpageUrl: 'https://example.com/watch?v=abc123',
      duration: 125,
      formats: [{
        formatId: '137',
        ext: 'mp4',
        resolution: '1920x1080',
        height: 1080,
        hasVideo: true,
        hasAudio: false
      }]
    });
    const download = vi.fn().mockResolvedValue({
      id: 'task-1',
      url: 'https://example.com/watch?v=abc123',
      title: 'Sample Video',
      status: 'downloading',
      progress: 42,
      downloadDir: 'Downloads',
      request: {url: 'https://example.com/watch?v=abc123', mode: 'video'},
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    const list = vi.fn().mockResolvedValue({tasks: []});
    const status = vi.fn().mockResolvedValue({
      available: true,
      platform: 'desktop',
      bundled: true,
      ytdlp: {ready: true, version: '2026.12.12'},
      ffmpeg: {ready: true, version: 'ffmpeg 7.1'},
      jsRuntime: {ready: true, name: 'deno', version: 'deno 2.9.10'},
      defaultDownloadDir: 'E:\\Downloads'
    });
    const getConfig = vi.fn().mockResolvedValue({
      downloadDir: '',
      mode: 'video',
      quality: 'best',
      videoContainer: 'mp4',
      audioFormat: 'mp3',
      subtitles: 'none',
      embedSubtitles: false,
      embedThumbnail: false,
      embedMetadata: true,
      maxConcurrent: 2,
      proxyMode: 'none',
      proxyUrl: '',
      cookieSource: 'auto',
      cookiesText: '# Netscape HTTP Cookie File\n',
      filenameTemplate: ''
    });
    const listSites = vi.fn().mockResolvedValue({
      supportsInAppLogin: true,
      paths: {loginDir: 'E:\\Login\\YtDlp', cookiesDir: 'E:\\Login\\YtDlp\\Cookies', cacheDir: 'E:\\Cache\\YtDlp'},
      sites: [{
        id: 'bilibili',
        name: 'Bilibili',
        loginUrl: 'https://passport.bilibili.com/login',
        homeUrl: 'https://www.bilibili.com/',
        domains: ['bilibili.com', 'b23.tv'],
        tier: 'primary',
        color: '#fb7299',
        custom: false,
        loggedIn: false,
        enabled: true,
        hasAuthCookie: false,
        cookieCount: 0
      }, {
        id: 'custom-example-org',
        name: 'ExampleOrg',
        loginUrl: 'https://example.org/login',
        homeUrl: 'https://example.org/',
        domains: ['example.org'],
        tier: 'custom',
        color: '#3390ec',
        iconDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        custom: true,
        loggedIn: false,
        enabled: true,
        hasAuthCookie: false,
        cookieCount: 0
      }]
    });
    const loginSite = vi.fn().mockResolvedValue({
      ok: true,
      saved: true,
      sites: [{
        id: 'bilibili',
        name: 'Bilibili',
        loginUrl: 'https://passport.bilibili.com/login',
        homeUrl: 'https://www.bilibili.com/',
        domains: ['bilibili.com', 'b23.tv'],
        tier: 'primary',
        color: '#fb7299',
        custom: false,
        loggedIn: true,
        enabled: true,
        hasAuthCookie: true,
        cookieCount: 5
      }]
    });

    (globalThis as any).desktopYtDlp = {
      status,
      transfer: vi.fn(),
      inspect,
      download,
      list,
      cancel: vi.fn().mockResolvedValue({ok: true}),
      retry: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue({ok: true}),
      clear: vi.fn().mockResolvedValue({tasks: []}),
      pickDir: vi.fn().mockResolvedValue('E:\\Videos'),
      openFile: vi.fn().mockResolvedValue(true),
      getConfig,
      setConfig: vi.fn().mockImplementation(async(patch) => patch),
      listSites,
      loginSite,
      importSiteCookies: vi.fn().mockResolvedValue({
        ok: true,
        saved: true,
        sites: [{
          id: 'bilibili',
          name: 'Bilibili',
          loginUrl: 'https://passport.bilibili.com/login',
          homeUrl: 'https://www.bilibili.com/',
          domains: ['bilibili.com', 'b23.tv'],
          authCookies: ['SESSDATA', 'DedeUserID'],
          tier: 'primary',
          color: '#fb7299',
          custom: false,
          loggedIn: true,
          enabled: true,
          hasAuthCookie: true,
          cookieCount: 2
        }]
      }),
      logoutSite: vi.fn().mockResolvedValue({ok: true, sites: []}),
      setSiteEnabled: vi.fn().mockResolvedValue({ok: true, sites: []}),
      addCustomSite: vi.fn().mockResolvedValue({ok: true, sites: []}),
      removeCustomSite: vi.fn().mockResolvedValue({ok: true, sites: []}),
      clearCache: vi.fn().mockResolvedValue({ok: true, clearedBytes: 1024})
    };

    dispose = render(() => <YtDlpWorkbench />, container);

    await vi.waitFor(() => expect(status).toHaveBeenCalled());
    await vi.waitFor(() => expect(listSites).toHaveBeenCalled());
    // Official yt-dlp icon image is rendered (not a hand-drawn SVG)
    const brandImgs = Array.from(container.querySelectorAll('img'));
    expect(brandImgs.length).toBeGreaterThanOrEqual(2);
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    textarea.value = 'https://example.com/watch?v=abc123';
    textarea.dispatchEvent(new Event('input', {bubbles: true}));

    // Zero native <select> elements: all dropdowns use WebK-styled listbox buttons
    expect(container.querySelectorAll('select')).toHaveLength(0);

    const openSelect = (name: string, root: ParentNode = container) => {
      const btn = root.querySelector<HTMLButtonElement>(`button[aria-haspopup="listbox"][data-select-name="${name}"]`);
      expect(btn).toBeTruthy();
      btn.click();
      return btn;
    };

    const chooseSelect = (name: string, value: string, root: ParentNode = container) => {
      openSelect(name, root);
      const menu = container.querySelector<HTMLElement>(`[data-select-menu="${name}"]`);
      expect(menu).toBeTruthy();
      const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options.length).toBeGreaterThan(0);
      const option = options.find((opt) => opt.dataset.optionValue === value);
      expect(option).toBeTruthy();
      option.click();
      expect(container.querySelector(`[data-select-menu="${name}"]`)).toBeNull();
    };

    // Quick parameter pills open with full options and update state
    chooseSelect('quickQuality', '1080');
    expect(container.querySelector('button[data-select-name="quickQuality"]')?.textContent).toContain('1080p');
    chooseSelect('quickContainer', 'mkv');
    expect(container.querySelector('button[data-select-name="quickContainer"]')?.textContent).toContain('MKV');
    chooseSelect('quickMode', 'audio');
    chooseSelect('quickAudioFormat', 'flac');
    expect(container.querySelector('button[data-select-name="quickAudioFormat"]')?.textContent).toContain('FLAC');
    chooseSelect('quickMode', 'video');

    // Opening one dropdown closes the previously open dropdown
    openSelect('quickQuality');
    expect(container.querySelector('[data-select-menu="quickQuality"]')).toBeTruthy();
    openSelect('quickContainer');
    expect(container.querySelector('[data-select-menu="quickQuality"]')).toBeNull();
    expect(container.querySelector('[data-select-menu="quickContainer"]')).toBeTruthy();
    // Escape closes the dropdown cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    expect(container.querySelector('[data-select-menu="quickContainer"]')).toBeNull();

    // Transfer destination & mode dropdowns
    const destBtn = container.querySelector<HTMLButtonElement>('button[data-select-name="destination"]');
    expect(destBtn?.textContent).toMatch(/Tools\.YtDlpLocal|Local only|仅本地/);
    chooseSelect('destination', 'drive');
    const methodBtn = container.querySelector<HTMLButtonElement>('button[data-select-name="transferMode"]');
    expect(methodBtn?.textContent).toMatch(/Drive\.TelegramNormal|After download|下载后上传/);
    chooseSelect('transferMode', 'stream');
    const buttons = Array.from(container.querySelectorAll('button'));
    const submit = buttons.find(b => /Tools\.YtDlpStartTransfer|Start transfer|开始转存/.test(b.textContent));
    expect(submit?.disabled).toBe(true);
    const inspectBtn = buttons.find((b) => b.textContent?.includes('Tools.YtDlpInspect') || b.textContent?.includes('Inspect') || b.textContent?.includes('解析'));
    expect(inspectBtn).toBeTruthy();
    inspectBtn.click();

    await vi.waitFor(() => expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://example.com/watch?v=abc123'
    })));
    await vi.waitFor(() => expect(container.textContent).toContain('Sample Video'));
    const modal = container.querySelector('[role="dialog"]');
    expect(modal.querySelectorAll('select')).toHaveLength(0);
    expect(modal.querySelector('button[data-select-name="destination"]')?.textContent).toMatch(/Drive\.Guangya|Guangya|光鸭/);
    expect(modal.querySelector('button[data-select-name="transferMode"]')?.textContent).toMatch(/Drive\.TelegramStream|Stream|边下边传/);

    // Escape closes an open dropdown inside the modal without dismissing the modal itself
    openSelect('inspectQuality', modal);
    expect(container.querySelector('[data-select-menu="inspectQuality"]')).toBeTruthy();
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    expect(container.querySelector('[data-select-menu="inspectQuality"]')).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();

    // Custom format mode dropdown populates inspected formats
    const customModeBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpModeCustom') || b.textContent?.includes('Custom') || b.textContent?.includes('自定义')
    );
    expect(customModeBtn).toBeTruthy();
    customModeBtn.click();
    openSelect('inspectFormat', modal);
    const fmtMenu = container.querySelector<HTMLElement>('[data-select-menu="inspectFormat"]');
    expect(fmtMenu).toBeTruthy();
    expect(fmtMenu.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(fmtMenu.textContent).toContain('137');
    fmtMenu.querySelector<HTMLButtonElement>('[data-option-value="137"]').click();
    const videoModeBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpModeVideo') || b.textContent?.includes('Video') || b.textContent?.includes('视频')
    );
    videoModeBtn.click();

    chooseSelect('destination', 'local', modal);
    expect(container.querySelector('button[data-select-name="destination"]')?.textContent).toMatch(/Tools\.YtDlpLocal|Local only|仅本地/);

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpStartDownload') || b.textContent?.includes('Start Download') || b.textContent?.includes('开始下载')
    );
    expect(startBtn).toBeTruthy();
    startBtn.click();

    await vi.waitFor(() => expect(download).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://example.com/watch?v=abc123',
      title: 'Sample Video',
      mode: 'video',
      quality: '1080',
      videoContainer: 'mkv'
    })));
    expect(download.mock.calls[0][0].transfer).toBeUndefined();
    expect(download.mock.calls[0][0].embedMetadata).toBe(true);

    // Modal should close after submitting download, and quick-parameter controls remain available
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull());
    const reopenBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpReopenInspect') || b.textContent?.includes('Last inspected') || b.textContent?.includes('上次解析')
    );
    expect(reopenBtn).toBeTruthy();

    // Switch to Accounts & Cookies tab and verify in-app site login + manual cookies textarea
    const accountsTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpAccountsTab') || b.textContent?.includes('Accounts & Cookies') || b.textContent?.includes('账号与 Cookie')
    );
    expect(accountsTab).toBeTruthy();
    accountsTab.click();

    await vi.waitFor(() => expect(container.textContent).toContain('Bilibili'));
    // Both built-in Bilibili and custom ExampleOrg render real website <img> icons (no generated monogram letters)
    const siteImgs = Array.from(container.querySelectorAll('img'));
    expect(siteImgs.some((img) => img.getAttribute('src')?.includes('data:image/png;base64,'))).toBe(true);
    expect(siteImgs.length).toBeGreaterThanOrEqual(4);
    const loginBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpSiteLogin') || b.textContent?.trim() === 'Sign in' || b.textContent?.trim() === '登录'
    );
    expect(loginBtn).toBeTruthy();
    loginBtn.click();
    await vi.waitFor(() => expect(loginSite).toHaveBeenCalledWith('bilibili'));
    expect(container.querySelector('textarea')).toBeTruthy();

    // Verify Cookie Login button opens modal and submits site cookies without password
    const cookieLoginBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button:not([aria-haspopup="listbox"])')).find((b) =>
      b.textContent?.includes('Tools.YtDlpSiteCookie') || b.textContent?.includes('Cookie Login') || b.textContent?.includes('Cookie 登录')
    );
    expect(cookieLoginBtn).toBeTruthy();
    cookieLoginBtn.click();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeTruthy());
    const modalArea = container.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement;
    expect(modalArea).toBeTruthy();
    modalArea.value = 'SESSDATA=abc123; DedeUserID=42';
    modalArea.dispatchEvent(new Event('input', {bubbles: true}));
    const saveCookieBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('Tools.YtDlpSiteCookieSave') || b.textContent?.includes('Save & Sign in') || b.textContent?.includes('保存并登录')
    );
    expect(saveCookieBtn).toBeTruthy();
    saveCookieBtn.click();
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.importSiteCookies).toHaveBeenCalledWith('bilibili', 'SESSDATA=abc123; DedeUserID=42'));

    // Accounts tab focuses on logins & manual cookies (cookie source moved to Settings)
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(container.querySelector('button[data-select-name="cookieSource"]')).toBeNull();

    // Switch to independent Environment & Storage tab and verify engine + cache UI
    const envTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
      b.textContent?.includes('Tools.YtDlpEnvironmentTab') || b.textContent?.includes('Environment') || b.textContent?.includes('环境与存储')
    );
    expect(envTab).toBeTruthy();
    envTab.click();
    await vi.waitFor(() => expect(container.textContent).toContain('2026.12.12'));
    expect(container.textContent).toContain('Cache\\YtDlp');
    expect(container.querySelector('button[data-select-name="settingsQuality"]')).toBeNull();

    // Switch to Settings tab and verify Telegram WebK Section/Row layout & auto-saved preferences
    const settingsTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
      b.textContent?.includes('Tools.YtDlpSettings') || b.textContent?.includes('Settings') || b.textContent?.includes('设置')
    );
    expect(settingsTab).toBeTruthy();
    settingsTab.click();
    await vi.waitFor(() => expect(container.querySelector('button[data-select-name="settingsQuality"]')).toBeTruthy());
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(container.querySelectorAll('.sidebar-left-section').length).toBeGreaterThanOrEqual(5);
    expect(container.querySelectorAll('.row').length).toBeGreaterThanOrEqual(10);

    chooseSelect('settingsMode', 'audio');
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({mode: 'audio'}));
    chooseSelect('settingsQuality', '2160');
    chooseSelect('settingsContainer', 'webm');
    chooseSelect('settingsAudioFormat', 'opus');
    chooseSelect('settingsMaxConcurrent', '4');
    chooseSelect('settingsSubtitles', 'zh-en');
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({subtitles: 'zh-en'}));
    // Subtitles != none reveals the embed subtitles toggle
    const toggles = Array.from(container.querySelectorAll<HTMLInputElement>('.row input[type="checkbox"]'));
    expect(toggles).toHaveLength(3);
    toggles[0].click();
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({embedSubtitles: true}));

    // Transfer defaults inside Settings sync with ytDlpSettingsFor(user)
    chooseSelect('settingsTransferTelegram', 'stream');
    expect(ytDlpSettingsFor(rootScope.myId).read().telegram).toBe(true);
    chooseSelect('settingsTransferDrive', 'stream');
    expect(ytDlpSettingsFor(rootScope.myId).read().drive).toBe(true);

    // Network & Cookie policy settings
    chooseSelect('settingsProxyMode', 'custom');
    await vi.waitFor(() => expect(container.querySelector<HTMLInputElement>('input[name="settingsProxyUrl"]')).toBeTruthy());
    const proxyInput = container.querySelector<HTMLInputElement>('input[name="settingsProxyUrl"]');
    proxyInput.value = 'http://127.0.0.1:7890';
    proxyInput.dispatchEvent(new Event('input', {bubbles: true}));
    proxyInput.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({proxyUrl: 'http://127.0.0.1:7890'}));

    chooseSelect('settingsCookieSource', 'sites');
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({cookieSource: 'sites'}));

    // Pick save directory auto-saves downloadDir
    const saveDirRow = Array.from(container.querySelectorAll<HTMLElement>('.row')).find((r) =>
      r.textContent?.includes('Tools.YtDlpSaveTo') || r.textContent?.includes('Save folder') || r.textContent?.includes('保存目录')
    );
    expect(saveDirRow).toBeTruthy();
    saveDirRow.click();
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith({downloadDir: 'E:\\Videos'}));

    // Reset Default Settings restores defaults while preserving manual cookiesText
    const resetRow = Array.from(container.querySelectorAll<HTMLElement>('.row')).find((r) =>
      r.textContent?.includes('Tools.YtDlpResetSettings') || r.textContent?.includes('Reset Default Settings') || r.textContent?.includes('恢复默认设置')
    );
    expect(resetRow).toBeTruthy();
    resetRow.click();
    await vi.waitFor(() => expect((globalThis as any).desktopYtDlp.setConfig).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'video',
      quality: 'best',
      videoContainer: 'mp4',
      audioFormat: 'mp3',
      subtitles: 'none',
      proxyMode: 'none',
      cookieSource: 'auto',
      cookiesText: '# Netscape HTTP Cookie File\n'
    })));
    expect(ytDlpSettingsFor(rootScope.myId).read()).toEqual({telegram: false, drive: false});
  });

  it('supports narrow bottom-sheet dropdowns, registerBack dismissal, and standalone child documents', async() => {
    (globalThis as any).desktopYtDlp = {
      status: vi.fn().mockResolvedValue({
        available: true,
        platform: 'android',
        bundled: true,
        ytdlp: {ready: true, version: '2026.12.12'},
        ffmpeg: {ready: true, version: 'ffmpeg 7.1'},
        jsRuntime: {ready: true, name: 'quickjs', version: 'quickjs'},
        defaultDownloadDir: 'Downloads'
      }),
      inspect: vi.fn(),
      download: vi.fn(),
      list: vi.fn().mockResolvedValue({tasks: []}),
      cancel: vi.fn().mockResolvedValue({ok: true}),
      retry: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue({ok: true}),
      clear: vi.fn().mockResolvedValue({tasks: []}),
      pickDir: vi.fn().mockResolvedValue(null),
      openFile: vi.fn().mockResolvedValue(true),
      getConfig: vi.fn().mockResolvedValue({}),
      setConfig: vi.fn().mockImplementation(async(patch) => patch),
      listSites: vi.fn().mockResolvedValue({supportsInAppLogin: true, sites: []})
    };

    let closeOverlay: (() => boolean) | undefined;
    dispose = render(() => <YtDlpWorkbench registerBack={(fn) => closeOverlay = fn} />, container);
    const root = container.firstElementChild as HTMLElement;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({})
    });

    const qualityBtn = container.querySelector<HTMLButtonElement>('button[data-select-name="quickQuality"]');
    expect(qualityBtn).toBeTruthy();
    qualityBtn.click();

    // Narrow viewport opens bottom-sheet listbox with all 7 quality options
    const sheetMenu = container.querySelector<HTMLElement>('[data-select-menu="quickQuality"]');
    expect(sheetMenu).toBeTruthy();
    expect(sheetMenu.querySelectorAll('[role="option"]')).toHaveLength(7);

    // Android back button closes the open dropdown first without closing the workbench
    expect(closeOverlay?.()).toBe(true);
    expect(container.querySelector('[data-select-menu="quickQuality"]')).toBeNull();
    expect(closeOverlay?.()).toBe(false);

    // Selecting an option from the bottom sheet updates value and closes sheet
    qualityBtn.click();
    const opt720 = container.querySelector<HTMLButtonElement>('[data-select-menu="quickQuality"] [data-option-value="720"]');
    expect(opt720).toBeTruthy();
    opt720.click();
    expect(qualityBtn.textContent).toContain('720p');
    expect(container.querySelector('[data-select-menu="quickQuality"]')).toBeNull();
    dispose();
    dispose = undefined;

    // Verify rendering inside a separate child document (Desktop openCloudDriveWindow)
    const childDoc = document.implementation.createHTMLDocument('yt-dlp');
    const childRoot = childDoc.createElement('div');
    childDoc.body.append(childRoot);
    dispose = render(() => <YtDlpWorkbench />, childRoot);

    const childBtn = childRoot.querySelector<HTMLButtonElement>('button[data-select-name="quickContainer"]');
    expect(childBtn).toBeTruthy();
    childBtn.click();

    // Menu mounts inside the child document's workbench root, never leaking into main document
    const childMenu = childRoot.querySelector<HTMLElement>('[data-select-menu="quickContainer"]');
    expect(childMenu).toBeTruthy();
    expect(childMenu.ownerDocument).toBe(childDoc);
    expect(document.body.querySelector('[data-select-menu="quickContainer"]')).toBeNull();
    expect(childMenu.querySelectorAll('[role="option"]')).toHaveLength(4);
    childMenu.querySelector<HTMLButtonElement>('[data-option-value="webm"]').click();
    expect(childBtn.textContent).toContain('WebM');
  });
});
