import type {Document, PhotoSize, VideoSize} from '@layer';
import type {DownloadOptions} from '@appManagers/apiFileManager';
import getDocumentInputFileLocation from '@appManagers/utils/docs/getDocumentInputFileLocation';

type GetDocumentDownloadOptions = {
  thumb?: PhotoSize.photoSize | Extract<VideoSize, VideoSize.videoSize>;
  queueId?: number;
  onlyCache?: boolean;
};

export default function getDocumentDownloadOptions(
  doc: Document.document,
  {thumb, queueId, onlyCache}: GetDocumentDownloadOptions = {}
): DownloadOptions {
  const inputFileLocation = getDocumentInputFileLocation(doc, thumb?.type);

  let mimeType: MTMimeType;
  if(thumb?._ === 'photoSize') {
    mimeType = doc.sticker ? 'image/webp' : (doc.mime_type.startsWith('image/') ? doc.mime_type : 'image/jpeg');
  } else {
    mimeType = doc.mime_type || 'application/octet-stream';
  }

  const category = thumb ? 'Thumbnails' :
    doc.attributes?.some(attribute => attribute._ === 'documentAttributeCustomEmoji') ? 'Emoji' :
    doc.sticker ? 'Stickers' : ({
      voice: 'Voice', audio: 'Audio', round: 'Videos', gif: 'GIFs', video: 'Videos', sticker: 'Stickers', photo: 'Images'
    } as Record<string, string>)[doc.type] ||
    (/\.(zip|rar|7z|gz|tar|bz2|xz)$/i.test(doc.file_name || '') ? 'Archives' : undefined);
  return {
    ...(import.meta.env.VITE_DESKTOP_VERSION && category ? {cacheCategory: category} : {}),
    dcId: doc.dc_id,
    location: inputFileLocation,
    size: thumb ? thumb.size : doc.size,
    mimeType,
    fileName: doc.file_name,
    queueId,
    onlyCache
  };
}
