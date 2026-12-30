import '@helpers/peerIdPolyfill';
import {makeMediaSize} from '@helpers/mediaSize';
import noop from '@helpers/noop';
import {makeFileSendingManager, makeUpdates, peerId} from '@/tests/helpers/messageSending';
import makePhoto from '@/tests/mocks/photo';
import type {InputFile, InputMedia, Photo} from '@layer';

// A video sent for Stars goes as paid media: inputMediaPaidMedia around the uploaded document. The thumbnail and the
// cover chosen for it belong to that document, as they do in a paid album - the paid media around it has no such
// fields, and what is put there never reaches the server.

const COVER = makePhoto(9);

function setup() {
  // * every upload, the video's and its thumbnail's, is done at once
  const uploaded: InputFile.inputFile[] = [];
  const upload = vi.fn(({file}: {file: Blob}) => {
    const inputFile: InputFile.inputFile = {_: 'inputFile', id: uploaded.length, parts: 1, name: file.type, md5_checksum: ''};
    uploaded.push(inputFile);
    return Object.assign(Promise.resolve(inputFile), {addNotifyListener: vi.fn()});
  });

  const pending: Record<string, unknown> = {};
  const {manager, invokeApi} = makeFileSendingManager(upload, pending);
  invokeApi.mockImplementation(async(method: string) => {
    return method === 'messages.uploadMedia' ? {_: 'messageMediaPhoto', pFlags: {}, photo: COVER} : makeUpdates();
  });

  Object.assign(manager as any, {appPhotosManager: {savePhoto: (photo: Photo.photo) => photo}});
  vi.spyOn(manager as any, 'generateOutgoingPaidMedia').mockReturnValue({_: 'messageMediaPaidMedia'});
  vi.spyOn(manager, 'makeDocumentAndMetaForSendingFile').mockReturnValue({
    document: {_: 'document', id: '1', mime_type: 'video/mp4', attributes: []},
    apiFileName: 'video.mp4',
    fileType: 'video/mp4',
    attachType: 'video',
    actionName: 'sendMessageUploadVideoAction',
    attributes: []
  } as any);
  vi.spyOn(manager as any, 'sendUploadAction').mockImplementation(noop);

  return {manager, invokeApi, uploaded, pending};
}

async function sendVideo(manager: ReturnType<typeof setup>['manager'], stars?: number) {
  await manager.sendFile({
    peerId,
    file: new File(['video'], 'video.mp4', {type: 'video/mp4'}),
    isMedia: true,
    stars,
    thumb: {blob: new Blob(['cover'], {type: 'image/jpeg'}), size: makeMediaSize(320, 240), isCover: true}
  });
}

async function getSentMedia(invokeApi: ReturnType<typeof setup>['invokeApi']) {
  await vi.waitFor(() => expect(invokeApi).toHaveBeenCalledWith('messages.sendMedia', expect.anything()));
  return invokeApi.mock.calls.find(([method]) => method === 'messages.sendMedia')[1].media as InputMedia;
}

describe('a video with a thumbnail and a cover', () => {
  test('sent for Stars, carries both in the paid media\'s document', async() => {
    const {manager, invokeApi, uploaded} = setup();

    await sendVideo(manager, 10);

    const media = await getSentMedia(invokeApi) as InputMedia.inputMediaPaidMedia;
    expect(media._).toBe('inputMediaPaidMedia');
    expect(media).not.toHaveProperty('thumb');
    expect(media).not.toHaveProperty('video_cover');
    const [thumbFile] = uploaded.filter((file) => file.name === 'image/jpeg');
    expect(media.extended_media[0]).toMatchObject({
      _: 'inputMediaUploadedDocument',
      thumb: thumbFile,
      video_cover: {_: 'inputPhoto', id: COVER.id}
    });
  });

  test('ordered uploads overlap and wait for the earlier Telegram receipt before sending', async() => {
    const {manager, invokeApi, pending, uploaded} = setup();
    pending['1'] = {};
    const received: string[] = [];
    let confirm: () => void;
    const gate = new Promise<void>(resolve => confirm = resolve);
    invokeApi.mockImplementation(async(_method: string, args: {message: string}) => {
      received.push(args.message);
      if(received.length === 1) await gate;
      return makeUpdates();
    });
    const groups = ['__first__.mp4', 'second.mp4'].map(name => ({
      peerId, isMedia: true, sendFileDetails: [{file: new File(['clip'], name, {type: 'video/mp4'}), fileCaption: name}]
    }));
    const all = manager.sendOrderedGroups(groups);
    await vi.waitFor(() => expect(received).toEqual(['__first__.mp4']));
    expect(uploaded).toHaveLength(2);
    confirm();
    await all;
    expect(received).toEqual(['__first__.mp4', 'second.mp4']);
  });

  test('a deleted upload does not send when its position in the queue opens', async() => {
    const {manager, invokeApi, pending, uploaded} = setup();
    pending['1'] = {};
    let release: () => void;
    const wait = new Promise<void>(resolve => release = resolve);
    const sent = manager.sendFile({peerId, file: new File(['clip'], 'clip.mp4'), isMedia: true}, wait);
    await vi.waitFor(() => expect(uploaded).toHaveLength(1));
    delete pending['1'];
    release();
    await sent;
    expect(invokeApi).not.toHaveBeenCalled();
  });

  test('sent for free, carries both as before', async() => {
    const {manager, invokeApi} = setup();

    await sendVideo(manager);

    const media = await getSentMedia(invokeApi);
    expect(media).toMatchObject({
      _: 'inputMediaUploadedDocument',
      thumb: {_: 'inputFile'},
      video_cover: {_: 'inputPhoto', id: COVER.id}
    });
  });
});
