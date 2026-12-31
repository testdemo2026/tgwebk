import sha256 from '@cryptography/sha256';
import type {Message} from '@layer';
import {ChatType, isHistoryMessage} from '@components/chat/chatType';
import type {AdFilterLocation, AdFilterMark} from '@lib/adFilter/types';

type Candidate = Message.message | Message.messageService;

// Only regular history entries can be marked. Apply the same guard when matching copies.
function eligible(type: ChatType, message: Candidate): message is Message.message {
  if(message?._ !== 'message' || !Number.isSafeInteger(message.mid) || message.mid <= 0) return false;
  const flags = message.pFlags;
  return !!flags && !message.sponsoredMessage && !flags.sponsored && !flags.local &&
    !flags.ephemeral && !flags.ephemeral_anchored && !flags.from_scheduled && isHistoryMessage(type, message);
}

function content(message: Message.message) {
  const media = message.media;
  let attachment: unknown;
  switch(media?._) {
    case undefined:
    case 'messageMediaEmpty':
      break;
    case 'messageMediaPhoto':
      if(!media.photo?.id) return;
      attachment = [media._, media.photo.id, media.video?.id, media.pFlags.spoiler];
      break;
    case 'messageMediaDocument':
      if(!media.document?.id) return;
      attachment = [media._, media.document.id, media.video_timestamp, media.pFlags.spoiler];
      break;
    case 'messageMediaWebPage':
      if(media.webpage._ !== 'webPage') return;
      attachment = [media._, media.webpage.url];
      break;
    default:
      // A caption alone cannot identify e.g. a poll, location or disappearing media.
      return;
  }

  if(!message.message && !attachment && !message.rich_message && !message.reply_markup) return;
  return [message.message, message.entities || [], attachment, message.rich_message, message.reply_markup, message.pFlags.invert_media];
}

function fingerprint(messages: Message.message[]) {
  const parts = messages.map(content);
  if(parts.includes(undefined)) return;
  // The synchronous hash accepts byte strings. Encode Unicode before hashing, including emoji.
  return sha256(encodeURIComponent(JSON.stringify(parts)), 'hex');
}

export function locationKey({peerId, mid, groupedId}: AdFilterLocation) {
  return groupedId ? peerId + ':g:' + groupedId : peerId + ':m:' + mid;
}

export function indexMarks(marks: AdFilterMark[]) {
  const locations = new Map<string, AdFilterMark>();
  const copies = new Map<string, AdFilterMark>();
  for(const mark of marks) {
    if(!mark) continue;
    locations.set((mark.accountId ?? '') + ':' + locationKey(mark), mark);
    if(mark.fingerprint) copies.set(mark.accountId + ':' + mark.fingerprint, mark);
  }
  return {locations, copies};
}

export function getAdMark(
  type: ChatType,
  message: Candidate,
  group: Message.message[] | undefined,
  accountId: PeerId,
  index: ReturnType<typeof indexMarks>,
  forMenu = false
) {
  if(!eligible(type, message)) return;
  const messages = message.grouped_id && group?.length ? group : [message];
  if(messages.some((item) => !eligible(type, item))) return;

  const mark: AdFilterMark = {
    accountId,
    peerId: message.peerId,
    mid: message.mid,
    groupedId: message.grouped_id && String(message.grouped_id)
  };
  const key = ':' + locationKey(mark);
  const original = index.locations.get(accountId + key) || index.locations.get(key);
  if(original) return {marked: true, mark: original};
  if(!forMenu && !index.copies.size) return;

  // Never match one item of an album to a standalone post.
  const album = messages.length > 1 && messages.slice().sort((a, b) => a.mid - b.mid);
  if(!message.grouped_id || album) mark.fingerprint = fingerprint(album || messages);
  const copy = mark.fingerprint && index.copies.get(accountId + ':' + mark.fingerprint);
  if(album && (forMenu || copy)) mark.albumMids = album.map(({mid}) => mid);
  return copy ? {marked: true, mark: copy, copy: mark} : {marked: false, mark};
}
