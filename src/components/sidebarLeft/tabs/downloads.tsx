import createTransferOptions from '@components/sidebarLeft/tabs/transferOptions';
import {createSignal, onCleanup, Show} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import {InputFieldTsx} from '@components/inputFieldTsx';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {i18n, type LangPackKey} from '@lib/langPack';
import {downloadModeKey, offerParallelDownload} from '@lib/files/downloadMode';
import {driveSettingsFor} from '@lib/files/driveSettings';
import {desktopDirectory, chooseFolder, downloadOptionDefaults, desktopDownloads, type DownloadPaths, pickDirectory} from '@lib/files/downloadPreferences';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';

export default function Downloads() {
  const {toastNew} = useHotReloadGuard();
  const {user, prefs, update, failed, Option, Setting} = createTransferOptions('download');
  const settings = driveSettingsFor(user);
  const [shared, setShared] = createSignal(settings.loadSettings());
  onCleanup(settings.subscribe(setShared));
  const [enabled, setEnabled] = createSignal(offerParallelDownload(user));
  const [paths, setPaths] = createSignal<DownloadPaths>();
  desktopDownloads?.paths().then(setPaths, failed);

  function toggle(value: boolean) {
    try {
      localStorage.setItem(downloadModeKey(user), value ? '1' : '0');
      setEnabled(value);
    } catch{
      failed();
    }
  }

  async function choose(key: 'destination' | 'cache') {
    try {
      if(key === 'destination' && desktopDownloads?.folder) await desktopDirectory(user, true);
      else update(await chooseFolder(key));
    } catch(error) {
      if(!(error instanceof DOMException) || error.name !== 'AbortError') toastNew({langPackKey: 'Downloads.Permission'});
    }
  }

  function Folder(props: {name: keyof DownloadPaths, title: LangPackKey, fallback: LangPackKey}) {
    const path = () => {
      if(props.name === 'destination' && desktopDownloads?.folder) return shared().downloadDir || paths()?.destination;
      if(props.name === 'cache' && prefs().cachePath && !prefs().cache) {
        const suffix = document.documentElement.lang.startsWith('zh') ? '请重新选择以授权' : 'Select again to grant access';
        return prefs().cachePath + ' · ' + suffix;
      }
      const handle = prefs()[props.name];
      return handle ? prefs()[`${props.name}Path`] || handle.name : paths()?.[props.name];
    };
    return (
      <Row disabled={!pickDirectory && !(props.name === 'destination' && desktopDownloads?.folder)} clickable={() => choose(props.name)}>
        <Row.Title>{i18n(props.title)}</Row.Title>
        <Row.Subtitle>
          <bdi dir="auto" style={{'overflow-wrap': 'anywhere', 'white-space': 'normal'}}>{path() || i18n(props.fallback)}</bdi>
        </Row.Subtitle>
      </Row>
    );
  }

  return (
    <>
      <Section name="Transfers.Download" caption="Downloads.Hint">
        <Row>
          <Row.CheckboxFieldToggle>
            <CheckboxFieldTsx toggle checked={enabled()} onChange={toggle} disabled={!prefs() && !enabled()} />
          </Row.CheckboxFieldToggle>
          <Row.Title>{i18n('Downloads.Enable')}</Row.Title>
        </Row>
      </Section>
      <Show when={prefs()}>
        <Section name="Downloads.Storage" caption={pickDirectory ? 'Downloads.Local' : 'Downloads.Unsupported'}>
          <Folder name="destination" title="Downloads.Directory" fallback="Downloads.Browser" />
          <Show when={desktopDownloads?.folder}>
            <Row>
              <Row.CheckboxFieldToggle>
                <CheckboxFieldTsx toggle checked={shared().useDefaultDownloadDir}
                  onChange={useDefaultDownloadDir => settings.saveSettings({useDefaultDownloadDir})} />
              </Row.CheckboxFieldToggle>
              <Row.Title>{i18n('Drive.SettingsUseDefaultDir')}</Row.Title>
            </Row>
          </Show>
          <Folder name="cache" title="Downloads.Cache" fallback="Downloads.DefaultCache" />
          <Show when={prefs().cachePath || prefs().cache || prefs().destination || desktopDownloads?.folder && shared().downloadDir}>
            <Row clickable={() => {
              if(desktopDownloads?.folder) settings.saveSettings({downloadDir: ''});
              update({destination: undefined, destinationPath: undefined, cache: undefined, cachePath: undefined, cacheId: undefined}, true);
            }}>
              <Row.Title>{i18n('Downloads.ResetFolders')}</Row.Title>
            </Row>
          </Show>
        </Section>
        <Section name="Downloads.PerFile" caption="Downloads.ResumeHint">
          <Setting title="Downloads.Threads" name="threads" />
          <Setting title="Downloads.PartSize" name="partSize" />
          <Option name="resume" title="Downloads.Resume" />
        </Section>
        <Section name="Downloads.Batch" caption="Downloads.BatchHint">
          <Setting title="Downloads.Tasks" name="tasks" />
          <Setting title="Downloads.Delay" name="delay" />
          <Option name="newestFirst" title="Downloads.Newest" />
          <Option name="group" title="Downloads.Group" />
        </Section>
        <Section name="Downloads.Common" caption="Downloads.AdvancedHint">
          <Setting title="Downloads.Pool" name="pool" />
          <Option name="prefix" title="Downloads.Prefix" />
          <Option name="rewrite" title="Downloads.Rewrite" />
          <Show when={desktopDownloads || prefs().destination}>
            <Option name="skipSame" title="Downloads.SkipSame" />
          </Show>
          <div class="input-wrapper">
            <InputFieldTsx
              name="download-extensions"
              label="Downloads.Extensions"
              maxLength={160}
              value={prefs().extensions}
              onRawInput={(extensions) => update({extensions})}
            />
          </div>
          <Option name="exclude" title="Downloads.Exclude" />
        </Section>
        <Section>
          <Row clickable={() => update(downloadOptionDefaults, true)}>
            <Row.Title>{i18n('Downloads.ResetOptions')}</Row.Title>
          </Row>
        </Section>
      </Show>
    </>
  );
}
