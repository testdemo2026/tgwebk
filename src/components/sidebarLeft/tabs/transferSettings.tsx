import Row from '@components/rowTsx';
import Section from '@components/section';
import {DownloadImportSection} from '@components/sidebarLeft/tabs/downloadImport';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {i18n} from '@lib/langPack';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';

export default function TransferSettings() {
  const [tab] = useSuperTab();
  const {tabs} = useHotReloadGuard();

  return (
    <DownloadImportSection managers={tab.managers}>
      <Section>
        <Row clickable={() => tab.slider.createTab(tabs.AppUploadSettingsTab).open()} tabIndex={0}>
          <Row.Icon icon="upload" />
          <Row.Title>{i18n('Transfers.UploadSettings')}</Row.Title>
        </Row>
        <Row clickable={() => tab.slider.createTab(tabs.AppDownloadSettingsTab).open()} tabIndex={0}>
          <Row.Icon icon="download" />
          <Row.Title>{i18n('Transfers.DownloadSettings')}</Row.Title>
        </Row>
        <Row clickable={() => tab.slider.createTab(tabs.AppDriveTransferSettingsTab).open()} tabIndex={0}>
          <Row.Icon icon="forward" />
          <Row.Title>{i18n('Drive.TransferPreferences')}</Row.Title>
        </Row>
      </Section>
    </DownloadImportSection>
  );
}
