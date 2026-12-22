import Modes from '@config/modes';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import type {Message, Chat, User} from '@layer';

// File keys contain no peer. Register the association even when a shared object
// URL satisfies the request before the download manager is called.
export function mediaOrigin(owner: PeerId, peerId: PeerId, peer: User | Chat, assets: string[], mid?: number, forwarded?: string, topic?: number) {
  if(!import.meta.env.VITE_DESKTOP_VERSION || location.protocol !== 'tweb:' || !owner || !peerId) return;
  const user = peer?._ === 'user' ? peer : undefined;
  const kind = owner === peerId ? 'saved' : user?.pFlags.bot ? 'bot' :
    peer?._ === 'channel' && peer.pFlags.broadcast ? 'channel' : peerId.isUser() ? 'user' : 'group';
  const title = user ? [user.first_name, user.last_name].filter(Boolean).join(' ') :
    peer && 'title' in peer ? peer.title : '';
  const data = {owner, peerId, kind, title, assets, mid, forwarded, topic};
  DeferredIsUsingPasscode.isUsingPasscode().then((locked) => {
    if(locked) return;
    const name = Modes.test ? 'cachedFiles_test' : 'cachedFiles';
    return fetch('tweb://app/__media_cache', {
      method: 'POST',
      headers: {'X-Tweb-Cache': encodeURIComponent(JSON.stringify({name, op: 'origin', data}))}
    });
  }).catch(() => {});
}

export function messageOrigin(owner: PeerId, proxy: {getPeer: (id: PeerId) => User | Chat},
  message: Message.message | Message.messageService, ...media: unknown[]) {
  if(!import.meta.env.VITE_DESKTOP_VERSION || !message?.peerId) return;
  if(message._ === 'message' && message.media?._ === 'messageMediaDocument') {
    media.push(...message.media.alt_documents || []);
  }
  const assets = new Set<string>();
  for(const object of media) {
    const item = object as {_: string, id: string};
    if(item?.id && (item._ === 'photo' || item._ === 'document')) assets.add(item._ + '_' + item.id);
  }
  const from = message._ === 'message' && message.fwd_from?.from_id;
  const forwarded = !from ? undefined : from._ === 'peerChannel' ? 'channel_' + from.channel_id :
    from._ === 'peerChat' ? 'chat_' + from.chat_id : 'user_' + from.user_id;
  const reply = message.reply_to;
  const topic = reply?._ === 'messageReplyHeader' && reply.pFlags.forum_topic ? reply.reply_to_top_id || reply.reply_to_msg_id : undefined;
  if(assets.size) mediaOrigin(owner, message.peerId, proxy.getPeer(message.peerId), [...assets], message.mid, forwarded, topic);
}
