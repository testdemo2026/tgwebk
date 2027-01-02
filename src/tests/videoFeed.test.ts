import '@helpers/peerIdPolyfill';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import pressKey from '@/tests/helpers/pressKey';

let Viewer: typeof import('@components/mediaViewer').default;
let feedModule: typeof import('@components/mediaViewer/videoFeed');
const peerId = 10001 as PeerId;
const context = {peerId, threadId: 9, inputFilter: {_: 'inputMessagesFilterPhotoVideo' as const}};
const message = (mid: number, type = 'video'): any => ({
  _: 'message', peerId, mid, pFlags: {},
  media: {_: 'messageMediaDocument', document: {_: 'document', type, id: String(mid), duration: 23}}
});

beforeAll(async() => {
  stubComponentGlobals();
  ({default: Viewer} = await import('@components/mediaViewer'));
  feedModule = await import('@components/mediaViewer/videoFeed');
}, 120_000);

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

function setup() {
  const viewer = new Viewer().setSearchContext(context) as any;
  const history = vi.fn(async({offsetId, backLimit, needRealOffsetIdOffset}) => {
    if(needRealOffsetIdOffset) return {history: [offsetId], offsetIdOffset: 3, count: 5};
    const ids = [7, 6, 5, 4, 3, 2].filter((mid) => backLimit ? mid >= offsetId : mid < offsetId);
    return {count: 5, history: ids, messages: ids.map((mid) => message(mid, mid === 4 ? 'gif' : 'video'))};
  });
  viewer.managers = viewer.listLoader.managers = {
    appMessagesManager: {
      getHistory: history,
      getMessageByPeer: async(_: PeerId, mid: number) => message(mid),
      reloadMessage: async(_: PeerId, mid: number) => message(mid),
      filterMessagesByInputFilterFromStorage: async(_: string, mids: number[]) => mids.map((mid) => message(mid))
    },
    appMessagesIdsManager: {incrementMessageId: async(mid: number) => mid + 1}
  };
  viewer.target = {peerId, mid: 5, message: message(5)};
  viewer.listLoader.setTargets([], [{peerId, mid: 999}], true);
  const video = document.createElement('video');
  video.loop = true;
  viewer.content.mover.append(video);
  viewer.videoPlayer = {video};
  document.body.append(viewer.wholeDiv);
  viewer.setGlobalListeners();
  const open = vi.spyOn(viewer, 'openMedia').mockImplementation(({message}: any) => {
    viewer.target = {peerId, mid: message.mid, message};
    viewer.videoFeed.show(message.mid);
  });
  const dispose = () => {
    viewer.removeGlobalListeners();
    viewer.listLoader.cleanup();
    viewer.middlewareHelper.destroy();
  };
  return {viewer, history, video, open, dispose};
}

test('only searchable videos in the initiating chat are eligible', () => {
  const {feedVideo} = feedModule;
  expect(feedVideo(message(1), context)).toMatchObject({type: 'video'});
  for(const extra of [{useSearch: false}, {isScheduled: true}, {peerId: 0 as PeerId}, {folderId: 0}]) {
    expect(feedVideo(message(1), {...context, ...extra})).toBeUndefined();
  }
  const expiring = message(2);
  expiring.media.ttl_seconds = 5;
  for(const item of [expiring, message(3, 'round'), message(4, 'gif'), {...message(5), pFlags: {sponsored: true}}]) {
    expect(feedVideo(item, context)).toBeUndefined();
  }
});

