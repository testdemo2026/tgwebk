import type {Message} from '@layer';
import type {ChatType} from '@components/chat/chatType';
import {getAdMark} from '@lib/adFilter/engine';
import {adFilterEnabled, adFilterIndex} from '@lib/adFilter/store';
import rootScope from '@lib/rootScope';

export function applyBubbleAdFilterState(
  bubble: HTMLElement,
  type: ChatType,
  message: Message.message | Message.messageService,
  group?: Message.message[]
) {
  const hidden = adFilterEnabled() && !!adFilterIndex().locations.size &&
    getAdMark(type, message, group, rootScope.myId, adFilterIndex())?.marked;
  bubble.classList.toggle('is-ad-filtered-hidden', !!hidden);
}
