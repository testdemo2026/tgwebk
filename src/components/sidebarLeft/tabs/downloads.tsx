import {createSignal, Show} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import InlineSelect from '@components/sidebarLeft/tabs/passcodeLock/inlineSelect';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {i18n, type LangPackKey} from '@lib/langPack';
import {downloadModeKey, offerParallelDownload} from '@lib/files/downloadMode';
import {defaults, pickDirectory, readPreferences, savePreferences, tuning, type DownloadPreferences} from '@lib/files/downloadPreferences';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import rootScope from '@lib/rootScope';
import formatBytes from '@helpers/formatBytes';

export default function Downloads() {
  const {toastNew} = useHotReloadGuard();
  const user = rootScope.myId;
  const [enabled, setEnabled] = createSignal(offerParallelDownload(user));
  const [prefs, setPrefs] = createSignal<DownloadPreferences>();
  const failed = () => toastNew({langPackKey: 'Error.AnError'});
  readPreferences(user).then(setPrefs, failed);

  function toggle(value: boolean) {
    try {
      localStorage.setItem(downloadModeKey(user), value ? '1' : '0');
      setEnabled(value);
    } catch{
      failed();
    }
  }

  function update(change: Partial<DownloadPreferences>) {
    const previous = prefs();
    const next = {...previous, ...change};
    setPrefs(next);
    savePreferences(user, next).catch(() => {
      if(prefs() === next) setPrefs(previous);
      failed();
    });
  }

  async function choose(key: 'destination' | 'cache') {
    try {
      const handle = await pickDirectory({mode: 'readwrite', id: key});
      update(key === 'cache' ? {cache: handle, cacheId: crypto.randomUUID()} : {destination: handle});
    } catch(error) {
      if(!(error instanceof DOMException) || error.name !== 'AbortError') toastNew({langPackKey: 'Downloads.Permission'});
    }
  }

  function Setting(props: {name: keyof typeof tuning, title: LangPackKey}) {
    const [parent, setParent] = createSignal<HTMLElement>();
    const [open, setOpen] = createSignal(false);
    const options = tuning[props.name].map((value) => ({
      value,
      label: () => props.name === 'partSize' ? formatBytes(value) : String(value)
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
      <Section caption="Downloads.Hint">
        <Row>
          <Row.CheckboxFieldToggle>
            <CheckboxFieldTsx toggle checked={enabled()} onChange={toggle} disabled={!prefs() && !enabled()} />
          </Row.CheckboxFieldToggle>
          <Row.Title>{i18n('Downloads.Enable')}</Row.Title>
        </Row>
      </Section>
      <Show when={prefs()}>
        <Section name="Downloads.Storage" caption={pickDirectory ? 'Downloads.Local' : 'Downloads.Unsupported'}>
          <Row disabled={!pickDirectory} clickable={() => choose('destination')}>
            <Row.Title>{i18n('Downloads.Directory')}</Row.Title>
            <Row.Subtitle><bdi>{prefs().destination?.name || i18n('Downloads.Browser')}</bdi></Row.Subtitle>
          </Row>
          <Row disabled={!pickDirectory} clickable={() => choose('cache')}>
            <Row.Title>{i18n('Downloads.Cache')}</Row.Title>
            <Row.Subtitle><bdi>{prefs().cache?.name || i18n('Downloads.DefaultCache')}</bdi></Row.Subtitle>
          </Row>
          <Show when={prefs().cache || prefs().destination}>
            <Row clickable={() => update({destination: undefined, cache: undefined, cacheId: undefined})}>
              <Row.Title>{i18n('Downloads.ResetFolders')}</Row.Title>
            </Row>
          </Show>
        </Section>
        <Section name="Downloads.Advanced" caption="Downloads.AdvancedHint">
          <Setting title="Downloads.Threads" name="threads" />
          <Setting title="Downloads.Tasks" name="tasks" />
          <Setting title="Downloads.PartSize" name="partSize" />
          <Row clickable={() => update(defaults)}>
            <Row.Title>{i18n('Reset')}</Row.Title>
          </Row>
        </Section>
      </Show>
    </>
  );
}
