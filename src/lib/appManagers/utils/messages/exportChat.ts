import type {Message} from '@layer';
import {MIME_TYPE_EXTENSION_MAP} from '@environment/mimeTypeMap';

export type ExportOptions = {mediaOnly: boolean, withContent: boolean};

export function exportMessage(message: Message, options: ExportOptions, timeOffset: number) {
  if(message._ !== 'message' || message.id <= 0 || message.ttl_period || message.restriction_reason?.length) return;
  const {media, pFlags} = message;
  if(pFlags.noforwards || pFlags.local || pFlags.is_outgoing || pFlags.ephemeral || pFlags.ephemeral_anchored ||
    pFlags.sponsored || (media && 'ttl_seconds' in media && media.ttl_seconds) ||
    media?._ === 'messageMediaPaidMedia' || media?._ === 'messageMediaInvoice') return;

  let file = '';
  if(media?._ === 'messageMediaPhoto' && media.photo?._ === 'photo') {
    file = media.photo.id + '.jpg';
  } else if(media?._ === 'messageMediaDocument' && media.document?._ === 'document') {
    const doc = media.document;
    const attr = doc.attributes.find((item) => item._ === 'documentAttributeFilename');
    file = attr?.file_name || doc.file_name || doc.id + '.' + (MIME_TYPE_EXTENSION_MAP[doc.mime_type] || 'unknown');
  }
  if(options.mediaOnly && !file) return;
  return {
    id: message.id, type: 'message', file,
    ...options.withContent && {date: message.date + timeOffset, text: message.message}
  };
}
