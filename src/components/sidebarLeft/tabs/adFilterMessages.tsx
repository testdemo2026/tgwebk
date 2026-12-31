import {createMemo, createResource, createSignal, For, Show} from 'solid-js';
import type {Message} from '@layer';
import type {AppAdFilterMessagesTab} from '@components/solidJsTabs/tabs';
import AdFilterList from '@components/sidebarLeft/tabs/adFilterList';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import Button from '@components/buttonTsx';
import Section from '@components/section';
import {toastNew} from '@components/toast';
import wrapMessageForReply from '@components/wrappers/messageForReply';
import getRichMessagePreview from '@components/wrappers/richMessagePreview';
import {formatFullSentTime} from '@helpers/date';
import {isSensitive} from '@helpers/restrictions';
import createMiddleware from '@helpers/solid/createMiddleware';
import InlinePortal from '@helpers/solid/inlinePortal';
import {groupAds, loadAdMessages} from '@lib/adFilter/review';
import {setAdMark} from '@lib/adFilter/store';
import {i18n} from '@lib/langPack';
import wrapRichText from '@lib/richTextProcessor/wrapRichText';
import rootScope from '@lib/rootScope';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';
import {getMediaFromMessageOrRich} from '@appManagers/utils/messages/getMediaFromMessage';
import isMessageRestricted, {isMessageSensitive} from '@appManagers/utils/messages/isMessageRestricted';
import isPeerRestricted from '@appManagers/utils/peers/isPeerRestricted';
import choosePhotoSize from '@appManagers/utils/photos/choosePhotoSize';
import {getMessageMediaOrRich} from '@appManagers/utils/richMessage/getRichMessageMedia';
import {usePeer} from '@stores/peers';
import styles from '@components/sidebarLeft/tabs/adFilterMessages.module.scss';

function MessageBody(props: {message: Message.message}) {
  const [tab] = useSuperTab();
  const {message} = props;
  const peer = usePeer(message.peerId);
  if(isPeerRestricted(peer, true) || isMessageRestricted(message)) return i18n('SensitiveContentUnavailable');

  const middleware = createMiddleware().get();
  const attachment = getMessageMediaOrRich(message);
  const media = getMediaFromMessageOrRich(message);
  const photo = media?._ === 'photo' || media?._ === 'document' && media.type === 'photo';
  const video = media?._ === 'document' && ['video', 'gif', 'round'].includes(media.type);
  const preview = message.rich_message && getRichMessagePreview(message.rich_message, Infinity);
  const text = preview?.text || message.message;
  const entities = preview?.entities || message.totalEntities || message.entities;
  const protectedMedia = attachment && 'ttl_seconds' in attachment && attachment.ttl_seconds;
  const showMedia = !protectedMedia && (photo || video);
  const hidden = isMessageSensitive(message) || isSensitive(peer && 'restriction_reason' in peer ? peer.restriction_reason || [] : []) ||
    (attachment && 'pFlags' in attachment && 'spoiler' in attachment.pFlags && attachment.pFlags.spoiler) ||
    entities?.some((entity) => entity._ === 'messageEntitySpoiler');
  const [revealed, setRevealed] = createSignal(!hidden);
  const [summary] = createResource(async() => {
    if(text || showMedia) return;
    return wrapMessageForReply({message, managers: tab.managers, plain: true}).catch(() => '');
  });

  return (
    <Show when={revealed()} fallback={<Button primaryTransparent text="ShowMessage" onClick={() => setRevealed(true)} />}>
      <Show when={showMedia}>
        <button
          type="button"
          class={styles.media}
          onClick={(event) => {
            new hotReloadGuard.AppMediaViewer(true)
            .setSearchContext({peerId: message.peerId, inputFilter: {_: 'inputMessagesFilterEmpty'}, useSearch: false})
            .openMedia({message, target: event.currentTarget});
          }}
        >
          <span class={styles.thumbnail} ref={(container) => {
            const size = choosePhotoSize(media, 320, 240);
            if(size._ === 'photoSizeEmpty') return;
            void hotReloadGuard.wrapPhoto({
              photo: media, message, container, size, middleware, managers: tab.managers, withoutPreloader: true
            });
          }} />
          <span class={styles.label}>{i18n(video ? 'AttachVideo' : 'AttachPhoto')}</span>
        </button>
      </Show>
      <Show when={text} fallback={<Show when={!showMedia}>{summary() || i18n('AttachDocument')}</Show>}>
        <div dir="auto" class={styles.text}>
          {wrapRichText(text, {
            entities: entities?.filter((entity) => entity._ !== 'messageEntitySpoiler'),
            middleware, noLinks: true, noNavigation: true, noCommands: true
          })}
        </div>
      </Show>
    </Show>
  );
}

export default function AdFilterMessages() {
  const [tab] = useSuperTab<typeof AppAdFilterMessagesTab>();
  const {peerId} = tab.payload;
  const accountId = rootScope.myId;
  const entries = createMemo(() => groupAds(accountId).get(peerId));
  // Message IDs increase within a chat, independently of the order of marking.
  const mids = createMemo(() => Array.from(entries()?.keys() || []).sort((a, b) => b - a));
  const {PeerTitleTsx} = hotReloadGuard;
  const peer = usePeer(() => peerId);
  tab.title.replaceChildren();

  const restore = (mid: number, button: HTMLElement) => {
    const returnFocus = button.ownerDocument.activeElement === button;
    const index = mids().indexOf(mid);
    const mark = entries()?.get(mid)?.mark;
    if(!mark || accountId !== rootScope.myId) return;
    void setAdMark(mark, false);
    if(returnFocus) {
      const buttons = tab.container.querySelectorAll<HTMLElement>('[data-ad-restore]');
      (buttons[index] || buttons[buttons.length - 1] || tab.closeBtn).focus();
    }
    toastNew({langPackKey: 'AdFilter.ToastUnmarked'});
  };

  return (
    <div class={styles.history}>
      <InlinePortal mount={tab.title}>
        <Show when={peer()} fallback={<bdi>{peerId}</bdi>}><PeerTitleTsx peerId={peerId} /></Show>
      </InlinePortal>
      <Show when={mids().length} fallback={<Section caption="AdFilter.Empty" noContent />}>
        <div class={styles.hint}>{i18n('AdFilter.RestoreSubtitle')}</div>
        <AdFilterList items={mids()} pageSize={10}>
          {(mid) => {
            const {location} = entries().get(mid);
            const [messages] = createResource(() => loadAdMessages(location, tab.managers));
            const first = () => messages()?.[0];
            return (
              <article class={styles.bubble}>
                <Show when={!messages.loading} fallback={i18n('Loading')}>
                  <Show when={first()} keyed fallback={i18n('AdFilter.Unavailable', [String(getServerMessageId(mid))])}>
                    {(message) => (
                      <>
                        <Show when={message.fromId && message.fromId !== peerId}>
                          <div class={styles.sender}><PeerTitleTsx peerId={message.fromId} /></div>
                        </Show>
                        <For each={messages()}>{(item) => <MessageBody message={item} />}</For>
                      </>
                    )}
                  </Show>
                </Show>
                <footer class={styles.footer}>
                  <Show when={first()?.date}>{(date) => <bdi>{formatFullSentTime(date())}</bdi>}</Show>
                  <button type="button" data-ad-restore onClick={(event) => restore(mid, event.currentTarget)}>
                    {i18n('AdFilter.NotAdHint')}
                  </button>
                </footer>
              </article>
            );
          }}
        </AdFilterList>
      </Show>
    </div>
  );
}
