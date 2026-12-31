export type WatchStats = {
  seconds: number;
  completion: number;
  skipped: boolean;
};

// Start on the first playing event. Measure elapsed time separately from the
// union of played media intervals: replays count as time, but not extra coverage.
export function trackWatch(video: HTMLVideoElement, report: (stats: WatchStats) => void) {
  const controller = new AbortController();
  const options = {signal: controller.signal};
  const doc = video.ownerDocument;
  const ranges: [number, number][] = [];
  let seconds = 0, covered = 0, milestone = 0;
  let position = video.currentTime, clock = performance.now(), rate = video.playbackRate;
  let duration = video.duration;
  let running = !doc.hidden;
  let sought = false;

  function baseline() {
    position = video.currentTime;
    clock = performance.now();
    rate = video.playbackRate;
    running = !doc.hidden && !video.paused && !video.seeking && !video.ended;
  }

  function sample() {
    if(!running || video.seeking) return;
    const end = video.currentTime;
    const delta = end - position;
    const elapsed = (performance.now() - clock) / 1000;
    if(delta > 0 && rate > 0 && delta <= elapsed * rate + .25) {
      seconds += Math.min(elapsed, delta / rate);
      let left = position, right = end;
      // Usually a single, contiguous interval. A seek can revisit an old one.
      for(let i = ranges.length - 1; i >= 0; i--) {
        const [a, b] = ranges[i];
        if(a > right || b < left) continue;
        left = Math.min(left, a);
        right = Math.max(right, b);
        covered -= b - a;
        ranges.splice(i, 1);
      }
      ranges.push([left, right]);
      covered += right - left;
    }
    baseline();
  }

  function publish(final: boolean, forward = false) {
    sample();
    // Closing a viewer can clear the media source before the final flush.
    if(Number.isFinite(video.duration) && video.duration > 0) duration = video.duration;
    const completion = duration > 0 ? Math.min(1, covered / duration) : 0;
    const level = Math.min(6, Math.floor(seconds / 5)) + Math.floor(completion * 4) + Number(completion >= .9);
    if(!final && level <= milestone) return;
    milestone = level;
    const skipped = forward && running && !video.error && !sought && seconds > 0 && seconds < 2 && completion < .25;
    report({seconds: Math.round(seconds * 10) / 10, completion: Math.round(completion * 100) / 100, skipped});
  }

  function suspend() {
    sample();
    running = false;
  }

  video.addEventListener('timeupdate', () => publish(false), options);
  video.addEventListener('playing', baseline, options);
  video.addEventListener('waiting', suspend, options);
  video.addEventListener('pause', suspend, options);
  video.addEventListener('ratechange', sample, options);
  video.addEventListener('seeking', () => {
    sought = true;
    running = false;
  }, options);
  video.addEventListener('seeked', baseline, options);
  video.addEventListener('ended', () => publish(true), options);
  doc.addEventListener('visibilitychange', () => {
    if(doc.hidden) {
      publish(true);
      running = false;
    } else baseline();
  }, options);

  return {
    flush: (forward = false) => publish(true, forward),
    dispose: () => controller.abort()
  };
}
