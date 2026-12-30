import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {hasMouseMovedSinceDown} from '@helpers/dom/clickEvent';
import {
  acquireMediaViewerWindow,
  MEDIA_VIEWER_WINDOW_NAME,
  shouldUseDetachedMediaViewerWindow
} from '@components/mediaViewer/viewerWindow';

function createFakeChildWindow() {
  const doc = document.implementation.createHTMLDocument('child');
  const listeners = new Map<string, Set<EventListener>>();
  const win = {
    document: doc,
    closed: false,
    innerWidth: 1120,
    innerHeight: 760,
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
  return win as unknown as Window & {
    focus: ReturnType<typeof vi.fn>,
    close: ReturnType<typeof vi.fn>,
    dispatch: (type: string) => void
  };
}

describe('mediaViewer detached window manager', () => {
  const originalOpen = window.open;
  let openSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    openSpy = vi.fn();
    window.open = openSpy as any;
    delete (globalThis as any).desktopMediaViewer;
  });

  afterEach(() => {
    window.open = originalOpen;
    delete (globalThis as any).desktopMediaViewer;
  });

  test('stays disabled outside desktop shell', () => {
    expect(shouldUseDetachedMediaViewerWindow()).toBe(false);
    expect(acquireMediaViewerWindow({onCloseWindow: vi.fn(), onReplace: vi.fn()})).toBeUndefined();
    expect(openSpy).not.toHaveBeenCalled();
  });

  test('opens a standalone window, injects base/styles, reuses on replace, and ignores stale release', () => {
    (globalThis as any).desktopMediaViewer = {enabled: true, focusMain: vi.fn()};
    const child = createFakeChildWindow();
    openSpy.mockReturnValue(child);

    const onClose1 = vi.fn();
    const onReplace1 = vi.fn();
    const handle1 = acquireMediaViewerWindow({onCloseWindow: onClose1, onReplace: onReplace1});

    expect(handle1).toBeTruthy();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0][0]).toBe('about:blank');
    expect(openSpy.mock.calls[0][1]).toBe(MEDIA_VIEWER_WINDOW_NAME);
    expect(child.document.head.querySelector('base')?.getAttribute('href')).toBe(document.baseURI);

    handle1.setTitle('demo.mp4');
    expect(child.document.title).toBe('demo.mp4 — tgwebk');

    const onClose2 = vi.fn();
    const onReplace2 = vi.fn();
    const handle2 = acquireMediaViewerWindow({onCloseWindow: onClose2, onReplace: onReplace2});

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(onReplace1).toHaveBeenCalledTimes(1);
    expect(child.close).not.toHaveBeenCalled();

    // Stale handle release must not close the reused window owned by handle2.
    handle1.release({closeWindow: true});
    expect(child.close).not.toHaveBeenCalled();

    handle2.setTitle('photo.jpg');
    expect(child.document.title).toBe('photo.jpg — tgwebk');

    handle2.release({closeWindow: true});
    expect(child.close).toHaveBeenCalledTimes(1);
  });

  test('notifies active owner when OS window closes', () => {
    (globalThis as any).desktopMediaViewer = {enabled: true};
    const child = createFakeChildWindow();
    openSpy.mockReturnValue(child);

    const onClose = vi.fn();
    const handle = acquireMediaViewerWindow({onCloseWindow: onClose, onReplace: vi.fn()});
    expect(handle).toBeTruthy();

    child.dispatch('beforeunload');
    child.dispatch('pagehide');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(child.close).not.toHaveBeenCalled();
  });

  test('tracks mousedown in detached window so trusted clicks are not swallowed', () => {
    (globalThis as any).desktopMediaViewer = {enabled: true};
    const child = createFakeChildWindow();
    openSpy.mockReturnValue(child);

    const handle = acquireMediaViewerWindow({onCloseWindow: vi.fn(), onReplace: vi.fn()});
    expect(handle).toBeTruthy();

    const button = child.document.createElement('button');
    child.document.body.append(button);

    // Before mousedown in child window, a trusted click on button would be treated as moved.
    const fakeTrustedClick = {type: 'click', isTrusted: true, target: button, detail: 1} as unknown as Event;
    expect(hasMouseMovedSinceDown(fakeTrustedClick)).toBe(true);

    button.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
    expect(hasMouseMovedSinceDown(fakeTrustedClick)).toBeFalsy();

    handle.release({closeWindow: true});
  });
});
