import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  vi.stubGlobal('IntersectionObserver', class IntersectionObserver {
    public observe() {}
    public unobserve() {}
    public disconnect() {}
  });
});

vi.mock('@environment/touchSupport', () => ({default: true}));
vi.mock('@environment/userAgent', () => ({
  USER_AGENT: 'Mozilla/5.0 (Linux; Android 12; MuMu) AppleWebKit/537.36 Chrome/101.0.4951.61 Mobile Safari/537.36 tgwebk-android/0.2.25',
  IS_APPLE: false,
  IS_ANDROID: true,
  IS_ANDROID_WEBVIEW: true,
  IS_CHROMIUM: true,
  CHROMIUM_VERSION: 101,
  IS_APPLE_MOBILE: false,
  IS_SAFARI: false,
  IS_FIREFOX: false,
  IS_MOBILE_SAFARI: false,
  IS_MOBILE: true
}));

import ListenerSetter from '@helpers/listenerSetter';
import {TOUCH_HOLD_DURATION, TOUCH_MOVE_SLOP} from '@helpers/dom/touchHold';
import {attachContextMenuListener, cancelContextMenuOpening} from '@helpers/dom/attachContextMenuListener';
import OverlayClickHandler from '@helpers/overlayClickHandler';
import swallowNextClick from '@helpers/dom/swallowNextClick';
import handleHorizontalSwipe from '@helpers/dom/handleHorizontalSwipe';
import handleScrollSideEvent from '@helpers/dom/handleScrollSideEvent';
import attachMessageTap from '@components/chat/messageTap';

function makeTouchEvent(type: string, clientX: number, clientY: number, touchesCount = 1) {
  const ev = new Event(type, {bubbles: true, cancelable: true});
  const touch = {clientX, clientY, pageX: clientX, pageY: clientY};
  const touches = touchesCount > 0 ? Array.from({length: touchesCount}, () => touch) : [];
  Object.defineProperty(ev, 'touches', {value: touches});
  Object.defineProperty(ev, 'changedTouches', {value: [touch]});
  return ev as unknown as TouchEvent;
}

