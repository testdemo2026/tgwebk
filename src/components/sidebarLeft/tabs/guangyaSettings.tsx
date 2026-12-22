import {createSignal, For, onMount, Show} from 'solid-js';
import {transferDestination} from '@components/telegramTransfers';
import {transferCommands} from '@lib/files/transferRunner';
import {ToggleRow} from '@components/sidebarLeft/tabs/transferOptions';
import RadioFieldTsx from '@components/radioFieldTsx';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {IconTsx} from '@components/iconTsx';
import RippleElement from '@components/rippleElement';
import {WebkDropdown} from '@components/sidebarLeft/tabs/guangyaTraffic';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
import {I18n, i18n, type LangPackKey} from '@lib/langPack';
import {driveClient, type DriveItem} from '@lib/files/guangya';
import type {DriveProxyMode, DriveProxyProtocol, DriveSettings} from '@lib/files/driveSettings';
export type DriveSettingsTab = 'general' | 'transfer' | 'telegram';

const TASK_COUNT_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10].map((count) => ({
  value: String(count),
  label: String(count)
}));

const BUFFER_SIZE_OPTIONS = [64, 128, 256, 512, 1024].map((size) => ({
  value: String(size),
  label: `${size} MB`
}));

const PROXY_PROTOCOL_OPTIONS: readonly {value: DriveProxyProtocol, label: string}[] = [
  {value: 'http', label: 'HTTP'},
  {value: 'https', label: 'HTTPS'},
  {value: 'socks5', label: 'SOCKS5'}
];

