import type {Chat as MTChat, Message, User} from '@layer';
import type Chat from '@components/chat/chat';
import {isHistoryMessage} from '@components/chat/chatType';
import Icon from '@components/icon';
import {i18n, type LangPackKey} from '@lib/langPack';
import getPeerActiveUsernames from '@appManagers/utils/peers/getPeerActiveUsernames';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {
  evaluateMessageAdFilter,
  isEligibleForAdFilter,
  type AdFilterInlinePurificationSummary,
  type AdFilterMatchResult,
  type AdFilterMessageContext
} from '@lib/adFilter/engine';
import {
  addAdFilterWhitelistPeer,
  getAdFilterSettings,
  unmarkMessageAsAd
} from '@lib/adFilter/store';
import type {AdFilterPeerKind, AdFilterRuleType, AdFilterSettings} from '@lib/adFilter/types';

export const AD_FILTER_PLACEHOLDER_CLASS = 'bubble-ad-placeholder';
export const AD_FILTER_PURIFIED_BAR_CLASS = 'bubble-ad-purified-bar';

export function resolveChatPeerKind(
  chat: Pick<Chat, 'peerId' | 'isBroadcast' | 'isAnyGroup'> & {isBot?: boolean}
): AdFilterPeerKind {
  if(chat.isBroadcast) return 'channel';
  if(chat.isAnyGroup) return 'group';
  if(chat.isBot) return 'bot';
  const peer = chat.peerId ? hotReloadGuard.apiManagerProxy?.getPeer(chat.peerId) as User.user | undefined : undefined;
  if(peer?._ === 'user' && peer.pFlags?.bot) return 'bot';
  return chat.peerId?.isUser?.() ? 'private' : 'group';
}

export function buildAdFilterMessageContext(options: {
  chat: Pick<Chat, 'peerId' | 'isBroadcast' | 'isAnyGroup'> & {isBot?: boolean},
  message: Message.message | Message.messageService | Record<string, any>,
  groupedMessages?: Array<Message.message | Message.messageService | Record<string, any>>
}): AdFilterMessageContext | null {
  const {chat, message, groupedMessages} = options;
  if(!isEligibleForAdFilter(message)) return null;

  const peerId = message.peerId ?? chat.peerId;
  const peer = peerId ?
    hotReloadGuard.apiManagerProxy?.getPeer(peerId) as User.user | MTChat.channel | MTChat.chat | undefined :
    undefined;

  return {
    peerId,
    peerKind: resolveChatPeerKind(chat),
    message,
    groupedMessages,
    currentChatUsernames: peer ? getPeerActiveUsernames(peer) : undefined
  };
}

function getReasonPrefixLangKey(matchedBy: 'marked' | AdFilterRuleType): LangPackKey {
  switch(matchedBy) {
    case 'marked':
      return 'AdFilter.Bubble.ReasonMarked';
    case 'domain':
      return 'AdFilter.RuleType.domain';
    case 'mention':
      return 'AdFilter.RuleType.mention';
    case 'keyword':
    default:
      return 'AdFilter.RuleType.keyword';
  }
}

export function clearBubbleAdFilterState(bubble: HTMLElement) {
  bubble.classList.remove(
    'is-ad-filtered',
    'is-ad-filtered-collapsed',
    'is-ad-filtered-hidden',
    'is-ad-filtered-expanded',
    'is-ad-purified',
    'is-ad-purified-expanded'
  );
  bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`)?.remove();
  bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PURIFIED_BAR_CLASS}`)?.remove();
}

function createActionButton(
  langKey: LangPackKey,
  className: string,
  onClick: () => void
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.append(i18n(langKey));
  const stop = (e: Event) => e.stopPropagation();
  button.addEventListener('pointerdown', stop);
  button.addEventListener('mousedown', stop);
  button.addEventListener('touchstart', stop, {passive: true});
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return button;
}

function whitelistPeerFromBubble(peerId: PeerId) {
  const titlePromise = hotReloadGuard.getPeerTitle ?
    Promise.resolve(hotReloadGuard.getPeerTitle({peerId, plainText: true})).catch(() => '') :
    Promise.resolve('');
  void titlePromise.then((title) => {
    void addAdFilterWhitelistPeer(peerId, title || undefined);
    hotReloadGuard.toastNew?.({langPackKey: 'AdFilter.ToastWhitelisted'});
  });
}

