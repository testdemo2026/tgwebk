import Row from '@components/rowTsx';
import Section from '@components/section';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import icon from '@components/sidebarLeft/tabs/guangya.png';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {i18n} from '@lib/langPack';

export default function CloudDrives() {
  const [tab] = useSuperTab();
  const {tabs} = useHotReloadGuard();
  return (
    <Section>
      <Row clickable={() => tab.slider.createTab(tabs.AppGuangyaTab).open()}>
        <Row.Media size="40"><img src={icon} width="40" height="40" alt="" /></Row.Media>
        <Row.Title>{i18n('Drive.Guangya')}</Row.Title>
        <Row.Subtitle>{i18n('Drive.Provider')}</Row.Subtitle>
      </Row>
    </Section>
  );
}