export function DriveProxySettings() {
  const client = driveClient(() => true);
  const [settings, setSettings] = createSignal(client.loadSettings());
  const [draft, setDraft] = createSignal<Partial<DriveSettings>>();
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const valid = () => {
    const {proxyMode, proxyHost, proxyPort} = settings();
    return proxyMode !== 'custom' || (!!proxyHost.trim() && !/[\s/@?#\\;,]/.test(proxyHost.trim()) &&
      Number.isInteger(proxyPort) && proxyPort >= 1 && proxyPort <= 65535);
  };

  function update(patch: Partial<DriveSettings>) {
    setSettings({...settings(), ...patch});
    setDraft({...draft(), ...patch});
    setFailed(false);
  }

  async function save() {
    const patch = draft();
    if(!patch || !valid() || saving()) return;
    setSaving(true);
    setFailed(false);
    try {
      const config = {...client.loadSettings(), ...patch};
      if(client.persistent) await client.call({op: 'setTransferConfig', config});
      const saved = client.saveSettings(patch);
      if(draft() === patch) {
        setSettings(saved);
        setDraft(undefined);
      }
    } catch{
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const proxyModeOptions = (): readonly {value: DriveProxyMode, label: HTMLElement}[] => [
    {value: 'direct', label: i18n('Drive.SettingsProxyDirect')},
    {value: 'system', label: i18n('Drive.SettingsProxySystem')},
    {value: 'custom', label: i18n('Drive.SettingsProxyCustom')}
  ];
  const proxyHintKey = (): LangPackKey =>
    settings().proxyMode === 'system' ? 'Drive.SettingsProxyHintSystem' :
      settings().proxyMode === 'custom' ? 'Drive.SettingsProxyHintCustom' :
        'Drive.SettingsProxyHintDirect';

  return (
    <Section name="Drive.SettingsProxyGroup" caption={proxyHintKey()} class={driveStyles.cloudSettingsSection}>
      <Row class={driveStyles.settingsControlRow}>
        <Row.Title>{i18n('Drive.SettingsProxyMode')}</Row.Title>
        <Row.RightContent>
          <WebkDropdown
            class={driveStyles.settingsDropdownWide}
            ariaLabel={I18n.format('Drive.SettingsProxyMode', true)}
            value={settings().proxyMode}
            options={proxyModeOptions()}
            onChange={(proxyMode) => update({proxyMode})}
          />
        </Row.RightContent>
      </Row>
      <Show when={settings().proxyMode === 'custom'}>
        <Row class={driveStyles.settingsControlRow}>
          <Row.Title>{i18n('Drive.SettingsProxyProtocol')}</Row.Title>
          <Row.RightContent>
            <WebkDropdown
              class={driveStyles.settingsDropdown}
              ariaLabel={I18n.format('Drive.SettingsProxyProtocol', true)}
              value={settings().proxyProtocol}
              options={PROXY_PROTOCOL_OPTIONS}
              onChange={(proxyProtocol) => update({proxyProtocol})}
            />
          </Row.RightContent>
        </Row>
        <div class={driveStyles.settingsRow}>
          <span class={driveStyles.settingsRowTitle}>{i18n('Drive.SettingsProxyServer')}</span>
          <div class={driveStyles.settingsProxyFields}>
            <input
              type="text"
              class={driveStyles.settingsFieldInput}
              aria-label={I18n.format('Drive.SettingsProxyServer', true)}
              placeholder={I18n.format('Drive.SettingsProxyHostPlaceholder', true)}
              value={settings().proxyHost}
              onInput={(event) => update({proxyHost: event.currentTarget.value})}
            />
            <input
              type="number"
              min="1"
              max="65535"
              step="1"
              inputMode="numeric"
              class={`${driveStyles.settingsFieldInput} ${driveStyles.settingsPortInput}`}
              aria-label={I18n.format('Drive.SettingsProxyPortPlaceholder', true)}
              placeholder={I18n.format('Drive.SettingsProxyPortPlaceholder', true)}
              value={settings().proxyPort > 0 ? settings().proxyPort : ''}
              onInput={(event) => update({proxyPort: event.currentTarget.valueAsNumber})}
            />
          </div>
        </div>
        <div class={driveStyles.settingsRow}>
          <span class={driveStyles.settingsRowTitle}>{i18n('Drive.SettingsProxyAuth')}</span>
          <div class={driveStyles.settingsProxyFields}>
            <input
              type="text"
              class={driveStyles.settingsFieldInput}
              aria-label={I18n.format('Drive.SettingsProxyUsernamePlaceholder', true)}
              placeholder={I18n.format('Drive.SettingsProxyUsernamePlaceholder', true)}
              value={settings().proxyUsername}
              onInput={(event) => update({proxyUsername: event.currentTarget.value})}
            />
            <input
              type="password"
              class={driveStyles.settingsFieldInput}
              aria-label={I18n.format('Drive.SettingsProxyPasswordPlaceholder', true)}
              placeholder={I18n.format('Drive.SettingsProxyPasswordPlaceholder', true)}
              value={settings().proxyPassword}
              onInput={(event) => update({proxyPassword: event.currentTarget.value})}
            />
          </div>
        </div>
      </Show>
      <div class={driveStyles.settingsRow}>
        <RippleElement component="button" type="button" class="btn-primary btn-color-primary btn-control-small"
          disabled={!draft() || !valid() || saving()} onClick={save}>
          {i18n('Save')}
        </RippleElement>
      </div>
      <Show when={failed()}><div role="alert">{i18n('Drive.Failed')}</div></Show>
    </Section>
  );
}

export type PickTelegramDirectory = (path: DriveItem[], save: (path: DriveItem[]) => Promise<void>) => void;

function TelegramDirectory(props: {pick: PickTelegramDirectory}) {
  const [destination, setDestination] = createSignal<Awaited<ReturnType<typeof transferDestination>>>();
  const [error, setError] = createSignal(false);
  const load = () => {
    setError(false);
    void transferDestination(transferCommands()).then(setDestination).catch(() => setError(true));
  };
  onMount(load);
  const label = () => destination() ? ['我的云盘', ...(destination().path?.map(item => item.name) || ['Telegram'])].join(' / ') :
    error() ? '目录读取失败' : '…';
  function change() {
    const saved = destination();
    props.pick(saved.path || [], async path => {
      const current = await transferDestination(transferCommands());
      if(current.key !== saved.key) throw new Error('AccountChanged');
      const folders = path.map(({id, name}) => ({id, name}));
      localStorage.setItem(saved.key, JSON.stringify(folders));
      setDestination({...saved, path: folders});
    });
  }
  return <Row class={driveStyles.settingsControlRow}>
    <Row.Title>{i18n('Drive.TelegramFolder')}</Row.Title>
    <Row.Subtitle><span class={driveStyles.settingsRowDesc} title={label()}>{label()}</span></Row.Subtitle>
    <Row.RightContent>
      <RippleElement component="button" type="button" class={driveStyles.viewSelectBtn}
        disabled={!destination() && !error()} onClick={() => error() ? load() : change()}>
        {error() ? '重试' : i18n('Drive.SettingsChange')}
      </RippleElement>
    </Row.RightContent>
  </Row>;
}

export function DriveSettingsView(props: {
  onChooseTelegramDir: PickTelegramDirectory,
  settings: DriveSettings,
  defaultDownloadDir?: string,
  desktop: boolean,
  onUpdate: (patch: Partial<DriveSettings>) => void,
  onChooseDownloadDir?: () => void
}) {
  const [tab, setTab] = createSignal<DriveSettingsTab>('general');

  const displayDownloadDir = () => props.settings.downloadDir || props.defaultDownloadDir || I18n.format('Drive.SettingsBrowserDefaultDir', true);
  return (
    <div class={driveStyles.transfers}>
      <aside role="tablist" aria-orientation="vertical">
        <RippleElement
          component="button"
          type="button"
          role="tab"
          aria-selected={tab() === 'general'}
          classList={{[driveStyles.activeTab]: tab() === 'general'}}
          onClick={() => setTab('general')}>
          <IconTsx icon="settings" />
          <span>{i18n('Drive.SettingsGeneral')}</span>
        </RippleElement>
        <RippleElement
          component="button"
          type="button"
          role="tab"
          aria-selected={tab() === 'transfer'}
          classList={{[driveStyles.activeTab]: tab() === 'transfer'}}
          onClick={() => setTab('transfer')}>
          <svg class={driveStyles.glyph} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 16V8l-2 2m6-2v8l2-2" />
          </svg>
          <span>{i18n('Drive.SettingsTransfer')}</span>
        </RippleElement>
        <Show when={props.desktop}>
          <RippleElement component="button" type="button" role="tab" aria-selected={tab() === 'telegram'}
            classList={{[driveStyles.activeTab]: tab() === 'telegram'}} onClick={() => setTab('telegram')}>
            <IconTsx icon="send2" />
            <span>{i18n('Drive.TelegramSettings')}</span>
          </RippleElement>
        </Show>
      </aside>
      <div class={`${driveStyles.transferBody} ${driveStyles.settingsBody}`} role="tabpanel">
        <div class={driveStyles.settingsInner}>
          <Show when={tab() === 'general'}>
            <h2 class={driveStyles.settingsHeading}>{i18n('Drive.SettingsGeneral')}</h2>
            <Section name="Drive.SettingsPermissions" class={driveStyles.settingsSection}>
              <ToggleRow
                title="Drive.AutoDetectMagnet"
                checked={props.settings.autoDetectMagnet}
                onChange={(autoDetectMagnet) => props.onUpdate({autoDetectMagnet})}
              />
              <ToggleRow
                title="Drive.AutoDetectShare"
                checked={props.settings.autoDetectShare}
                onChange={(autoDetectShare) => props.onUpdate({autoDetectShare})}
              />
            </Section>
          </Show>
          <Show when={tab() === 'telegram'}>
            <h2 class={driveStyles.settingsHeading}>{i18n('Drive.TelegramSettings')}</h2>
            <Section name="Drive.TelegramLocation" class={driveStyles.settingsSection}>
              <TelegramDirectory pick={props.onChooseTelegramDir} />
            </Section>
          </Show>
          <Show when={tab() === 'transfer'}>
            <h2 class={driveStyles.settingsHeading}>{i18n('Drive.SettingsTransfer')}</h2>
            <Section name="Drive.SettingsDownloadGroup" class={driveStyles.settingsSection}>
              <Row class={driveStyles.settingsControlRow}>
                <Row.Title>{i18n('Drive.SettingsDownloadDir')}</Row.Title>
                <Row.Subtitle>
                  <span class={driveStyles.settingsRowDesc} title={displayDownloadDir()}>{displayDownloadDir()}</span>
                </Row.Subtitle>
                <Row.RightContent>
                  <RippleElement
                    component="button"
                    type="button"
                    class={driveStyles.viewSelectBtn}
                    disabled={!props.onChooseDownloadDir}
                    onClick={props.onChooseDownloadDir}>
                    <span>{i18n('Drive.SettingsChange')}</span>
                  </RippleElement>
                </Row.RightContent>
              </Row>
              <ToggleRow
                title="Drive.SettingsUseDefaultDir"
                checked={props.settings.useDefaultDownloadDir}
                onChange={(useDefaultDownloadDir) => props.onUpdate({useDefaultDownloadDir})}
              />
            </Section>
            <Section name="Drive.SettingsTaskCountGroup" class={driveStyles.settingsSection}>
              <Row class={driveStyles.settingsControlRow}>
                <Row.Title>{i18n('Drive.SettingsMaxUploads')}</Row.Title>
                <Row.RightContent>
                  <WebkDropdown
                    class={driveStyles.settingsDropdown}
                    ariaLabel={I18n.format('Drive.SettingsMaxUploads', true)}
                    value={String(props.settings.maxUploadTasks)}
                    options={TASK_COUNT_OPTIONS}
                    onChange={(value) => props.onUpdate({maxUploadTasks: Number(value)})}
                  />
                </Row.RightContent>
              </Row>
              <Row class={driveStyles.settingsControlRow}>
                <Row.Title>{i18n('Drive.SettingsMaxDownloads')}</Row.Title>
                <Row.RightContent>
                  <WebkDropdown
                    class={driveStyles.settingsDropdown}
                    ariaLabel={I18n.format('Drive.SettingsMaxDownloads', true)}
                    value={String(props.settings.maxDownloadTasks)}
                    options={TASK_COUNT_OPTIONS}
                    onChange={(value) => props.onUpdate({maxDownloadTasks: Number(value)})}
                  />
                </Row.RightContent>
              </Row>
            </Section>
            <Section name="Drive.SettingsSpeedGroup" class={driveStyles.settingsSection}>
              <For each={['download', 'upload'] as const}>{direction => {
                const enabled = direction === 'download' ? 'downloadSpeedLimitEnabled' : 'uploadSpeedLimitEnabled';
                const limit = direction === 'download' ? 'downloadSpeedLimitKBps' : 'uploadSpeedLimitKBps';
                return (
                  <div class={driveStyles.settingsRow}>
                    <span class={driveStyles.settingsRowTitle}>{i18n(direction === 'download' ? 'Drive.SettingsSpeedDownload' : 'Drive.TransferUpload')}</span>
                    <div class={driveStyles.settingsSpeed}>
                      <label class={driveStyles.settingsRadio}>
                        <RadioFieldTsx
                          name={'drive-' + direction + '-speed'}
                          value="unlimited"
                          checked={!props.settings[enabled]}
                          onChange={(checked) => checked && props.onUpdate({[enabled]: false})}
                        />
                        <span>{i18n('Drive.SettingsSpeedUnlimited')}</span>
                      </label>
                      <label class={driveStyles.settingsRadio}>
                        <RadioFieldTsx
                          name={'drive-' + direction + '-speed'}
                          value="limited"
                          checked={props.settings[enabled]}
                          onChange={(checked) => checked && props.onUpdate({[enabled]: true})}
                        />
                        <span>{i18n('Drive.SettingsSpeedLimitTo')}</span>
                      </label>
                      <div class={driveStyles.settingsSpeedInput} classList={{[driveStyles.settingsSpeedInputDisabled]: !props.settings[enabled]}}>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          inputMode="numeric"
                          disabled={!props.settings[enabled]}
                          placeholder={I18n.format('Drive.SettingsSpeedPlaceholder', true)}
                          value={props.settings[limit] > 0 ? props.settings[limit] : ''}
                          onInput={(event) => {
                            const raw = event.currentTarget.value.replace(/[^\d]/g, '');
                            props.onUpdate({[limit]: raw ? Number(raw) : 0});
                          }}
                        />
                        <span>KB/s</span>
                      </div>
                    </div>
                  </div>
                );
              }}</For>
            </Section>
            <Section name="Drive.SettingsOtherGroup" class={driveStyles.settingsSection}>
              <Row class={driveStyles.settingsControlRow}>
                <Row.Title>{i18n('Drive.SettingsMemoryBuffer')}</Row.Title>
                <Row.RightContent>
                  <WebkDropdown
                    class={driveStyles.settingsDropdown}
                    dropUp
                    ariaLabel={I18n.format('Drive.SettingsMemoryBuffer', true)}
                    value={String(props.settings.downloadBufferMB)}
                    options={BUFFER_SIZE_OPTIONS}
                    onChange={(value) => props.onUpdate({downloadBufferMB: Number(value)})}
                  />
                </Row.RightContent>
              </Row>
              <ToggleRow
                title="Drive.SettingsPreventSleep"
                checked={props.settings.preventSleepDuringTransfer}
                onChange={(preventSleepDuringTransfer) => props.onUpdate({preventSleepDuringTransfer})}
              />
            </Section>
          </Show>
        </div>
      </div>
    </div>
  );
}
