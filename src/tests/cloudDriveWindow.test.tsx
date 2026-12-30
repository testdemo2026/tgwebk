import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {onCleanup} from 'solid-js';
import {hasMouseMovedSinceDown} from '@helpers/dom/clickEvent';
import commonStateStorage from '@lib/commonStateStorage';
import I18n, {i18n} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import lang, {downloadsZh} from '@/lang';
import {
  closeAllCloudDriveWindows,
  getCloudDriveFrameName,
  openCloudDriveWindow
} from '@components/sidebarLeft/tabs/cloudDriveWindow';

function createFakeChildWindow() {
  const doc = document.implementation.createHTMLDocument('child');
  const listeners = new Map<string, Set<EventListener>>();
  const win = {
    document: doc,
    closed: false,
    innerWidth: 1200,
    innerHeight: 820,
    focus: vi.fn(),
    close: vi.fn(() => {
      win.closed = true;
    }),
    addEventListener: vi.fn((type: string, cb: EventListener) => {
      let set = listeners.get(type);
      if(!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: EventListener) => {
      listeners.get(type)?.delete(cb);
    }),
    dispatch: (type: string) => {
      for(const cb of Array.from(listeners.get(type) || [])) {
        cb(new Event(type));
      }
    }
  };
  Object.defineProperty(doc, 'defaultView', {value: win, configurable: true});
  return win as unknown as Window & {
    focus: ReturnType<typeof vi.fn>,
    close: ReturnType<typeof vi.fn>,
    dispatch: (type: string) => void
  };
}

describe('cloudDriveWindow manager', () => {
  const originalOpen = window.open;
  let openSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    openSpy = vi.fn();
    window.open = openSpy as any;
    delete (globalThis as any).desktopCloudDrive;
  });

  afterEach(() => {
    closeAllCloudDriveWindows();
    window.open = originalOpen;
    delete (globalThis as any).desktopCloudDrive;
  });

  test('opens a standalone window, mirrors base/title, renders content, and reuses + focuses on second click', async() => {
    const focusBridge = vi.fn();
    const themeBridge = vi.fn();
    (globalThis as any).desktopCloudDrive = {
      enabled: true,
      titleBarOverlay: true,
      focus: focusBridge,
      setTitleBarTheme: themeBridge
    };
    const child = createFakeChildWindow();
    openSpy.mockReturnValue(child);

    const onDispose = vi.fn();
    const onClick = vi.fn();
    const handle1 = openCloudDriveWindow({
      id: 'guangya',
      title: '光鸭云盘',
      load: async() => () => {
        onCleanup(onDispose);
        return <button type="button" onClick={onClick}>Open</button>;
      }
    });

    expect(handle1).toBeTruthy();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0][0]).toBe('about:blank');
    expect(openSpy.mock.calls[0][1]).toBe(getCloudDriveFrameName('guangya'));
    expect(child.document.head.querySelector('base')?.getAttribute('href')).toBe(document.baseURI);
    expect(child.document.title).toBe('光鸭云盘 — tgwebk');
    expect(child.document.documentElement.getAttribute('data-cloud-drive-titlebar')).toBe('overlay');
    expect(child.document.body.querySelector('[data-cloud-drive-window="guangya"]')).toBeTruthy();
    expect(themeBridge).toHaveBeenCalledWith(getCloudDriveFrameName('guangya'), false);

    document.documentElement.classList.add('night');
    await vi.waitFor(() => expect(themeBridge).toHaveBeenCalledWith(getCloudDriveFrameName('guangya'), true));
    document.documentElement.classList.remove('night');

    await vi.waitFor(() => expect(child.document.querySelector('button')).toBeTruthy());
    child.document.querySelector('button').click();
    expect(onClick).toHaveBeenCalledTimes(1);

    // Clicking again while open focuses existing window without calling window.open again.
    const handle2 = openCloudDriveWindow({
      id: 'guangya',
      title: '光鸭云盘',
      render: () => <div>Should not remount</div>
    });
    expect(handle2).toBe(handle1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(focusBridge).toHaveBeenCalledWith(getCloudDriveFrameName('guangya'));
    expect(child.focus).toHaveBeenCalledTimes(2);

    // Closing the OS window disposes Solid tree and allows opening a new window later.
    child.dispatch('beforeunload');
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(child.close).not.toHaveBeenCalled();

    const child2 = createFakeChildWindow();
    openSpy.mockReturnValue(child2);
    const handle3 = openCloudDriveWindow({
      id: 'guangya',
      title: '光鸭云盘',
      render: () => <div class="fresh" />
    });
    expect(handle3).toBeTruthy();
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(child2.document.querySelector('.fresh')).toBeTruthy();
  });

  test('falls back when window.open is blocked', () => {
    openSpy.mockReturnValue(null);
    const fallback = vi.fn();

    const handle = openCloudDriveWindow({
      id: 'guangya',
      title: '光鸭云盘',
      render: () => <div />,
      fallback
    });

    expect(handle).toBeUndefined();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  test('supports multiple independent cloud drive windows and tracks clicks in each', () => {
    const childA = createFakeChildWindow();
    const childB = createFakeChildWindow();
    openSpy.mockReturnValueOnce(childA).mockReturnValueOnce(childB);

    const clickA = vi.fn();
    const clickB = vi.fn();
    const handleA = openCloudDriveWindow({
      id: 'guangya',
      title: '光鸭云盘',
      render: () => <button type="button" onClick={clickA}>A</button>
    });
    const handleB = openCloudDriveWindow({
      id: 'other',
      title: '其他网盘',
      render: () => <button type="button" onClick={clickB}>B</button>
    });

    expect(handleA).toBeTruthy();
    expect(handleB).toBeTruthy();
    expect(openSpy).toHaveBeenCalledTimes(2);

    const btnB = childB.document.querySelector('button');
    const fakeTrustedClick = {type: 'click', isTrusted: true, target: btnB, detail: 1} as unknown as Event;
    expect(hasMouseMovedSinceDown(fakeTrustedClick)).toBe(true);
    btnB.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
    expect(hasMouseMovedSinceDown(fakeTrustedClick)).toBeFalsy();

    handleA.close();
    expect(childA.close).toHaveBeenCalledTimes(1);
    expect(childB.close).not.toHaveBeenCalled();

    btnB.click();
    expect(clickB).toHaveBeenCalledTimes(1);
  });

  test('syncs language, window title, time format, color-scheme, and animation classes into standalone window', async() => {
    const child = createFakeChildWindow();
    openSpy.mockReturnValue(child);

    let colorSchemeMeta = document.head.querySelector('meta[name="color-scheme"]') as HTMLMetaElement;
    const createdMeta = !colorSchemeMeta;
    if(!colorSchemeMeta) {
      colorSchemeMeta = document.createElement('meta');
      colorSchemeMeta.setAttribute('name', 'color-scheme');
      document.head.append(colorSchemeMeta);
    }
    const prevColorScheme = colorSchemeMeta.getAttribute('content');
    colorSchemeMeta.setAttribute('content', 'light');

    const prevTimeFormat = I18n.getTimeFormat();
    const prevLang = I18n.getLastRequestedLangCode();
    const prevStrings = new Map(I18n.strings);

    const applyPack = async(langCode: string) => {
      const pack = await I18n.loadLocalLangPack(langCode);
      vi.spyOn(commonStateStorage, 'get').mockResolvedValueOnce(pack as any);
      vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
      await I18n.getCacheLangPackAndApply();
    };

    try {
      vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});
      await applyPack('zh-hans');
      I18n.setTimeFormat('h23', true);

      const sampleDate = new Date(2026, 0, 2, 15, 5, 0);
      const dateEl = new I18n.IntlDateElement({date: sampleDate, options: {hour: '2-digit', minute: '2-digit'}}).element;

      openCloudDriveWindow({
        id: 'guangya',
        title: () => I18n.format('Drive.Guangya', true),
        render: () => (
          <div>
            <span class="label">{i18n('Drive.ExportTelegram')}</span>
            <input type="search" placeholder={I18n.formatReactive('Drive.Find')} />
            <span class="reactive-time">{I18n.formatDateTime(sampleDate, {hour: '2-digit', minute: '2-digit'})}</span>
            {dateEl}
          </div>
        )
      });

      expect(child.document.title).toBe(`${downloadsZh['Drive.Guangya']} — tgwebk`);
      expect(child.document.querySelector('.label').textContent).toBe(downloadsZh['Drive.ExportTelegram']);
      expect(child.document.querySelector('input').getAttribute('placeholder')).toBe(downloadsZh['Drive.Find']);
      expect(child.document.head.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light');

      // Switch language while cloud drive window stays open
      await applyPack('en');

      expect(child.document.title).toBe(`${lang['Drive.Guangya']} — tgwebk`);
      expect(child.document.querySelector('.label').textContent).toBe(lang['Drive.ExportTelegram']);
      expect(child.document.querySelector('input').getAttribute('placeholder')).toBe(lang['Drive.Find']);
      expect(child.document.documentElement.lang).toBe('en');

      // Switch time format (24h -> 12h) while window stays open
      const beforeTime = child.document.querySelector('.reactive-time').textContent;
      const beforeDateEl = dateEl.textContent;
      I18n.setTimeFormat('h12', true);
      expect(child.document.querySelector('.reactive-time').textContent).not.toBe(beforeTime);
      expect(dateEl.textContent).not.toBe(beforeDateEl);

      // Mirror color-scheme meta and body animation classes
      colorSchemeMeta.setAttribute('content', 'dark');
      document.body.classList.add('animation-level-0');
      await vi.waitFor(() => {
        expect(child.document.head.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark');
        expect(child.document.body.classList.contains('animation-level-0')).toBe(true);
      });
    } finally {
      vi.restoreAllMocks();
      document.body.classList.remove('animation-level-0');
      if(createdMeta) colorSchemeMeta.remove();
      else if(prevColorScheme === null) colorSchemeMeta.removeAttribute('content');
      else colorSchemeMeta.setAttribute('content', prevColorScheme);
      if(prevTimeFormat) I18n.setTimeFormat(prevTimeFormat, false);
      I18n.strings.clear();
      prevStrings.forEach((v, k) => I18n.strings.set(k, v));
      if(prevLang) document.documentElement.lang = prevLang;
    }
  });
});
