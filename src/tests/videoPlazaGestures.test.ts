import installPlazaGestures from '@lib/mediaPlayer/plazaGestures';

const toggle = vi.fn();
const bookmark = vi.fn();
const showSpeed = vi.fn();
let video: HTMLVideoElement;
let gestures: ReturnType<typeof installPlazaGestures>;
let blocked: boolean;
let paused: boolean;

function pointer(type: string, init: PointerEventInit = {}, target: EventTarget = video) {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 1, isPrimary: true, pointerType: 'touch', clientX: 100, clientY: 110, ...init
  }));
}

function tap(init?: PointerEventInit) {
  pointer('pointerdown', init);
  pointer('pointerup', init);
  video.click();
}

beforeEach(() => {
  vi.useFakeTimers();
  blocked = paused = false;
  video = document.createElement('video');
  document.body.append(video);
  video.playbackRate = 1.25;
  Object.defineProperty(video, 'paused', {get: () => paused});
  gestures = installPlazaGestures(video, {blocked: () => blocked, bookmark, showSpeed}, toggle);
});

afterEach(() => {
  gestures.dispose();
  video.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

test.each(['touch', 'mouse', 'pen'])('%s taps distinguish pause from a nearby double-tap without a click replay', (pointerType) => {
  tap({pointerType});
  vi.advanceTimersByTime(170);
  tap({pointerType, clientX: 112});
  vi.advanceTimersByTime(500);
  expect(bookmark).toHaveBeenCalledExactlyOnceWith(112, 110);
  expect(toggle).not.toHaveBeenCalled();
  tap({pointerType});
  vi.advanceTimersByTime(500);
  expect(toggle).toHaveBeenCalledOnce();
});

test('a hold supersedes a pending tap and restores the selected speed even on release outside the video', () => {
  tap();
  pointer('pointerdown');
  vi.advanceTimersByTime(250);
  expect(video.playbackRate).toBe(1.25);
  vi.advanceTimersByTime(150);
  expect(video.playbackRate).toBe(2);
  expect(showSpeed).toHaveBeenCalledWith(2);
  pointer('pointerup', {}, document.body);
  vi.advanceTimersByTime(400);
  expect(video.playbackRate).toBe(1.25);
  expect(showSpeed).toHaveBeenLastCalledWith();
  expect(bookmark).not.toHaveBeenCalled();
  expect(toggle).not.toHaveBeenCalled();
});

test.each(['pointercancel', 'lostpointercapture', 'keydown', 'pause', 'seeking', 'ended', 'enterpictureinpicture', 'visibilitychange', 'blur', 'dispose'])(
  '%s cancels a held rate without firing a tap',
  (type) => {
    pointer('pointerdown');
    vi.advanceTimersByTime(400);
    expect(gestures.holding()).toBe(true);
    if(type === 'dispose') gestures.dispose();
    else (type === 'blur' ? window : type === 'visibilitychange' ? document : video).dispatchEvent(new Event(type));
    pointer('pointerup');
    vi.advanceTimersByTime(500);
    expect(video.playbackRate).toBe(1.25);
    expect(toggle).not.toHaveBeenCalled();
  }
);

test('swipes, pinches, unrelated controls and blocked taps never start a hold or a bookmark', () => {
  for(const interrupt of [
    () => pointer('pointermove', {clientY: 70}),
    () => pointer('pointerdown', {pointerId: 2, isPrimary: false}),
    () => pointer('pointerdown', {}, document.body),
    () => blocked = true
  ]) {
    tap();
    pointer('pointerdown');
    interrupt();
    vi.advanceTimersByTime(500);
    pointer('pointerup');
  }
  blocked = false;
  paused = true;
  pointer('pointerdown');
  vi.advanceTimersByTime(500);
  pointer('pointerup');
  vi.advanceTimersByTime(500);
  expect(showSpeed).not.toHaveBeenCalled();
  expect(bookmark).not.toHaveBeenCalled();
  expect(toggle).not.toHaveBeenCalled();
});

test('a new overlay or a disposed slide prevents late taps', () => {
  tap();
  blocked = true;
  vi.advanceTimersByTime(500);
  blocked = false;
  tap();
  gestures.dispose();
  vi.advanceTimersByTime(500);
  tap();
  vi.advanceTimersByTime(500);
  expect(toggle).not.toHaveBeenCalled();
  expect(bookmark).not.toHaveBeenCalled();
});
