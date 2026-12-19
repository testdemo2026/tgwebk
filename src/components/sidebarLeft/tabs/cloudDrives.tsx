import {DriveProxySettings, DriveTransferSettings} from '@components/sidebarLeft/tabs/guangyaSettings';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {openCloudDriveWindow} from '@components/sidebarLeft/tabs/cloudDriveWindow';
import icon from '@components/sidebarLeft/tabs/guangya.png';
import {I18n, i18n} from '@lib/langPack';

export default function CloudDrives() {
  const [tab] = useSuperTab();
  return (
    <>
      <Section>
        <Row clickable={() => {
          const middleware = tab.middlewareHelper.get();
          openCloudDriveWindow({
            id: 'guangya',
            title: I18n.format('Drive.Guangya', true),
            load: async() => {
              const {default: Guangya} = await import('@components/sidebarLeft/tabs/guangya');
              return () => <Guangya />;
            },
            fallback: async() => {
              const {showGuangyaPopup} = await import('@components/sidebarLeft/tabs/guangyaPopup');
              if(middleware()) showGuangyaPopup(tab.managers);
            }
          });
        }}>
          <Row.Media size="40"><img src={icon} width="40" height="40" alt="" /></Row.Media>
          <Row.Title>{i18n('Drive.Guangya')}</Row.Title>
          <Row.Subtitle>{i18n('Drive.Provider')}</Row.Subtitle>
        </Row>
      </Section>
      <DriveTransferSettings />
      <DriveProxySettings />
    </>
  );
}