test('plaza changes channel for equal message IDs, skipping unavailable videos without searching a chat', async() => {
  const {viewer, history, open, dispose, video} = setup();
  const {PlazaQueue} = await import('@components/videoPlaza/queue');
  const entries = [-11, -12, -13].map((peerId) => {
    const item = {...message(5), peerId};
    item.media.document.id = String(-peerId);
    return item;
  });
  const items = entries.map(feedModule.plazaClip);
  const hidden = {...entries[1], media: {...entries[1].media, pFlags: {spoiler: true}}};
  viewer.managers.appMessagesManager.reloadMessage = async(peerId: PeerId) =>
    peerId === -12 ? hidden : entries.find((item) => item.peerId === peerId);
  open.mockImplementation(({message}: any) => {
    viewer.target = {peerId: message.peerId, mid: message.mid, message};
    viewer.videoFeed.show(message.mid, message.peerId);
  });
  const played = vi.fn();
  const dismissed = new Set<DocId>();
  const update = vi.fn();
  const queue = new PlazaQueue(vi.fn(), vi.fn(), vi.fn(), played, () => 0, undefined, {
    ignored: ({doc}) => dismissed.has(doc.id),
    toggle: ({doc}) => dismissed.has(doc.id) ? dismissed.delete(doc.id) : dismissed.add(doc.id),
    update
  });
  queue.items.push(...items);
  viewer.openVideoPlaza(queue, 0, items[0]);
  const star = viewer.videoFeed.rail.querySelector('.video-feed-star');
  const dislike = viewer.videoFeed.rail.querySelector('.video-feed-dislike');
  const gestures = viewer.videoFeed.gestures(() => false);
  gestures.bookmark(105, 203);
  gestures.bookmark(106, 200);
  expect(star.getAttribute('aria-pressed')).toBe('true');
  expect(viewer.wholeDiv.querySelectorAll('.video-plaza-flash')).toHaveLength(1);
  expect(update).toHaveBeenCalledExactlyOnceWith(items[0], true, undefined);
  star.click();
  expect(star.getAttribute('aria-pressed')).toBe('false');
  expect(viewer.wholeDiv.querySelector('.video-plaza-flash')).toBeNull();
  star.click();
  dislike.click();
  expect(update).toHaveBeenLastCalledWith(items[0], true, undefined);
  expect(dislike.getAttribute('aria-pressed')).toBe('true');
  expect(played).not.toHaveBeenCalled();
  await viewer.stepFeed(1);
  expect(viewer.searchContext).toMatchObject({peerId: -13, useSearch: false});
  expect(star.getAttribute('aria-pressed')).toBe('false');
  expect(dislike.getAttribute('aria-pressed')).toBe('false');
  viewer.onVideoPlaying(video);
  expect(played).toHaveBeenCalledExactlyOnceWith(items[2]);
  await viewer.stepFeed(-1);
  expect(viewer.searchContext.peerId).toBe(-11);
  expect(star.getAttribute('aria-pressed')).toBe('true');
  expect(dislike.getAttribute('aria-pressed')).toBe('true');
  dislike.click();
  expect(dismissed.size).toBe(0);
  expect(star.getAttribute('aria-pressed')).toBe('true');
  expect(history).not.toHaveBeenCalled();
  viewer.videoFeed.destroy();
  dispose();
});

test('existing all-channel selections do not opt into all groups, and group picks persist per account', async() => {
  const {default: PlazaLibrary} = await import('@components/videoPlaza/library');
  const user = 99 as PeerId;
  localStorage.setItem('videoPlaza:99:sources', JSON.stringify({all: true, folders: [], channels: []}));
  const library = new PlazaLibrary(user, vi.fn());
  expect(library.selection).toMatchObject({all: true, allGroups: false, groups: []});
  library.select({...library.selection, groups: [-12 as PeerId]});
  expect(new PlazaLibrary(user, vi.fn()).selection).toEqual(library.selection);
  expect(new PlazaLibrary(88 as PeerId, vi.fn()).selection.groups).toEqual([]);
});