function buildPurifiedLabelNode(summary: AdFilterInlinePurificationSummary, isExpanded: boolean): HTMLElement {
  if(isExpanded) return i18n('AdFilter.Bubble.PurifiedExpanded');
  if(summary.removedLines > 0 && summary.removedButtons > 0) {
    return i18n('AdFilter.Bubble.PurifiedBoth', [String(summary.removedLines), String(summary.removedButtons)]);
  }
  if(summary.removedButtons > 0) {
    return i18n('AdFilter.Bubble.PurifiedButtons', [String(summary.removedButtons)]);
  }
  return i18n('AdFilter.Bubble.PurifiedLines', [String(summary.removedLines)]);
}

function applyInlinePurifiedBar(options: {
  bubble: HTMLElement,
  peerId: PeerId,
  summary: AdFilterInlinePurificationSummary,
  isExpanded: boolean,
  onToggleExpand: () => void
}) {
  const {bubble, peerId, summary, isExpanded, onToggleExpand} = options;

  bubble.classList.remove(
    'is-ad-filtered',
    'is-ad-filtered-collapsed',
    'is-ad-filtered-hidden',
    'is-ad-filtered-expanded'
  );
  bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`)?.remove();

  bubble.classList.add('is-ad-purified');
  bubble.classList.toggle('is-ad-purified-expanded', isExpanded);

  let bar = bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PURIFIED_BAR_CLASS}`);
  if(!bar) {
    bar = document.createElement('div');
    bar.className = AD_FILTER_PURIFIED_BAR_CLASS;
    const contentWrapper = bubble.querySelector<HTMLElement>(':scope > .bubble-content-wrapper');
    if(contentWrapper && contentWrapper.nextSibling) {
      bubble.insertBefore(bar, contentWrapper.nextSibling);
    } else if(contentWrapper) {
      contentWrapper.after(bar);
    } else {
      bubble.append(bar);
    }
  }

  const inner = document.createElement('div');
  inner.className = 'bubble-ad-purified-pill';

  const info = document.createElement('div');
  info.className = 'bubble-ad-placeholder-info';
  const titleEl = document.createElement('span');
  titleEl.className = 'bubble-ad-purified-text';
  titleEl.append(buildPurifiedLabelNode(summary, isExpanded));
  info.append(Icon('shield', 'bubble-ad-placeholder-icon'), titleEl);

  if(summary.matchedDetails.length > 0) {
    const first = summary.matchedDetails[0];
    const reasonEl = document.createElement('span');
    reasonEl.className = 'bubble-ad-placeholder-reason';
    reasonEl.textContent = first.length > 20 ? first.slice(0, 20) + '…' : first;
    info.append(reasonEl);
  }

  const actions = document.createElement('div');
  actions.className = 'bubble-ad-placeholder-actions';
  actions.append(
    createActionButton(
      isExpanded ? 'AdFilter.Bubble.RestorePurify' : 'AdFilter.Bubble.RevealOriginal',
      'bubble-ad-placeholder-btn bubble-ad-placeholder-btn-primary',
      onToggleExpand
    ),
    createActionButton(
      'AdFilter.Bubble.AllowChatShort',
      'bubble-ad-placeholder-btn',
      () => whitelistPeerFromBubble(peerId)
    )
  );

  inner.append(info, actions);
  bar.replaceChildren(inner);
}

