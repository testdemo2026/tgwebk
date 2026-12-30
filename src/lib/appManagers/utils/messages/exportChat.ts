import type {Document, Message, Photo} from '@layer';
import {MIME_TYPE_EXTENSION_MAP} from '@environment/mimeTypeMap';

export const fileKinds = ['Video', 'Image', 'Audio', 'Document', 'Archive', 'Other'] as const;
export type FileKind = typeof fileKinds[number];
export type ExportOptions = {
  mediaOnly: boolean,
  withContent: boolean,
  kinds?: FileKind[],
  min?: number,
  max?: number,
  from?: number,
  until?: number,
  include?: string,
  exclude?: string,
  extensions?: string[],
  unique?: boolean
};

export function fileInfo(media: Photo.photo | Document.document, file: string) {
  if(media?._ === 'photo') {
    const last = media.sizes?.[media.sizes.length - 1];
    const size = last?._ === 'photoSizeProgressive' ? last.sizes?.[last.sizes.length - 1] ?? last.size :
      last?._ === 'photoSize' ? last.size : undefined;
    return {kind: 'Image' as const, size};
  }
  return {kind: fileKind(file, media?.mime_type || ''), size: media?.size};
}

export function fileKind(file: string, mime = ''): FileKind {
  return mime.startsWith('video/') || /\.(mp4|mkv|avi|mov|webm|m4v|flv|wmv|mpeg|ts)$/i.test(file) ? 'Video' :
    mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|bmp|heic|avif|svg)$/i.test(file) ? 'Image' :
    mime.startsWith('audio/') || /\.(mp3|flac|ogg|opus|m4a|wav|aac)$/i.test(file) ? 'Audio' :
    /zip|rar|compressed|x-tar/.test(mime) || /\.(zip|7z|rar|tar|gz|bz2|xz)$/i.test(file) ? 'Archive' :
    mime.startsWith('text/') || /\.(pdf|docx?|xlsx?|pptx?|txt|csv|epub|md|rtf|odt)$/i.test(file) ? 'Document' : 'Other';
}

export function exportMessage(
  message: Message,
  options: ExportOptions,
  timeOffset: number,
  matched?: (id: string, size: number) => void
) {
  if(message._ !== 'message' || message.id <= 0 || message.ttl_period || message.restriction_reason?.length) return;
  const {media, pFlags} = message;
  if(pFlags.noforwards || pFlags.local || pFlags.is_outgoing || pFlags.ephemeral || pFlags.ephemeral_anchored ||
    pFlags.sponsored || (media && 'ttl_seconds' in media && media.ttl_seconds) ||
    media?._ === 'messageMediaPaidMedia' || media?._ === 'messageMediaInvoice') return;

  let attachment: Photo.photo | Document.document;
  let file = '';
  if(media?._ === 'messageMediaPhoto' && media.photo?._ === 'photo') {
    attachment = media.photo;
    file = media.photo.id + '.jpg';
  } else if(media?._ === 'messageMediaDocument' && media.document?._ === 'document') {
    const doc = media.document;
    attachment = doc;
    const attr = doc.attributes.find((item) => item._ === 'documentAttributeFilename');
    file = attr?.file_name || doc.file_name || doc.id + '.' + (MIME_TYPE_EXTENSION_MAP[doc.mime_type] || 'unknown');
  }
  const date = message.date + timeOffset;
  const {from, until, min, max, kinds, include, exclude, extensions} = options;
  if((from != null && date < from) || (until != null && date >= until)) return;
  const name = file.toLowerCase();
  if(!file && (options.mediaOnly || kinds?.length || min != null || max != null || include || exclude || extensions?.length)) return;
  if(file) {
    if((include && !name.includes(include)) || (exclude && name.includes(exclude)) ||
      (extensions?.length && !extensions.some((ext) => name.endsWith('.' + ext)))) return;
    const {kind, size} = fileInfo(attachment, file);
    if(kinds?.length && !kinds.includes(kind)) return;
    if(min != null && (size == null || size <= min)) return;
    if(max != null && (size == null || size >= max)) return;
    matched?.(attachment._ + ':' + attachment.id, size);
  }
  return {
    id: message.id, type: 'message', file,
    ...options.withContent && {date, text: message.message}
  };
}
