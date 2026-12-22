import withTimeout from '@helpers/schedulers/withTimeout';

// A file of a video type may hold no picture at all (sound alone in an .mp4 or a .webm): its first frame cannot be
// drawn. The poster of such a "video" fails, and says so, rather than never answering - the poll's media slot waits
// for it and has its own way out of a failure.

vi.mock('@helpers/canvas/scaleMediaElement', () => ({
  // * what drawing a video with no frames comes to: createImageBitmap throws
  default: vi.fn(() => Promise.reject(new DOMException('The source has no frames', 'InvalidStateError')))
}));

import scaleMediaElement from '@helpers/canvas/scaleMediaElement';
import {createPosterFromVideo} from '@helpers/createPoster';

// * a video element that seeks at once: what the poster asks of it, and nothing more
function makeSeekingVideo() {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', {value: 3});
  Object.defineProperty(video, 'currentTime', {
    set: () => queueMicrotask(() => video.onseeked?.(new Event('seeked'))),
    get: () => 0
  });
  return video;
}

test('the poster of a video with no frames fails instead of never answering', async() => {
  const poster = createPosterFromVideo(makeSeekingVideo());
  const outcome = await withTimeout(poster.then(() => 'drawn', () => 'failed'), 100, 'still waiting');

  expect(outcome).toBe('failed');
});

test('retries a seek when Chromium reports the frame before it is drawable', async() => {
  const video = makeSeekingVideo();
  Object.defineProperties(video, {videoWidth: {value: 320}, videoHeight: {value: 180}});
  const blob = new Blob(['frame']);
  vi.mocked(scaleMediaElement).mockRejectedValueOnce(new DOMException('Not yet', 'InvalidStateError'))
  .mockResolvedValueOnce({blob, size: undefined});
  expect((await createPosterFromVideo(video)).blob).toBe(blob);
});