test('plaza recommendations only receive this account’s saved references from selected channels', async() => {
  const {default: PlazaLibrary} = await import('@components/videoPlaza/library');
  const channels = [-11, -12, -13] as PeerId[];
  const user = 99 as PeerId;
  const error = vi.fn();
  const library = new PlazaLibrary(user, error);
  localStorage.setItem(feedModule.bookmarkKey(user, channels[0]), 'invalid');
  localStorage.setItem(feedModule.bookmarkKey(user, channels[1]), '[42]');
  localStorage.setItem(feedModule.bookmarkKey(user, channels[2]), '[43]');
  localStorage.setItem(feedModule.bookmarkKey(88 as PeerId, channels[1]), '[44]');
  expect(library.bookmarks(channels.slice(0, 2))).toEqual([{peerId: channels[1], mid: 42}]);
  expect(error).toHaveBeenCalledOnce();
  library.record(feedModule.plazaClip({...message(3), peerId: channels[1]}));
  const clip = feedModule.plazaClip({...message(3), peerId: channels[1]});
  library.progress(clip, {seconds: 1, completion: .1, skipped: true});
  library.toggle(clip);
  const reopened = new PlazaLibrary(user, error);
  expect(reopened.history[0].watch?.skipped).toBe(true);
  expect(reopened.ignored(clip)).toBe(true);
  expect(new PlazaLibrary(88 as PeerId, error).ignored(clip)).toBe(false);
  expect(new PlazaLibrary(88 as PeerId, error).history).toEqual([]);
  library.clear();
  expect(library.ignored(clip)).toBe(true);
  library.restore();
  expect(new PlazaLibrary(user, error).dismissed).toEqual([]);
  expect(new PlazaLibrary(user, error).history).toEqual([]);
  expect(library.bookmarks([channels[1]])).toEqual([{peerId: channels[1], mid: 42}]);
});

test('entering rebuilds both sides around the same video, leaving restores the original search', async() => {
  const {viewer, history, video, open, dispose} = setup();
  viewer.feedButton.lastElementChild.click();
  expect(video.loop).toBe(false);
  expect(viewer.videoPlayer.videoFeed.host).toBe(viewer.wholeDiv);
  await viewer.stepFeed(1);
  expect(history).toHaveBeenCalledWith(expect.objectContaining({peerId, threadId: 9, inputFilter: {_: 'inputMessagesFilterVideo'}}));
  expect(viewer.target.mid).toBe(3);
  await viewer.stepFeed(-1);
  await viewer.stepFeed(-1);
  expect(viewer.target.mid).toBe(6);
  expect(open).toHaveBeenCalledTimes(3);
  viewer.feedButton.click();
  expect(viewer.searchContext).toEqual(context);
  expect(viewer.listLoader.reverse).toBe(true);
  expect(viewer.wholeDiv.querySelector('.video-feed-rail')).toBeNull();
  expect(video.loop).toBe(true);
  dispose();
});

test('wheel inertia, sliders and zoom never steal another step', () => {
  const {viewer, video, dispose} = setup();
  viewer.feedButton.click();
  const step = vi.spyOn(viewer.videoFeed, 'step').mockImplementation(() => {});
  for(const deltaY of [10, 15, 18, 120, 40, 10]) {
    video.dispatchEvent(new WheelEvent('wheel', {deltaY, bubbles: true, cancelable: true}));
  }
  expect(step).toHaveBeenCalledExactlyOnceWith(1);
  pressKey(video, 'ArrowUp');
  expect(step).toHaveBeenLastCalledWith(-1);
  const range = document.createElement('input');
  range.type = 'range';
  viewer.wholeDiv.append(range);
  pressKey(range, 'ArrowDown');
  viewer.isZooming = true;
  pressKey(video, 'ArrowDown');
  expect(step).toHaveBeenCalledTimes(2);
  dispose();
});

test('bookmarks stay local to their account and topic and re-anchor the search', async() => {
  const {viewer, dispose} = setup();
  viewer.feedButton.click();
  viewer.videoPlayer.videoFeed.bookmark();
  await viewer.stepFeed(1);
  const buttons = viewer.videoFeed.rail.querySelectorAll('button');
  expect(buttons[1].getAttribute('aria-pressed')).toBe('false');
  expect(buttons[2].disabled).toBe(false);
  buttons[2].click();
  await vi.waitFor(() => expect(viewer.target.mid).toBe(5));
  expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
  const other = new feedModule.default(document.body, 99 as PeerId, {...context, threadId: 10}, false, vi.fn());
  other.show(5);
  expect(other.rail.querySelector('.video-feed-star').getAttribute('aria-pressed')).toBe('false');
  other.destroy();
  buttons[1].click();
  expect(localStorage.length).toBe(0);
  dispose();
});
