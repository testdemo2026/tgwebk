/*
 * Standalone window manager for cloud drives in Cloud Drive Management.
 * Opens each cloud drive in its own same-origin `about:blank` window (a dedicated
 * BrowserWindow inside Electron, or a standalone popup window in desktop browsers)
 * while sharing the live app realm, desktop IPC bridges, and theme stylesheets.
 */
import {JSX} from 'solid-js';
import {delegateEvents, render} from 'solid-js/web';
import mirrorDocumentStyles from '@helpers/dom/mirrorDocumentStyles';
import {registerClickWindow} from '@helpers/dom/clickEvent';
import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';
import SolidJSHotReloadGuardProvider, {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

export const CLOUD_DRIVE_WINDOW_PREFIX = 'tweb-cloud-drive-';
export const CLOUD_DRIVE_DEFAULT_WIDTH = 1200;
export const CLOUD_DRIVE_DEFAULT_HEIGHT = 820;

type DesktopCloudDriveBridge = {
  enabled?: boolean,
  titleBarOverlay?: boolean,
  focus?: (frameName: string) => Promise<boolean> | boolean,
  setTitleBarTheme?: (frameName: string, dark: boolean) => Promise<boolean> | boolean
};

export type OpenCloudDriveWindowOptions = {
  id: string,
  title: string | (() => string),
  width?: number,
  height?: number,
  render?: () => JSX.Element,
  load?: () => Promise<() => JSX.Element>,
  fallback?: () => void
};

export type CloudDriveWindowHandle = {
  window: Window,
  document: Document,
  frameName: string,
  focus: () => void,
  close: () => void
};

type ActiveDriveWindow = {
  id: string,
  frameName: string,
  win: Window,
  doc: Document,
  handle: CloudDriveWindowHandle,
  getTitle: () => string,
  disposeRender?: () => void,
  disposeStyles: () => void,
  disposeThemeSync: () => void,
  disposeI18n: () => void,
  disposeTitleSync: () => void,
  disposeDelegation: () => void,
  disposeClickTracker: () => void,
  onUnload: () => void,
  closed: boolean
};

const activeWindows = new Map<string, ActiveDriveWindow>();
const delegatedDocuments = new Set<Document>();
let prevDelegatedAdd: Set<string>['add'] | undefined;
let wrappedDelegatedAdd: Set<string>['add'] | undefined;
let mainUnloadBound = false;

function getDesktopBridge(): DesktopCloudDriveBridge | undefined {
  return (globalThis as {desktopCloudDrive?: DesktopCloudDriveBridge}).desktopCloudDrive;
}

export function getCloudDriveFrameName(id: string): string {
  const safeId = id.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'drive';
  return `${CLOUD_DRIVE_WINDOW_PREFIX}${safeId}`;
}

function installDelegation(doc: Document): () => void {
  delegateEvents([], document);
  const delegated = (document as any)['_$DX_DELEGATE'] as Set<string> | undefined;
  if(!delegated) {
    return () => {};
  }

  delegatedDocuments.add(doc);
  delegateEvents([...delegated], doc);

  if(!wrappedDelegatedAdd) {
    prevDelegatedAdd = delegated.add;
    wrappedDelegatedAdd = function(this: Set<string>, name: string) {
      const result = prevDelegatedAdd.call(this, name);
      for(const childDoc of Array.from(delegatedDocuments)) {
        try {
          if(childDoc.defaultView?.closed) {
            delegatedDocuments.delete(childDoc);
          } else {
            delegateEvents([name], childDoc);
          }
        } catch{
          delegatedDocuments.delete(childDoc);
        }
      }
      return result;
    };
    delegated.add = wrappedDelegatedAdd;
  }

  return () => {
    delegatedDocuments.delete(doc);
    if(!delegatedDocuments.size && wrappedDelegatedAdd && delegated.add === wrappedDelegatedAdd) {
      if(prevDelegatedAdd === Set.prototype.add) {
        delete (delegated as any).add;
      } else if(prevDelegatedAdd) {
        delegated.add = prevDelegatedAdd;
      }
      prevDelegatedAdd = undefined;
      wrappedDelegatedAdd = undefined;
    }
  };
}

function ensureMainUnloadHandler() {
  if(mainUnloadBound) return;
  mainUnloadBound = true;
  const closeAll = () => {
    for(const state of Array.from(activeWindows.values())) {
      teardownWindow(state, true);
    }
  };
  window.addEventListener('pagehide', closeAll);
  window.addEventListener('unload', closeAll);
}

function teardownWindow(state: ActiveDriveWindow, closeWindow: boolean) {
  if(state.closed) return;
  state.closed = true;

  if(activeWindows.get(state.id) === state) {
    activeWindows.delete(state.id);
  }

  try {
    state.win.removeEventListener('pagehide', state.onUnload);
    state.win.removeEventListener('beforeunload', state.onUnload);
  } catch{}

  try {
    state.disposeRender?.();
  } catch{}
  state.disposeRender = undefined;

  try {
    state.disposeClickTracker();
  } catch{}

  try {
    state.disposeDelegation();
  } catch{}

  try {
    state.disposeTitleSync();
  } catch{}

  try {
    state.disposeI18n();
  } catch{}

  try {
    state.disposeThemeSync();
  } catch{}

  try {
    state.disposeStyles();
  } catch{}

  if(closeWindow) {
    try {
      if(!state.win.closed) {
        state.win.close();
      }
    } catch{}
  }
}

function focusWindow(state: ActiveDriveWindow) {
  const bridge = getDesktopBridge();
  if(bridge?.focus) {
    void Promise.resolve(bridge.focus(state.frameName)).catch(() => {});
  }
  try {
    if(!state.win.closed) {
      state.win.focus();
    }
  } catch{}
}

function formatWindowTitle(title: string) {
  const clean = title?.trim();
  return clean ? `${clean} — tgwebk` : 'tgwebk';
}

function toTitleGetter(title: string | (() => string)): () => string {
  return typeof(title) === 'function' ? title : () => title;
}

function mountIntoContainer(container: HTMLElement, renderContent: () => JSX.Element) {
  if(hotReloadGuard.HotReloadGuard) {
    return render(() => (
      <SolidJSHotReloadGuardProvider>
        {renderContent()}
      </SolidJSHotReloadGuardProvider>
    ), container);
  }

  return render(renderContent, container);
}

export function openCloudDriveWindow(options: OpenCloudDriveWindowOptions): CloudDriveWindowHandle | undefined {
  const existing = activeWindows.get(options.id);
  if(existing) {
    let closed = false;
    try {
      closed = existing.win.closed;
    } catch{
      closed = true;
    }

    if(closed) {
      teardownWindow(existing, false);
    } else {
      existing.getTitle = toTitleGetter(options.title);
      try {
        existing.doc.title = formatWindowTitle(existing.getTitle());
      } catch{}
      focusWindow(existing);
      return existing.handle;
    }
  }

  const frameName = getCloudDriveFrameName(options.id);
  const width = options.width ?? CLOUD_DRIVE_DEFAULT_WIDTH;
  const height = options.height ?? CLOUD_DRIVE_DEFAULT_HEIGHT;

  let win: Window | null = null;
  try {
    win = window.open(
      'about:blank',
      frameName,
      `popup=yes,width=${width},height=${height},resizable=yes`
    );
  } catch{
    win = null;
  }

  if(!win || win === window) {
    options.fallback?.();
    return undefined;
  }

  let doc: Document;
  try {
    doc = win.document;
  } catch{
    options.fallback?.();
    return undefined;
  }
  if(doc === document) {
    options.fallback?.();
    return undefined;
  }

  ensureMainUnloadHandler();

  // `window.open('about:blank')` starts in Quirks Mode (`BackCompat`), where UA styles add
  // legacy margins (e.g. `form { margin-bottom: 1em }`). Write an HTML5 doctype so CSS matches the main app.
  try {
    if(doc.compatMode !== 'CSS1Compat' && typeof doc.open === 'function') {
      doc.open();
      doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>');
      doc.close();
    } else {
      doc.head.replaceChildren();
      doc.body.replaceChildren();
    }
  } catch{}

  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.append(base);

  const disposeStyles = mirrorDocumentStyles(document, doc);

  const bridge = getDesktopBridge();
  if(bridge?.titleBarOverlay) {
    doc.documentElement.setAttribute('data-cloud-drive-titlebar', 'overlay');
  }

  let disposeThemeSync = () => {};
  if(bridge?.setTitleBarTheme) {
    const syncTitleBarTheme = () => {
      const dark = document.documentElement.classList.contains('night');
      void Promise.resolve(bridge.setTitleBarTheme(frameName, dark)).catch(() => {});
    };
    syncTitleBarTheme();
    const themeObserver = new MutationObserver(syncTitleBarTheme);
    themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['class']});
    disposeThemeSync = () => themeObserver.disconnect();
  }

  const reset = doc.createElement('style');
  reset.textContent = [
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:var(--surface-color)}',
    'html{--vh:1vh!important}',
    '[data-cloud-drive-window]{width:100%;height:100%;overflow:hidden}'
  ].join('');
  doc.head.append(reset);
  const getTitle = toTitleGetter(options.title);
  doc.title = formatWindowTitle(getTitle());

  const disposeI18n = I18n.registerDocument(doc);
  const disposeDelegation = installDelegation(doc);
  const disposeClickTracker = registerClickWindow(win);

  const container = doc.createElement('div');
  container.setAttribute('data-cloud-drive-window', options.id);
  doc.body.append(container);

  const state: ActiveDriveWindow = {
    id: options.id,
    frameName,
    win,
    doc,
    handle: undefined as unknown as CloudDriveWindowHandle,
    getTitle,
    disposeStyles,
    disposeThemeSync,
    disposeI18n,
    disposeTitleSync: () => {},
    disposeDelegation,
    disposeClickTracker,
    onUnload: () => teardownWindow(state, false),
    closed: false
  };

  const syncTitle = () => {
    if(state.closed || state.win.closed) return;
    try {
      state.doc.title = formatWindowTitle(state.getTitle());
    } catch{}
  };
  rootScope.addEventListener('language_apply', syncTitle);
  state.disposeTitleSync = () => rootScope.removeEventListener('language_apply', syncTitle);

  state.handle = {
    window: win,
    document: doc,
    frameName,
    focus: () => focusWindow(state),
    close: () => teardownWindow(state, true)
  };

  activeWindows.set(options.id, state);
  win.addEventListener('pagehide', state.onUnload);
  win.addEventListener('beforeunload', state.onUnload);

  if(options.render) {
    state.disposeRender = mountIntoContainer(container, options.render);
  } else if(options.load) {
    void options.load().then((renderContent) => {
      if(state.closed || state.win.closed) return;
      state.disposeRender = mountIntoContainer(container, renderContent);
    }).catch((error) => {
      console.error('Failed to load cloud drive window', error);
      teardownWindow(state, true);
    });
  }

  focusWindow(state);
  return state.handle;
}

export function closeAllCloudDriveWindows() {
  for(const state of Array.from(activeWindows.values())) {
    teardownWindow(state, true);
  }
}