describe('Android touch interaction primitives', () => {
  let root: HTMLElement;
  let listeners: ListenerSetter;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement('div');
    document.body.append(root);
    listeners = new ListenerSetter();
  });

  afterEach(() => {
    listeners.removeAll();
    root.remove();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it('tolerates sub-slop touch jitter during long-press and cancels beyond slop', () => {
    const target = document.createElement('div');
    root.append(target);
    const onMenu = vi.fn((e: Event) => e.preventDefault());

    attachContextMenuListener({
      element: target,
      callback: onMenu,
      listenerSetter: listeners,
      listenerOptions: {capture: true}
    });

    // Sub-slop 4px jitter must NOT cancel hold
    target.dispatchEvent(makeTouchEvent('touchstart', 50, 50));
    target.dispatchEvent(makeTouchEvent('touchmove', 53, 52));
    vi.advanceTimersByTime(TOUCH_HOLD_DURATION);
    expect(onMenu).toHaveBeenCalledTimes(1);

    // Trailing native contextmenu at ~500ms must be suppressed while finger is still down
    const nativeCtx = new MouseEvent('contextmenu', {bubbles: true, cancelable: true});
    target.dispatchEvent(nativeCtx);
    expect(nativeCtx.defaultPrevented).toBe(true);

    // Lifting finger after async menu (defaultPrevented) must cancel touchend + trailing click
    const touchEnd = makeTouchEvent('touchend', 53, 52, 0);
    target.dispatchEvent(touchEnd);
    expect(touchEnd.defaultPrevented).toBe(true);

    // Beyond-slop drag (> TOUCH_MOVE_SLOP) MUST cancel hold
    target.dispatchEvent(makeTouchEvent('touchstart', 50, 50));
    target.dispatchEvent(makeTouchEvent('touchmove', 50 + TOUCH_MOVE_SLOP + 5, 50));
    vi.advanceTimersByTime(TOUCH_HOLD_DURATION + 50);
    expect(onMenu).toHaveBeenCalledTimes(1);
  });

  it('fires 400ms touchstart long-press on Android WebView even without listenerOptions and honors cancelContextMenuOpening', () => {
    const target = document.createElement('div');
    root.append(target);
    const onMenu = vi.fn(() => true);

    attachContextMenuListener({
      element: target,
      callback: onMenu,
      listenerSetter: listeners
    });

    // Swipe calls cancelContextMenuOpening() mid-touch (after touchstart) -> suppresses 400ms hold
    target.dispatchEvent(makeTouchEvent('touchstart', 50, 50));
    vi.advanceTimersByTime(50);
    cancelContextMenuOpening();
    vi.advanceTimersByTime(TOUCH_HOLD_DURATION);
    expect(onMenu).not.toHaveBeenCalled();

    // After cancel window expires, a fresh 400ms hold fires cleanly and cancels release touchend
    vi.advanceTimersByTime(TOUCH_HOLD_DURATION + 10);
    target.dispatchEvent(makeTouchEvent('touchstart', 50, 50));
    vi.advanceTimersByTime(TOUCH_HOLD_DURATION);
    expect(onMenu).toHaveBeenCalledTimes(1);

    const touchEnd = makeTouchEvent('touchend', 50, 50, 0);
    target.dispatchEvent(touchEnd);
    expect(touchEnd.defaultPrevented).toBe(true);
  });

  it('prevents click-through when dismissing OverlayClickHandler on touch mousedown', () => {
    const underlying = document.createElement('button');
    const underlyingClick = vi.fn();
    underlying.addEventListener('click', underlyingClick);
    root.append(underlying);

    const menu = document.createElement('div');
    root.append(menu);

    const handler = new OverlayClickHandler(undefined, true);
    handler.open(menu);

    const overlay = root.querySelector('.btn-menu-overlay') as HTMLElement;
    expect(overlay).toBeTruthy();

    // Tap on overlay: browser sends mousedown (closes overlay), then synthetic click on underlying element
    overlay.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true, button: 0}));
    expect(root.querySelector('.btn-menu-overlay')).toBeNull();

    const trailingClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    underlying.dispatchEvent(trailingClick);
    expect(trailingClick.defaultPrevented).toBe(true);
    expect(underlyingClick).not.toHaveBeenCalled();

    // Subsequent deliberate tap works normally
    document.dispatchEvent(new Event('pointerdown', {bubbles: true}));
    underlying.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
    expect(underlyingClick).toHaveBeenCalledTimes(1);
  });

  it('swallows both touch mousedown and click in swallowNextClick and disarms on next pointerdown', () => {
    const btn = document.createElement('button');
    const onDown = vi.fn();
    const onClick = vi.fn();
    btn.addEventListener('mousedown', onDown);
    btn.addEventListener('click', onClick);
    root.append(btn);

    swallowNextClick(document.body);
    btn.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true, button: 0}));
    btn.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
    expect(onDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();

    // Next press disarms cleanly
    document.dispatchEvent(new Event('pointerdown', {bubbles: true}));
    btn.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('does not kill double-tap on Android micro-jitter touchmove (< TOUCH_MOVE_SLOP)', () => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    root.append(bubble);

    const onTap = vi.fn();
    const onDoubleTap = vi.fn();
    attachMessageTap({
      element: root,
      listenerSetter: listeners,
      getBubble: (e) => (e.target as HTMLElement).closest('.bubble'),
      canDoubleTap: () => true,
      onTap,
      onDoubleTap
    });

    // First tap
    bubble.dispatchEvent(makeTouchEvent('touchstart', 40, 40));
    bubble.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true, button: 0}));
    bubble.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 1, clientX: 40, clientY: 40}));

    // Second tap with realistic 3px Android thumb jitter before click
    vi.advanceTimersByTime(100);
    bubble.dispatchEvent(makeTouchEvent('touchstart', 41, 41));
    bubble.dispatchEvent(makeTouchEvent('touchmove', 44, 42));
    bubble.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true, button: 0}));
    bubble.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 1, clientX: 44, clientY: 42}));

    vi.runAllTimers();
    expect(onDoubleTap).toHaveBeenCalledExactlyOnceWith(bubble);
    expect(onTap).not.toHaveBeenCalled();
  });

  it('enforces axisThreshold, direction lock, and touchcancel cleanup in handleHorizontalSwipe', () => {
    const onSwipe = vi.fn();
    const onReset = vi.fn();
    const handler = handleHorizontalSwipe({
      element: root,
      direction: 'left',
      onSwipe,
      onReset
    });

    // Small 3px diagonal movement (< TOUCH_MOVE_SLOP) must NOT lock horizontal swipe
    root.dispatchEvent(makeTouchEvent('touchstart', 100, 100));
    const tinyMove = makeTouchEvent('touchmove', 97, 99);
    document.dispatchEvent(tinyMove);
    expect(tinyMove.defaultPrevented).toBe(false);
    expect(onSwipe).not.toHaveBeenCalled();

    // Rightward swipe when direction='left' must abort without preventing default
    const wrongDir = makeTouchEvent('touchmove', 130, 102);
    document.dispatchEvent(wrongDir);
    expect(wrongDir.defaultPrevented).toBe(false);
    expect(onSwipe).not.toHaveBeenCalled();

    // Valid leftward swipe (> TOUCH_MOVE_SLOP) locks and fires onSwipe; touchcancel resets cleanly
    root.dispatchEvent(makeTouchEvent('touchstart', 100, 100));
    const leftMove = makeTouchEvent('touchmove', 70, 102);
    document.dispatchEvent(leftMove);
    expect(leftMove.defaultPrevented).toBe(true);
    expect(onSwipe).toHaveBeenCalled();

    document.dispatchEvent(makeTouchEvent('touchcancel', 70, 102, 0));
    expect(onReset).toHaveBeenCalledTimes(1);

    handler.removeListeners();
  });

  it('ignores sub-slop vertical jitter and cleans up on touchcancel in handleScrollSideEvent', () => {
    const cb = vi.fn();
    handleScrollSideEvent(root, 'bottom', cb, listeners);

    root.dispatchEvent(makeTouchEvent('touchstart', 50, 100));
    // 3px jitter must not trigger
    root.dispatchEvent(makeTouchEvent('touchmove', 50, 97));
    expect(cb).not.toHaveBeenCalled();

    // Cancel cleans up listeners so further moves don't trigger
    root.dispatchEvent(makeTouchEvent('touchcancel', 50, 97, 0));
    root.dispatchEvent(makeTouchEvent('touchmove', 50, 50));
    expect(cb).not.toHaveBeenCalled();

    // Real downward scroll (>= TOUCH_MOVE_SLOP) triggers
    root.dispatchEvent(makeTouchEvent('touchstart', 50, 100));
    root.dispatchEvent(makeTouchEvent('touchmove', 50, 100 - TOUCH_MOVE_SLOP - 5));
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