export function applyBubbleAdFilterState(options: {
  bubble: HTMLElement,
  chat: Chat,
  message: Message.message | Message.messageService | Record<string, any>,
  groupedMessages?: Array<Message.message | Message.messageService | Record<string, any>>,
  settings?: AdFilterSettings,
  isExpanded: boolean,
  onToggleExpand: () => void
}): AdFilterMatchResult | null {
  const {bubble, chat, message, groupedMessages, isExpanded, onToggleExpand} = options;

  // STRICT COMPLIANCE GUARD: Official Telegram Sponsored Messages, service messages,
  // scheduled/welcome/ephemeral/local messages are NEVER filtered.
  if(!isEligibleForAdFilter(message) || !isHistoryMessage(chat.type, message)) {
    clearBubbleAdFilterState(bubble);
    return null;
  }

  const settings = options.settings ?? getAdFilterSettings();
  const context = buildAdFilterMessageContext({chat, message, groupedMessages});
  if(!context) {
    clearBubbleAdFilterState(bubble);
    return null;
  }

  const evaluation = evaluateMessageAdFilter(settings, context);
  if(evaluation.kind === 'none') {
    clearBubbleAdFilterState(bubble);
    return null;
  }

  if(evaluation.kind === 'inline') {
    applyInlinePurifiedBar({
      bubble,
      peerId: context.peerId,
      summary: evaluation.summary,
      isExpanded,
      onToggleExpand
    });
    return null;
  }

  const {match} = evaluation;
  bubble.classList.remove('is-ad-purified', 'is-ad-purified-expanded');
  bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PURIFIED_BAR_CLASS}`)?.remove();
  bubble.classList.add('is-ad-filtered');

  if(settings.displayMode === 'hide' && !isExpanded) {
    bubble.classList.add('is-ad-filtered-hidden');
    bubble.classList.remove('is-ad-filtered-collapsed', 'is-ad-filtered-expanded');
    bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`)?.remove();
    return match;
  }

  bubble.classList.remove('is-ad-filtered-hidden');
  bubble.classList.toggle('is-ad-filtered-expanded', isExpanded);
  bubble.classList.toggle('is-ad-filtered-collapsed', !isExpanded);

  let placeholder = bubble.querySelector<HTMLElement>(`:scope > .${AD_FILTER_PLACEHOLDER_CLASS}`);
  if(!placeholder) {
    placeholder = document.createElement('div');
    placeholder.className = AD_FILTER_PLACEHOLDER_CLASS;
    const contentWrapper = bubble.querySelector<HTMLElement>(':scope > .bubble-content-wrapper');
    if(contentWrapper) bubble.insertBefore(placeholder, contentWrapper);
    else bubble.prepend(placeholder);
  }

  const header = document.createElement('div');
  header.className = 'bubble-ad-placeholder-info';
  const titleEl = document.createElement('span');
  titleEl.className = 'bubble-ad-placeholder-title';
  titleEl.append(i18n(isExpanded ? 'AdFilter.Bubble.Expanded' : 'AdFilter.Bubble.Blocked'));

  const reasonEl = document.createElement('span');
  reasonEl.className = 'bubble-ad-placeholder-reason';
  reasonEl.append(i18n(getReasonPrefixLangKey(match.matchedBy)));
  if(match.matchedBy !== 'marked' && match.detail) {
    const trimmed = match.detail.length > 24 ? match.detail.slice(0, 24) + '…' : match.detail;
    reasonEl.append(': ', document.createTextNode(trimmed));
  }
  header.append(Icon('shield', 'bubble-ad-placeholder-icon'), titleEl, reasonEl);

  const actions = document.createElement('div');
  actions.className = 'bubble-ad-placeholder-actions';
  actions.append(
    createActionButton(
      isExpanded ? 'AdFilter.Bubble.Collapse' : 'AdFilter.Bubble.Reveal',
      'bubble-ad-placeholder-btn bubble-ad-placeholder-btn-primary',
      onToggleExpand
    ),
    match.matchedBy === 'marked' ?
      createActionButton(
        'AdFilter.Bubble.Unmark',
        'bubble-ad-placeholder-btn',
        () => {
          void unmarkMessageAsAd(
            context.peerId,
            message.mid,
            message.grouped_id ? String(message.grouped_id) : undefined
          );
          hotReloadGuard.toastNew?.({langPackKey: 'AdFilter.ToastUnmarked'});
        }
      ) :
      createActionButton(
        'AdFilter.Bubble.AllowChatShort',
        'bubble-ad-placeholder-btn',
        () => whitelistPeerFromBubble(context.peerId)
      )
  );

  placeholder.replaceChildren(header, actions);
  return match;
}
