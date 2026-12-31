import type {Message} from '@layer';
import type {AppManagers} from '@lib/managers';
import apiManagerProxy from '@lib/apiManagerProxy';
import type {AdFilterLocation, AdFilterMark} from '@lib/adFilter/types';
import {getAccountAdMarks} from '@lib/adFilter/store';

type AdEntry = {location: AdFilterLocation, mark: AdFilterMark};

export function groupAds(accountId: PeerId) {
  const groups = new Map<PeerId, Map<number, AdEntry>>();
  for(const mark of getAccountAdMarks(accountId)) {
    for(const location of [mark, ...(mark.copies || [])]) {
      const {peerId, mid} = location;
      if(!groups.has(peerId)) groups.set(peerId, new Map());
      groups.get(peerId).set(mid, {location, mark});
    }
  }
  return groups;
}

// The history mirror may be cold after a restart. reloadMessages coalesces
// the missing IDs across the visible page without opening or reading the chat.
export async function loadAdMessages(location: AdFilterLocation, managers: AppManagers) {
  const {peerId, mid, groupedId, albumMids} = location;
  const storage = apiManagerProxy.getHistoryMessagesStorage(peerId);
  const messages = new Map<number, Message.message>();
  const collect = (message: Message) => {
    if(message?._ !== 'message' || message.peerId !== peerId) return;
    if(groupedId ? String(message.grouped_id) !== groupedId : message.mid !== mid) return;
    messages.set(message.mid, message);
  };
  if(groupedId) apiManagerProxy.getMessagesByGroupedId(groupedId).forEach(collect);
  const mids = albumMids || [mid];
  for(const id of mids) collect(apiManagerProxy.getMessageFromStorage(storage, id));
  const missing = mids.filter((id) => !messages.has(id));
  if(missing.length) {
    try {
      const loaded = await managers.appMessagesManager.reloadMessages(peerId, missing);
      loaded.forEach(collect);
    } catch{
      // Offline or inaccessible: any cached items and the restore action still work.
    }
  }
  return [...messages.values()].sort((a, b) => a.mid - b.mid);
}
