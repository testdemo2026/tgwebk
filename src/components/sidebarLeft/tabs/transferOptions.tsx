import {createSignal} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import InlineSelect from '@components/sidebarLeft/tabs/passcodeLock/inlineSelect';
import Row from '@components/rowTsx';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {readPreferences, savePreferences, tuning, uploadSettings, type DownloadPreferences} from '@lib/files/downloadPreferences';
import {i18n, type LangPackKey} from '@lib/langPack';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import rootScope from '@lib/rootScope';
import formatBytes from '@helpers/formatBytes';

export function Choice<T extends boolean | string>(props: {
  title: LangPackKey, options: {value: T, label: () => HTMLElement}[], selected: T, change: (value: T) => void
}) {
  const [parent, setParent] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);
  return <Row ref={setParent} clickable={() => setOpen(true)} tabIndex={0}>
    <Row.Title>{i18n(props.title)}</Row.Title>
    <Row.RightContent>
      <InlineSelect
        parent={parent()} isOpen={open()} onClose={() => setOpen(false)}
        value={props.selected}
        options={props.options}
        onChange={(value: T) => {
          setOpen(false);
          props.change(value);
        }}
      />
    </Row.RightContent>
  </Row>;
}

export function ToggleRow(props: {
  title: LangPackKey,
  checked: boolean,
  onChange: (checked: boolean) => void
}) {
  return (
    <Row>
      <Row.CheckboxFieldToggle>
        <CheckboxFieldTsx toggle checked={props.checked} onChange={props.onChange} />
      </Row.CheckboxFieldToggle>
      <Row.Title>{i18n(props.title)}</Row.Title>
    </Row>
  );
}

export default function createTransferOptions(direction: 'upload' | 'download') {
  const user = rootScope.myId;
  const managers = direction === 'upload' && bindManagersToSession(rootScope.managers);
  const {toastNew} = useHotReloadGuard();
  const [prefs, setPrefs] = createSignal<DownloadPreferences>();
  const failed = () => toastNew({langPackKey: 'Error.AnError'});
  readPreferences(user).then(setPrefs, failed);

  function update(change: Partial<DownloadPreferences>, reset = false) {
    const previous = prefs();
    const next = {...previous, ...change};
    setPrefs(next);
    savePreferences(user, next).then(() => {
      if(managers && prefs() === next) void managers.apiFileManager?.configureUploads(uploadSettings(next)).catch(failed);
      if(reset) toastNew({langPackKey: 'Downloads.Restored'});
    }).catch(() => {
      if(prefs() === next) setPrefs(previous);
      failed();
    });
  }

  function Option(props: {name: 'uploadCaption' | 'uploadPoster' | 'uploadMedia' | 'fastUpload' | 'resume' | 'skipSame' | 'newestFirst' | 'exclude' | 'group' | 'prefix' | 'rewrite', title: LangPackKey}) {
    return <ToggleRow title={props.title} checked={prefs()[props.name]} onChange={value => update({[props.name]: value})} />;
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

  return {user, prefs, update, failed, Option, Setting};
}
