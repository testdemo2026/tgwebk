import type {MyMessage} from '@appManagers/appMessagesManager';
import canSaveMessageMedia from '@appManagers/utils/messages/canSaveMessageMedia';
import getPhotoDownloadOptions from '@appManagers/utils/photos/getPhotoDownloadOptions';
import getDocumentDownloadOptions from '@appManagers/utils/docs/getDocumentDownloadOptions';

export function telegramTransfer(message: MyMessage) {
  if(message?._ !== 'message' || !canSaveMessageMedia(message) || message.pFlags.noforwards || message.pFlags.ephemeral ||
    message.restriction_reason?.length) return;
  const {media, peerId, mid} = message;
  if(media?._ === 'messageMediaDocument' && !media.ttl_seconds && media.document?._ === 'document') {
    const doc = media.document;
    const extension = doc.mime_type?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
    const name = doc.file_name || doc.attributes?.find(a => a._ === 'documentAttributeFilename')?.file_name ||
      doc.id + '.' + extension;
    return {file: {peerId, mid, source: 'document:' + doc.id, name, size: doc.size, mime: doc.mime_type}, options: getDocumentDownloadOptions(doc)};
  }
  if(media?._ === 'messageMediaPhoto' && !media.ttl_seconds && media.photo?._ === 'photo') {
    const photo = media.photo;
    const best = photo.sizes.filter(s => s._ === 'photoSize' || s._ === 'photoSizeProgressive')
    .sort((a, b) => b.size - a.size)[0];
    if(!best?.size) return;
    return {
      file: {peerId, mid, source: 'photo:' + photo.id + ':' + best.type, name: photo.id + '.jpg', size: best.size, mime: 'image/jpeg'},
      options: getPhotoDownloadOptions(photo, best)
    };
  }
}

export type TransferFile = ReturnType<typeof telegramTransfer>['file'] & {folders?: string[]};
