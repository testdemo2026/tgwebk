/*
 * Standalone desktop media viewer window manager.
 * When running inside the Electron desktop shell, opens a dedicated BrowserWindow via
 * same-origin `window.open('about:blank', 'tweb-media-viewer')` so videos and photos
 * from both chats and cloud drives play in an independent OS window while sharing the
 * live app realm, media streams, and ServiceWorker cache.
 */
import {delegateEvents} from 'solid-js/web';
import mirrorDocumentStyles from '@helpers/dom/mirrorDocumentStyles';
import {getAppWindow} from '@helpers/appWindow';
import {registerClickWindow} from '@helpers/dom/clickEvent';
import I18n from '@lib/langPack';

export const MEDIA_VIEWER_WINDOW_NAME = 'tweb-media-viewer';
export const MEDIA_VIEWER_DEFAULT_WIDTH = 1120;
export const MEDIA_VIEWER_DEFAULT_HEIGHT = 760;

type DesktopMediaViewerBridge = {
  enabled?: boolean,
  focusMain?: () => Promise<void> | void
};

export type MediaViewerWindowHandle = {
  window: Window,
  document: Document,
  setTitle: (title?: string) => void,
  focus: () => void,
  focusMain: () => void,
  release: (options?: {closeWindow?: boolean}) => void
};

type WindowOwner = {
  handle: MediaViewerWindowHandle,
  onCloseWindow: () => void,
  onReplace: () => void
};

type ActiveWindowState = {
  win: Window,
  doc: Document,
  disposeStyles: () => void,
  disposeI18n: () => void,
  restoreDelegation: () => void,
  disposeClickTracker: () => void,
  onUnload: () => void,
  owner?: WindowOwner
};

let activeState: ActiveWindowState | undefined;

function getBridge(): DesktopMediaViewerBridge | undefined {
  return (globalThis as {desktopMediaViewer?: DesktopMediaViewerBridge}).desktopMediaViewer;
}

export function shouldUseDetachedMediaViewerWindow(): boolean {
  return Boolean(getBridge()?.enabled) && getAppWindow() === window;
}

export function focusMainAppWindow(): void {
  const bridge = getBridge();
  if(bridge?.focusMain) {
    void Promise.resolve(bridge.focusMain()).catch(() => {});
    return;
  }

  try {
    window.focus();
  } catch{}
}

function installDelegation(doc: Document): () => void {
  delegateEvents([], document);
  const delegated = (document as any)['_$DX_DELEGATE'] as Set<string> | undefined;
  if(!delegated) {
    return () => {};
  }

  delegateEvents([...delegated], doc);
  const prevAdd = delegated.add;
  const wrappedAdd = function(this: Set<string>, name: string) {
    const result = prevAdd.call(this, name);
    try {
      if(!doc.defaultView?.closed) {
        delegateEvents([name], doc);
      }
    } catch{}
    return result;
  };
  delegated.add = wrappedAdd;

  return () => {
    if(delegated.add === wrappedAdd) {
      if(prevAdd === Set.prototype.add) {
        delete (delegated as any).add;
      } else {
        delegated.add = prevAdd;
      }
    }
  };
}

function teardownState(state: ActiveWindowState, closeWindow: boolean) {
  if(activeState === state) {
    activeState = undefined;
  }

  try {
    state.win.removeEventListener('pagehide', state.onUnload);
    state.win.removeEventListener('beforeunload', state.onUnload);
  } catch{}

  try {
    state.disposeClickTracker();
  } catch{}

  try {
    state.restoreDelegation();
  } catch{}

  try {
    state.disposeI18n();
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

function createWindowState(): ActiveWindowState | undefined {
  let win: Window | null = null;
  try {
    win = window.open(
      'about:blank',
      MEDIA_VIEWER_WINDOW_NAME,
      `width=${MEDIA_VIEWER_DEFAULT_WIDTH},height=${MEDIA_VIEWER_DEFAULT_HEIGHT}`
    );
  } catch{
    return undefined;
  }

  if(!win) {
    return undefined;
  }

  let doc: Document;
  try {
    doc = win.document;
  } catch{
    return undefined;
  }

  // Ensure relative URLs in mirrored stylesheets (icon fonts, cursors, assets) resolve against the app origin.
  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.append(base);

  const disposeStyles = mirrorDocumentStyles(document, doc, {
    excludeClasses: ['is-mobile', 'has-chat', 'right-column-floats', 'is-left-column-shown', 'is-right-column-shown']
  });

  const reset = doc.createElement('style');
  reset.textContent = [
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000}',
    'html{--vh:1vh!important}'
  ].join('');
  doc.head.append(reset);
  doc.title = 'tgwebk';

  const disposeI18n = I18n.registerDocument(doc);
  const restoreDelegation = installDelegation(doc);
  const disposeClickTracker = registerClickWindow(win);

  const state: ActiveWindowState = {
    win,
    doc,
    disposeStyles,
    disposeI18n,
    restoreDelegation,
    disposeClickTracker,
    onUnload: () => {
      if(activeState !== state) return;
      const owner = state.owner;
      state.owner = undefined;
      teardownState(state, false);
      owner?.onCloseWindow();
    }
  };

  win.addEventListener('pagehide', state.onUnload);
  win.addEventListener('beforeunload', state.onUnload);

  return state;
}

export function acquireMediaViewerWindow(callbacks: {
  onCloseWindow: () => void,
  onReplace: () => void
}): MediaViewerWindowHandle | undefined {
  if(!shouldUseDetachedMediaViewerWindow()) {
    return undefined;
  }

  if(activeState) {
    let closed = false;
    try {
      closed = activeState.win.closed;
    } catch{
      closed = true;
    }

    if(closed) {
      teardownState(activeState, false);
    }
  }

  if(activeState) {
    const prevOwner = activeState.owner;
    activeState.owner = undefined;
    prevOwner?.onReplace();
    try {
      activeState.doc.body.replaceChildren();
    } catch{}
  } else {
    activeState = createWindowState();
    if(!activeState) {
      return undefined;
    }
  }

  const state = activeState;
  const handle: MediaViewerWindowHandle = {
    window: state.win,
    document: state.doc,
    setTitle: (title?: string) => {
      if(activeState !== state || state.owner?.handle !== handle) return;
      try {
        const clean = title?.trim();
        state.doc.title = clean ? `${clean} — tgwebk` : 'tgwebk';
      } catch{}
    },
    focus: () => {
      try {
        if(!state.win.closed) state.win.focus();
      } catch{}
    },
    focusMain: focusMainAppWindow,
    release: (options?: {closeWindow?: boolean}) => {
      if(activeState !== state || state.owner?.handle !== handle) return;
      state.owner = undefined;
      if(options?.closeWindow !== false) {
        teardownState(state, true);
      }
    }
  };

  state.owner = {
    handle,
    onCloseWindow: callbacks.onCloseWindow,
    onReplace: callbacks.onReplace
  };

  handle.focus();
  return handle;
}
