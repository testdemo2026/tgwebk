import {createMemo, Show} from 'solid-js';
import AdFilterList from '@components/sidebarLeft/tabs/adFilterList';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import lastItem from '@helpers/array/lastItem';
import Modes from '@config/modes';
import {groupAds} from '@lib/adFilter/review';
import {adFilterEnabled, setAdFilterEnabled} from '@lib/adFilter/store';
import {i18n} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {usePeer} from '@stores/peers';

export default function AdFilter() {
  const [tab] = useSuperTab();
  const accountId = rootScope.myId;
  const groups = createMemo(() => groupAds(accountId));
  const {AvatarNewTsx, PeerTitleTsx} = hotReloadGuard;

  const openSource = (peerId: PeerId, row: HTMLElement) => {
    const detail = tab.slider.createTab(hotReloadGuard.tabs.AppAdFilterMessagesTab);
    const doc = row.ownerDocument;
    if(Modes.a11y && doc.activeElement === row) {
      detail.shown.then(() => {
        if((doc.activeElement === row || doc.activeElement === doc.body) && lastItem(tab.slider.getHistory()) === detail) {
          detail.closeBtn.focus();
        }
      });
      detail.middlewareHelper.onDestroy(() => {
        if(doc.activeElement !== doc.body || lastItem(tab.slider.getHistory()) !== tab) return;
        (row.isConnected ? row : tab.container.querySelector('input'))?.focus();
      });
    }
    void detail.open({peerId});
  };

  return (
    <>
      <Section>
        <Row>
          <Row.Icon icon="shield" />
          <Row.CheckboxFieldToggle>
            <CheckboxFieldTsx toggle checked={adFilterEnabled()} onChange={setAdFilterEnabled} />
          </Row.CheckboxFieldToggle>
          <Row.Title>{i18n('AdFilter.Title')}</Row.Title>
          <Row.Subtitle>{i18n('AdFilter.LocalCopiesSubtitle')}</Row.Subtitle>
        </Row>
      </Section>
      <Section name="AdFilter.MarkedAds">
        <AdFilterList items={[...groups().keys()]} pageSize={50} fallback={<Row><Row.Subtitle>{i18n('AdFilter.Empty')}</Row.Subtitle></Row>}>
          {(peerId) => {
            const peer = usePeer(() => peerId);
            const kind = () => {
              const source = peer();
              return source._ === 'user' ? 'PrivateChat' : source._ === 'channel' && source.pFlags.broadcast ? 'Channel' : 'Group';
            };
            return (
              <Row noWrap clickable={(event) => openSource(peerId, event.currentTarget)}>
                <Row.Media size="40"><AvatarNewTsx peerId={peerId} size={40} isDialog /></Row.Media>
                <Row.Title>
                  <Show when={peer()} fallback={<bdi>{peerId}</bdi>}>
                    <PeerTitleTsx peerId={peerId} />
                  </Show>
                </Row.Title>
                <Show when={peer()}><Row.Subtitle>{i18n(kind())}</Row.Subtitle></Show>
                <Row.RightContent class="secondary"><bdi dir="ltr">{groups().get(peerId)?.size}</bdi></Row.RightContent>
              </Row>
            );
          }}
        </AdFilterList>
      </Section>
    </>
  );
}
