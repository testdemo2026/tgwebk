const TAP_WINDOW = 280;
const HOLD_DELAY = 350;
const MOVE_LIMIT = 14;

export type PlazaGestures = {
  blocked: () => boolean;
  bookmark: (x: number, y: number) => void;
  showSpeed: (rate?: number) => void;
};

// Mouse, pen and touch share one recognizer. Leave the viewer's swipe and
// pinch listeners alone, including when a stationary press becomes a drag.
export default function installPlazaGestures(video: HTMLVideoElement, gestures: PlazaGestures, toggle: () => void) {
  const doc = video.ownerDocument;
  const win = doc.defaultView;
  const controller = new AbortController();
  const options = {signal: controller.signal, capture: true};
  let press: PointerEvent;
  let tap: PointerEvent;
  let tapTimer: number;
  let holdTimer: number;
  let originalRate: number;

  const blocked = () => doc.hidden || gestures.blocked();
  const distance = (a: PointerEvent, b: PointerEvent) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const cancel = () => {
    win.clearTimeout(holdTimer);
    win.clearTimeout(tapTimer);
    press = tap = undefined;
    if(originalRate !== undefined) {
      video.playbackRate = originalRate;
      originalRate = undefined;
      gestures.showSpeed();
    }
  };

  win.addEventListener('pointerdown', (event) => {
    if(press || event.target !== video || !event.isPrimary || event.button !== 0 || blocked()) {
      cancel();
      return;
    }
    win.clearTimeout(tapTimer);
    if(tap && (tap.pointerType !== event.pointerType || distance(tap, event) > 48)) tap = undefined;
    press = event;
    holdTimer = win.setTimeout(() => {
      tap = undefined;
      if(blocked() || video.paused || video.ended || video.seeking) return cancel();
      // A temporary rate belongs to this slide, never to the account's saved settings.
      originalRate = video.playbackRate;
      video.playbackRate = Math.max(2, originalRate);
      gestures.showSpeed(video.playbackRate);
    }, HOLD_DELAY);
  }, options);
  win.addEventListener('pointermove', (event) => {
    if(press && press.pointerId === event.pointerId && distance(press, event) > MOVE_LIMIT) cancel();
  }, options);
  win.addEventListener('pointerup', (event) => {
    if(!press || press.pointerId !== event.pointerId) return;
    if(originalRate !== undefined || distance(press, event) > MOVE_LIMIT || blocked()) return cancel();
    win.clearTimeout(holdTimer);
    press = undefined;
    if(tap) {
      tap = undefined;
      gestures.bookmark(event.clientX, event.clientY);
    } else {
      tap = event;
      tapTimer = win.setTimeout(() => {
        tap = undefined;
        if(!blocked()) toggle();
      }, TAP_WINDOW);
    }
  }, options);
  // Don't let the compatibility click toggle touch controls a second time.
  video.addEventListener('click', (event) => event.stopPropagation(), options);
  video.addEventListener('lostpointercapture', () => {
    // Touch also releases implicit capture after a normal pointerup.
    if(press) cancel();
  }, options);
  win.addEventListener('pointercancel', cancel, options);
  win.addEventListener('keydown', cancel, options);
  win.addEventListener('blur', cancel, {signal: controller.signal});
  doc.addEventListener('visibilitychange', cancel, options);
  for(const type of ['pause', 'ended', 'seeking', 'emptied', 'enterpictureinpicture', 'error']) {
    video.addEventListener(type, cancel, options);
  }
  return {
    holding: () => originalRate !== undefined,
    dispose: () => {
      controller.abort();
      cancel();
    }
  };
}
