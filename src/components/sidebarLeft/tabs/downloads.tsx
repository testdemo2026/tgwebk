import {DownloadImportSection} from '@components/sidebarLeft/tabs/downloadImport';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {createSignal, onCleanup, Show} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import InlineSelect from '@components/sidebarLeft/tabs/passcodeLock/inlineSelect';
import {InputFieldTsx} from '@components/inputFieldTsx';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {i18n, type LangPackKey} from '@lib/langPack';
import {downloadModeKey, offerParallelDownload} from '@lib/files/downloadMode';
import {driveSettingsFor} from '@lib/files/driveSettings';
import {desktopDirectory, chooseFolder, defaults, desktopDownloads, type DownloadPaths, pickDirectory, readPreferences, savePreferences, uploadSettings, tuning, type DownloadPreferences} from '@lib/files/downloadPreferences';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import rootScope from '@lib/rootScope';
import formatBytes from '@helpers/formatBytes';

export default function Downloads() {
  const managers = bindManagersToSession(rootScope.managers);
  const {toastNew} = useHotReloadGuard();
  const user = rootScope.myId;
  const settings = driveSettingsFor(user);
  const [shared, setShared] = createSignal(settings.loadSettings());
  onCleanup(settings.subscribe(setShared));
  const [enabled, setEnabled] = createSignal(offerParallelDownload(user));
  const [prefs, setPrefs] = createSignal<DownloadPreferences>();
  const failed = () => toastNew({langPackKey: 'Error.AnError'});
  const [paths, setPaths] = createSignal<DownloadPaths>();
  desktopDownloads?.paths().then(setPaths, failed);
  readPreferences(user).then(setPrefs, failed);

  function toggle(value: boolean) {
    try {
      localStorage.setItem(downloadModeKey(user), value ? '1' : '0');
      setEnabled(value);
    } catch{
      failed();
    }
  }

  function update(change: Partial<DownloadPreferences>, reset = false) {
    const previous = prefs();
    const next = {...previous, ...change};
    setPrefs(next);
    savePreferences(user, next).then(() => {
      if(prefs() === next) void managers?.apiFileManager?.configureUploads(uploadSettings(next)).catch(failed);
      if(reset) toastNew({langPackKey: 'Downloads.Restored'});
    }).catch(() => {
      if(prefs() === next) setPrefs(previous);
      failed();
    });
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

  function Option(props: {name: 'uploadMedia' | 'fastUpload' | 'resume' | 'skipSame' | 'newestFirst' | 'exclude' | 'group' | 'prefix' | 'rewrite', title: LangPackKey}) {
    return (
      <Row>
        <Row.CheckboxFieldToggle>
          <CheckboxFieldTsx toggle checked={prefs()[props.name]} onChange={(value) => update({[props.name]: value})} />
        </Row.CheckboxFieldToggle>
        <Row.Title>{i18n(props.title)}</Row.Title>
      </Row>
    );
  }

  function Setting(props: {name: keyof typeof tuning, title: LangPackKey}) {
    const [parent, setParent] = createSignal<HTMLElement>();
    const [open, setOpen] = createSignal(false);
    const options = tuning[props.name].map((value) => ({
      value,
      label: () => props.name === 'partSize' ? formatBytes(value) :
        props.name === 'uploadRate' ? value ? value + ' MiB/s' : i18n('Transfers.Unlimited') : String(value)
    }));
    return (
      <Row ref={setParent} clickable={() => setOpen(true)}>
        <Row.Title>{i18n(props.title)}</Row.Title>
        <Row.RightContent>
          <InlineSelect
            value={prefs()[props.name]}
            options={options}
            parent={parent()}
            isOpen={open()}
            onClose={() => setOpen(false)}
            onChange={(value: number) => {
              setOpen(false);
              update({[props.name]: value});
            }}
          />
        </Row.RightContent>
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
          <Show when={prefs().cache || prefs().destination || desktopDownloads?.folder && shared().downloadDir}>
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
        <DownloadImportSection managers={managers} onFolderChange={(destination, destinationPath) =>
          setPrefs(previous => ({...previous, destination, destinationPath}))} />
        <Section name="Transfers.Upload" caption="Transfers.MediaHint">
          <Option name="uploadMedia" title="Transfers.Media" />
          <Option name="fastUpload" title="Transfers.Fast" />
          <Show when={prefs().fastUpload}>
            <Setting title="Transfers.Files" name="uploadFiles" />
            <Setting title="Transfers.Threads" name="uploadThreads" />
            <Setting title="Transfers.Pool" name="uploadPool" />
          </Show>
          <Setting title="Transfers.Rate" name="uploadRate" />
          <Setting title="Transfers.Retries" name="uploadRetries" />
        </Section>
        <Section>
          <Row clickable={() => update(defaults, true)}>
            <Row.Title>{i18n('Downloads.ResetOptions')}</Row.Title>
          </Row>
        </Section>
      </Show>
    </>
  );
}
