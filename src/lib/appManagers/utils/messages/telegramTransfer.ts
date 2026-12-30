import type {MyMessage} from '@appManagers/appMessagesManager';
import type {Document, Photo, PhotoSize} from '@layer';
import canSaveMessageMedia from '@appManagers/utils/messages/canSaveMessageMedia';
import getPhotoDownloadOptions from '@appManagers/utils/photos/getPhotoDownloadOptions';
import getDocumentDownloadOptions from '@appManagers/utils/docs/getDocumentDownloadOptions';
import {getMessageWithRichMedia} from '@appManagers/utils/richMessage/getRichMessageMedia';
import {IgnoredRestrictionReasons, isRestricted} from '@helpers/restrictions';

function photoSizeBytes(size: PhotoSize.photoSize | PhotoSize.photoSizeProgressive) {
  return size._ === 'photoSizeProgressive' ?
    Number(size.sizes?.[size.sizes.length - 1] ?? size.size) :
    Number(size.size);
}

function documentTransfer(peerId: PeerId, mid: number, doc: Document.document) {
  const size = Number(doc.size);
  if(!Number.isFinite(size) || size <= 0) return;
  const extension = doc.mime_type?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  const name = doc.file_name || doc.attributes?.find(a => a._ === 'documentAttributeFilename')?.file_name ||
    doc.id + '.' + extension;
  return {file: {peerId, mid, source: 'document:' + doc.id, name, size, mime: doc.mime_type}, options: getDocumentDownloadOptions(doc)};
}

function photoTransfer(peerId: PeerId, mid: number, photo: Photo.photo) {
  const best = (photo.sizes || [])
  .filter((s): s is PhotoSize.photoSize | PhotoSize.photoSizeProgressive => s._ === 'photoSize' || s._ === 'photoSizeProgressive')
  .sort((a, b) => photoSizeBytes(b) - photoSizeBytes(a))[0];
  const size = best ? photoSizeBytes(best) : 0;
  if(!Number.isFinite(size) || size <= 0) return;
  return {
    file: {peerId, mid, source: 'photo:' + photo.id + ':' + best.type, name: photo.id + '.jpg', size, mime: 'image/jpeg'},
    options: getPhotoDownloadOptions(photo, best)
  };
}

export function telegramTransfer(message: MyMessage, ignored?: IgnoredRestrictionReasons) {
  message = getMessageWithRichMedia(message);
  if(
    message?._ !== 'message' ||
    !canSaveMessageMedia(message) ||
    message.pFlags?.noforwards ||
    message.pFlags?.ephemeral ||
    (message.restriction_reason?.length && isRestricted(message.restriction_reason, ignored))
  ) return;
  const {media, peerId, mid} = message;
  if(media?._ === 'messageMediaDocument' && !media.ttl_seconds && media.document?._ === 'document') {
    return documentTransfer(peerId, mid, media.document);
  }
  if(media?._ === 'messageMediaPhoto' && !media.ttl_seconds && media.photo?._ === 'photo') {
    return photoTransfer(peerId, mid, media.photo);
  }
  if(media?._ === 'messageMediaWebPage' && media.webpage?._ === 'webPage') {
    if(media.webpage.document?._ === 'document') {
      return documentTransfer(peerId, mid, media.webpage.document);
    }
    if(media.webpage.photo?._ === 'photo') {
      return photoTransfer(peerId, mid, media.webpage.photo);
    }
  }
}

export type TransferFile = ReturnType<typeof telegramTransfer>['file'] & {folders?: string[]};
