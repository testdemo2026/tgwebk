import {createSignal, Show} from 'solid-js';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {Choice, ToggleRow} from '@components/sidebarLeft/tabs/transferOptions';
import {exportDestination, exportSettingsFor, importSettingsFor, exportDefaults, importDefaults, ytDlpDefaults, ytDlpSettingsFor, type ImportOptions, type ExportTarget} from '@lib/files/exportSettings';
import {supportsYtDlpTransfer} from '@lib/tools/ytdlp';
import {preferUploadMedia} from '@lib/files/downloadMode';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {i18n, type LangPackKey} from '@lib/langPack';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import rootScope from '@lib/rootScope';

function binary(first: LangPackKey, second: LangPackKey) {
  return [{value: false, label: () => i18n(first)}, {value: true, label: () => i18n(second)}];
}

export default function DriveTransferSettings() {
  const user = rootScope.myId;
  const session = getAccountSession();
  const {toastNew} = useHotReloadGuard();
  const imports = importSettingsFor(user);
  const exports = exportSettingsFor(user);
  const destination = exportDestination(user);
  const ytDlp = ytDlpSettingsFor(user);
  const [methods, setMethods] = createSignal(ytDlp.read());
  const [settings, setSettings] = createSignal(imports.read());
  const [options, setOptions] = createSignal(exports.read());
  const [target, setTarget] = createSignal(destination.read());
  const [picking, setPicking] = createSignal(false);
  const saveSettings = (patch: Partial<ImportOptions>) => setSettings(imports.update(patch));
  const update = (patch: Partial<typeof exportDefaults>) => setOptions(exports.update(patch));

  function saveTarget(next?: ExportTarget) {
    if(isSessionLeaving(session)) return;
    destination.save(next);
    setTarget(next);
  }

  async function choose() {
    if(picking()) return;
    setPicking(true);
    try {
      const {pickExportTarget} = await import('@components/driveToTelegram');
      const video = await preferUploadMedia(user);
      if(isSessionLeaving(session)) return;
      const next = await pickExportTarget(document, video);
      if(next) saveTarget(next);
    } catch{
      if(!isSessionLeaving(session)) toastNew({langPackKey: 'Error.AnError'});
    } finally {
      setPicking(false);
    }
  }

  return <>
    <Section name="Drive.ToCloud" caption="Drive.TelegramHint">
      <Choice title="Drive.TelegramMode" options={binary('Drive.TelegramNormal', 'Drive.TelegramStream')}
        selected={settings().telegramStream} change={telegramStream => saveSettings({telegramStream})} />
      <ToggleRow title="Drive.TelegramConfirm" checked={settings().telegramConfirm} onChange={telegramConfirm => saveSettings({telegramConfirm})} />
      <ToggleRow title="Drive.TelegramNotify" checked={settings().telegramNotify} onChange={telegramNotify => saveSettings({telegramNotify})} />
      <ToggleRow title="Drive.TelegramDedup" checked={settings().telegramDedup} onChange={telegramDedup => saveSettings({telegramDedup})} />
      <ToggleRow title="Drive.TelegramByChat" checked={settings().telegramByChat} onChange={telegramByChat => saveSettings({telegramByChat})} />
      <ToggleRow title="Drive.TelegramByType" checked={settings().telegramByType} onChange={telegramByType => saveSettings({telegramByType})} />
      <ToggleRow title="Drive.KeepCache" checked={settings().telegramKeepCache} onChange={telegramKeepCache => saveSettings({telegramKeepCache})} />
    </Section>
    <Section name="Drive.ToTelegram" caption="Drive.ExportHint">
      <Row clickable={choose} disabled={picking()} tabIndex={0}>
        <Row.Title>{i18n('Drive.DefaultTarget')}</Row.Title>
        <Row.Subtitle><bdi>{target()?.title || i18n('Drive.AskTarget')}</bdi></Row.Subtitle>
      </Row>
      <Show when={target()}>
        <Row clickable={() => saveTarget()} disabled={picking()} color="primary" tabIndex={0}>
          <Row.Title>{i18n('Drive.ClearTarget')}</Row.Title>
        </Row>
      </Show>
      <Choice title="Drive.ExportMode" options={binary('Drive.TelegramNormal', 'Drive.TelegramStream')}
        selected={options().stream} change={stream => update({stream})} />
      <ToggleRow title="Drive.ExportDedup" checked={!options().force} onChange={dedup => update({force: !dedup})} />
      <ToggleRow title="Drive.KeepCache" checked={options().keepCache} onChange={keepCache => update({keepCache})} />
    </Section>
    <Show when={supportsYtDlpTransfer()}>
      <Section name="Tools.YtDlp" caption="Tools.YtDlpTransferHint">
        <Choice title="Tools.YtDlpToTelegram" options={binary('Drive.TelegramNormal', 'Drive.TelegramStream')}
          selected={methods().telegram} change={telegram => setMethods(ytDlp.update({telegram}))} />
        <Choice title="Tools.YtDlpToDrive" options={binary('Drive.TelegramNormal', 'Drive.TelegramStream')}
          selected={methods().drive} change={drive => setMethods(ytDlp.update({drive}))} />
      </Section>
    </Show>
    <Section>
      <Row clickable={() => {
        if(isSessionLeaving(session)) return;
        saveSettings(importDefaults);
        update(exportDefaults);
        if(supportsYtDlpTransfer()) setMethods(ytDlp.update(ytDlpDefaults));
        saveTarget();
        toastNew({langPackKey: 'Downloads.Restored'});
      }}>
        <Row.Title>{i18n('Transfers.ResetTransfer')}</Row.Title>
      </Row>
    </Section>
  </>;
}
