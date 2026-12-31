import {trackWatch, type WatchStats} from '@components/videoPlaza/watch';

afterEach(() => vi.restoreAllMocks());

function playback(duration = 20) {
  const video = document.createElement('video');
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  for(const [key, value] of Object.entries({duration, paused: false, ended: false, seeking: false})) {
    Object.defineProperty(video, key, {value, writable: true});
  }
  const reports: WatchStats[] = [];
  const tracker = trackWatch(video, (stats) => reports.push(stats));
  function event(name: string, changes = {}) {
    Object.assign(video, changes);
    video.dispatchEvent(new Event(name));
  }
  function advance(seconds: number, media = seconds) {
    clock += seconds * 1000;
    video.currentTime += media;
    event('timeupdate');
  }
  function visibility(value: boolean) {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
  }
  return {video, tracker, reports, advance, event, visibility};
}

test('pauses, stalls and hidden playback add neither watch time nor completion', () => {
  const {tracker, reports, advance, event, visibility} = playback();
  advance(2);
  event('pause', {paused: true});
  advance(30, 0);
  event('playing', {paused: false});
  event('waiting');
  advance(20, 0);
  event('playing');
  visibility(true);
  advance(10);
  visibility(false);
  advance(3);
  tracker.flush();
  expect(reports[reports.length - 1]).toEqual({seconds: 5, completion: .25, skipped: false});
  tracker.dispose();
});

test('speed and replay affect time separately from distinct video coverage', () => {
  const {tracker, reports, advance, event} = playback();
  event('ratechange', {playbackRate: 2});
  advance(5, 10);
  expect(reports[reports.length - 1]).toEqual({seconds: 5, completion: .5, skipped: false});
  event('seeking', {seeking: true, currentTime: 5});
  event('seeked', {seeking: false});
  advance(5, 10);
  tracker.flush();
  expect(reports[reports.length - 1]).toEqual({seconds: 10, completion: .75, skipped: false});
  tracker.dispose();
});

test('scrubbing to the end is not a completion or a quick skip', () => {
  const {tracker, reports, advance, event} = playback();
  advance(.5);
  event('seeking', {seeking: true, currentTime: 19.5});
  event('seeked', {seeking: false});
  advance(.5);
  event('ended', {ended: true});
  tracker.flush(true);
  expect(reports[reports.length - 1]).toEqual({seconds: 1, completion: .05, skipped: false});
  tracker.dispose();
});

test('a stalled forward step is not a skip and teardown keeps the last valid duration', () => {
  const {tracker, reports, advance, event} = playback();
  advance(1);
  event('waiting');
  advance(5, 0);
  tracker.flush(true);
  expect(reports[0]).toEqual({seconds: 1, completion: .05, skipped: false});
  event('emptied', {duration: NaN, currentTime: 0});
  tracker.flush();
  expect(reports[1]).toEqual(reports[0]);
  tracker.dispose();
});

test('only a short forward skip is negative, never closing, a completed short or a disposed player', () => {
  const {tracker, reports, advance} = playback();
  advance(1);
  expect(reports).toHaveLength(0);
  tracker.flush();
  expect(reports[0].skipped).toBe(false);
  tracker.flush(true);
  expect(reports[1].skipped).toBe(true);
  tracker.dispose();
  advance(12);
  expect(reports).toHaveLength(2);
  const short = playback(1);
  short.advance(1);
  short.event('ended', {ended: true});
  short.tracker.flush(true);
  expect(short.reports[short.reports.length - 1]).toEqual({seconds: 1, completion: 1, skipped: false});
  short.tracker.dispose();
});
