import {describe, expect, it, vi} from 'vitest';
import type {Message} from '@layer';
import readBlobAsUint8Array from '@helpers/blob/readBlobAsUint8Array';
import noop from '@helpers/noop';
import {exportMessage} from '@appManagers/utils/messages/exportChat';
import {collectChatJson} from '@components/chat/exportJson';

vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));

const options = {mediaOnly: true, withContent: false};
const photo = {
  _: 'message', pFlags: {}, id: 7, mid: 4294967303, message: '测试 "1"', date: 123,
  media: {_: 'messageMediaPhoto', photo: {_: 'photo', id: '42', access_hash: 'secret'}}
} as Message.message;
const row = {id: 7, type: 'message', file: '42.jpg'};

describe('chat JSON export', () => {
  it('exports only server IDs and filenames by default and restores server timestamps on request', () => {
    expect(exportMessage(photo, options, 5)).toEqual(row);
    const text: Message.message = {...photo, media: undefined};
    expect(exportMessage(text, options, 5)).toBeUndefined();
    expect(exportMessage(text, {mediaOnly: false, withContent: true}, 5)).toEqual({
      ...row, file: '', text: photo.message, date: 128
    });
    const media: Message.message['media'] = {_: 'messageMediaDocument', pFlags: {}, document: {
      _: 'document', attributes: [{_: 'documentAttributeFilename', file_name: 'one.zip'}]
    } as import('@layer').Document.document};
    expect(exportMessage({...photo, media}, options, 5)).toEqual({...row, file: 'one.zip'});
  });

  it('omits protected, ephemeral, service and paid content even when text is requested', () => {
    for(const changes of [
      {_: 'messageService'}, {ttl_period: 1}, {pFlags: {noforwards: true}}, {pFlags: {ephemeral: true}},
      {media: {_: 'messageMediaPaidMedia'}}, {media: {...photo.media, ttl_seconds: 2}}, {restriction_reason: [{}]}
    ]) {
      expect(exportMessage({...photo, ...changes} as Message, {mediaOnly: false, withContent: true}, 0)).toBeUndefined();
    }
  });

  it('continues past filtered pages, limits the default scope and stops on cancellation or stalled cursors', async() => {
    const second = {...row, id: 1};
    const page = vi.fn().mockResolvedValueOnce({rows: [row], next: 7})
    .mockResolvedValueOnce({rows: [], next: 3}).mockResolvedValueOnce({rows: [second]});
    const result = await collectChatJson(-44 as PeerId, options, true, page, () => false, noop);
    expect(page.mock.calls.map(([, offset]) => offset)).toEqual([0, 7, 3]);
    const json = JSON.parse(new TextDecoder().decode(await readBlobAsUint8Array(result.blob)));
    expect(json).toEqual({id: 44, messages: [row, second]});
    page.mockClear().mockResolvedValue({rows: [row], next: 7});
    await collectChatJson(-44 as PeerId, options, false, page, () => false, noop);
    expect(page).toHaveBeenCalledOnce();
    await expect(collectChatJson(-44 as PeerId, options, true, page, () => false, noop)).rejects.toThrow('cursor');
    const cancelled = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    expect(await collectChatJson(-44 as PeerId, options, true, page, cancelled, noop)).toBeUndefined();
  });
});
