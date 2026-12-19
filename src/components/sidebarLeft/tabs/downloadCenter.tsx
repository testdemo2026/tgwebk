import {batch, createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import type {AppManagers} from '@lib/managers';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {ButtonMenuToggleTsx} from '@components/buttonMenuToggleTsx';
import {IconTsx} from '@components/iconTsx';
import {TransferLine} from '@components/transferLine';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
import Section from '@components/section';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import Row from '@components/rowTsx';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {cancelDownloads, downloads, forgetDownloads, loadDownloads, totalDownloadSpeed, type DownloadTask} from '@lib/files/activeDownloads';
import {desktopDirectory, desktopDownloads, readPreferences, requestAccess} from '@lib/files/downloadPreferences';
import appDownloadManager from '@lib/appDownloadManager';
import {getMediaFromMessageOrRich} from '@appManagers/utils/messages/getMediaFromMessage';
import canSaveMessageMedia from '@appManagers/utils/messages/canSaveMessageMedia';
import rootScope from '@lib/rootScope';
import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import formatBytes from '@helpers/formatBytes';
import toHHMMSS from '@helpers/string/toHHMMSS';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';
import DownloadImport from '@components/sidebarLeft/tabs/downloadImport';

const labels = {
  waiting: 'Downloads.Queued', active: 'Downloads.Active', paused: 'Downloads.Paused',
  failed: 'Downloads.Failed', completed: 'Downloads.Completed'
} as const;

function Control(props: {icon: Icon, label: LangPackKey, run: () => void, bulk?: boolean}) {
  const label = () => I18n.format(props.label, true);
  return (
    <button type="button" class={props.bulk ? styles.bulk : styles.control} title={label()} aria-label={label()}
      data-danger={props.icon === 'close' || props.icon === 'delete'} onClick={() => props.run()}>
      <IconTsx icon={props.icon} />
      <Show when={props.bulk}>{i18n(props.label)}</Show>
    </button>
  );
}

export default function DownloadCenter() {
  const [tab] = useSuperTab();
  const {tabs} = useHotReloadGuard();
  const [manifest, setManifest] = createSignal<File>();
  const [invalid, setInvalid] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  let input: HTMLInputElement;

  function accept(files: FileList) {
    if(files?.length !== 1 || !/\.json$/i.test(files[0].name)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setManifest(files[0]);
  }

  return (
    <Section>
      <Show when={!manifest()}>
        <div class={styles.drop} data-download-drop="" data-dragging={dragging()}
          on:dragenter={(e) => e.stopPropagation()}
          on:dragover={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            setDragging(true);
          }}
          on:dragleave={(e) => {
            e.stopPropagation();
            if(!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
          }}
          on:drop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
            accept(e.dataTransfer.files);
          }}
        >
          <input hidden ref={input} type="file" accept=".json" onChange={() => {
            if(input.files?.length) accept(input.files);
            input.value = '';
          }} />
          <Row clickable={() => input.click()} tabIndex={0}>
            <Row.Icon icon="document" />
            <Row.Title>{i18n('Downloads.Import')}</Row.Title>
            <Row.Subtitle>{i18n('Downloads.Drop')}</Row.Subtitle>
          </Row>
        </div>
        <Show when={invalid()}>
          <div class={styles.entry} role="alert">{i18n('Downloads.InvalidDrop')}</div>
        </Show>
        <Row clickable={() => tab.slider.createTab(tabs.AppDownloadsTab).open()}>
          <Row.Icon icon="folder_download" />
          <Row.Title>{i18n('Downloads.Settings')}</Row.Title>
        </Row>
      </Show>
      <Show when={manifest()} keyed>
        {(file) => <DownloadImport managers={tab.managers} file={file} close={() => setManifest(undefined)} />}
      </Show>
    </Section>
  );
}

export function DownloadList(props: {managers: AppManagers, close: () => void, onSpeed?: (speed: number) => void}) {
  const {toastNew, appImManager, showPeerPopup} = useHotReloadGuard();
  const user = rootScope.myId;
  const session = getAccountSession();
  void loadDownloads(user);
  const all = createMemo(() => downloads(user));
  const active = createMemo(() => all().filter((task) => task.phase() === 'active'));
  const waiting = createMemo(() => all().filter((task) => task.phase() !== 'active' && task.phase() !== 'completed'));
  const completed = createMemo(() => all().filter((task) => task.phase() === 'completed').reverse());
  const [now, setNow] = createSignal(performance.now());
  const [selected, setSelected] = createSignal(new Set<DownloadTask>());
  const unfinished = createMemo(() => all().filter((task) => task.phase() !== 'completed'));
  const filters = [
    {key: 'all', label: 'Drive.Everything'},
    {key: 'active', label: 'Downloads.ActiveTab'},
    {key: 'waiting', label: 'Downloads.Queued'},
    {key: 'paused', label: 'Downloads.Paused'},
    {key: 'failed', label: 'Downloads.FailedTab'},
    {key: 'completed', label: 'Downloads.Completed'}
  ] as const;
  const [filter, setFilter] = createSignal<typeof filters[number]['key']>('all');
  const counts = createMemo(() => {
    const result = {all: all().length, active: 0, waiting: 0, paused: 0, failed: 0, completed: 0};
    for(const task of all()) result[task.phase()]++;
    return result;
  });
  const visible = (task: DownloadTask) => filter() === 'all' || task.phase() === filter();
  const scope = createMemo(() => unfinished().filter(visible));
  const retryable = (task: DownloadTask) => !!(task.retry || task.data.source);
  const running = (task: DownloadTask) => task.phase() === 'active' || task.phase() === 'waiting';
  const resumable = (task: DownloadTask) => !running(task) && retryable(task);
  const marked = createMemo(() => scope().filter(task => selected().has(task)));
  createEffect(() => {
    if(marked().length !== selected().size) setSelected(new Set(marked()));
  });
  function cancel(tasks: DownloadTask[]) {
    showPeerPopup('popup-confirmation', {
      titleLangKey: 'Downloads.CancelConfirm',
      descriptionLangKey: 'Downloads.CancelHint',
      descriptionLangArgs: [String(tasks.length)],
      buttons: [{
        langKey: 'Downloads.CancelTask',
        isDanger: true,
        callback: () => {
          if(isSessionLeaving(session)) return;
          batch(() => {
            cancelDownloads(user, tasks);
            setSelected(new Set<DownloadTask>());
          });
        }
      }, {langKey: 'Cancel', isCancel: true}]
    });
  }

  const timer = setInterval(() => setNow(performance.now()), 1000);
  onCleanup(() => clearInterval(timer));

  const resume = async(task: DownloadTask, choose = () => desktopDirectory(user)) => {
    if(isSessionLeaving(session) || !['paused', 'failed'].includes(task.phase())) return;
    if(task.control) return task.control('resume');
    const {source, mediaId, fast, prefix, partSize} = task.data;
    if(!task.retry && !source) return;
    task.set('waiting');
    const valid = () => task.phase() === 'waiting' && !isSessionLeaving(session);
    try {
      if(task.retry) return task.retry();
      const {appMessagesManager, appPeersManager} = props.managers;
      const {peerId, mid, index} = source;
      const prefs = fast ? await readPreferences(user) : undefined;
      if(prefs) {
        await requestAccess(prefs);
        prefs.resume = !!partSize;
        if(partSize) prefs.partSize = partSize;
      }
      if(!valid()) return;
      const [message] = await appMessagesManager.reloadMessages(peerId, [mid], true);
      if(!message || message._ !== 'message' || message.restriction_reason?.length ||
        !canSaveMessageMedia(message, await appPeersManager.noForwards(peerId)) ||
        await appPeersManager.isPeerRestricted(peerId)) throw new Error('Unavailable');
      const media = getMediaFromMessageOrRich(message, index);
      if(!media || String(media.id) !== mediaId) throw new Error('Media changed');
      if(!valid()) return;
      const directory = desktopDownloads?.folder ? await choose() : undefined;
      if(!valid()) return;
      if(desktopDownloads?.folder && !directory) {
        task.set('paused');
        return;
      }
      appDownloadManager.downloadToDisc({media, source, messagePrefix: prefix}, false, Promise.resolve({prefs, directory}), task);
    } catch{
      if(valid()) task.set('failed');
    }
  };

  const resumeBatch = (tasks: DownloadTask[]) => {
    // Restored local jobs need a new permission. In-session retries and
    // cloud transfers keep their existing destination without prompting.
    let selection: Promise<string>;
    const choose = () => selection ??= desktopDirectory(user);
    for(const task of tasks) void resume(task, choose);
  };

  const showFile = async(task: DownloadTask, open: boolean) => {
    const {name, size, directory} = task.data;
    try {
      if(directory && !desktopDownloads?.folder) {
        const prefs = await readPreferences(user);
        if(directory !== prefs.destinationPath) throw new Error('Folder changed');
        await requestAccess({...prefs, cache: undefined});
      }
      if(isSessionLeaving(session)) return;
      if(await desktopDownloads.show(name, size, directory, open)) return;
    } catch{
      // The user may have moved the file or revoked access.
    }
    toastNew({langPackKey: 'Downloads.NotFound'});
  };

  function Entry(entry: {task: DownloadTask}) {
    const task = entry.task;
    const {phase, progress, data} = task;
    const running = () => phase() === 'active';
    const done = () => phase() === 'completed';
    const speed = () => running() && now() - progress().at < 4000 ? progress().speed : 0;
    const percent = () => progress().total ? Math.floor(progress().done * 100 / progress().total) : 0;
    const source = data.source;
    const toggle = (checked: boolean) => {
      const next = new Set(selected());
      if(checked) next.add(task);
      else next.delete(task);
      setSelected(next);
    };
    const jump = () => {
      props.close();
      appImManager.setInnerPeer({peerId: source.peerId, lastMsgId: source.mid});
    };
    const openable = /\.(mp4|mkv|webm|mov|m4v|avi|mp3|m4a|wav|flac|ogg|opus|jpeg|jpg|gif|png|webp)$/i.test(data.name);
    const retryLabel = () => task.control ? phase() === 'failed' ? 'Drive.RetryTask' : 'Downloads.Continue' :
      data.partSize ? 'Downloads.Continue' : 'Downloads.Restart';
    const Stats = () => <>
      <Show when={data.guangyaId}>
        <span class={driveStyles.transferTag} dir="ltr">{'tg->光鸭'}</span>{' '}
      </Show>
      <span class={driveStyles.transferTag} data-fast={data.fast}>{i18n(data.fast ? 'Downloads.Fast' : 'Downloads.Normal')}</span>
      {' · '}
      <Show when={!done()}>{percent()}% · {formatBytes(progress().done)} / </Show>
      {formatBytes(progress().total)}
      <Show when={speed() > 0}>
        {' · '}{i18n('Downloads.Rate', [formatBytes(speed())])}
        <Show when={progress().total > progress().done}>
          {' · '}{i18n('Downloads.Remaining', [toHHMMSS(Math.ceil((progress().total - progress().done) / speed()))])}
        </Show>
      </Show>
    </>;

    return (
      <article class={styles.line} data-selected={selected().has(task)}>
        <Show when={!done()} fallback={<span class={styles.spacer} />}>
          <label class={styles.check}>
            <CheckboxFieldTsx checked={selected().has(task)} onChange={toggle}
              ref={field => field.input.setAttribute('aria-label', data.name)} />
          </label>
        </Show>
        <TransferLine compact name={data.name} size={progress().total} position={done() ? undefined : progress().done}
          state={i18n(running() && task.control && progress().done === progress().total ? 'Drive.Uploading' : running() ? 'Downloads.ActiveTab' : phase() === 'failed' ? 'Downloads.FailedTab' : labels[phase()])}
          tone={done() ? 'done' : phase()} metadata={<Stats />}>
          <Show when={phase() === 'waiting' && data.fast}>
            <Control icon="arrow_up" label="Downloads.StartNext" run={() => task.first()} />
          </Show>
          <Show when={running() || phase() === 'waiting'}>
            <Control icon="pause_filled" label="Downloads.Pause" run={() => task.pause()} />
          </Show>
          <Show when={resumable(task) && !done()}>
            <Control icon={retryLabel() === 'Downloads.Continue' ? 'play_filled' : 'rotate_right'} label={retryLabel()} run={() => resume(task)} />
          </Show>
          <Show when={!done()}>
            <Control icon="close" label="Downloads.CancelTask" run={() => task.remove()} />
          </Show>
          <Show when={done() || source}>
            <ButtonMenuToggleTsx class={styles.control} direction="bottom-left" floatingDirection="bottom-end"
              buttonOptions={{ariaLabel: 'Drive.More'}}
              buttons={[
                {icon: 'document', text: 'Downloads.OpenFile', verify: () => done() && !data.guangyaId && !!desktopDownloads && openable, onClick: () => showFile(task, true)},
                {icon: 'folder', text: 'Downloads.Reveal', verify: () => done() && !data.guangyaId && !!desktopDownloads, onClick: () => showFile(task, false)},
                {icon: 'message_jump', text: 'Downloads.Source', verify: () => !!source, onClick: jump},
                {icon: 'delete', text: 'Downloads.Remove', danger: true, verify: done, onClick: () => task.remove()}
              ]} />
          </Show>
        </TransferLine>
      </article>
    );
  }

  const rows = createMemo(() => [...active(), ...waiting(), ...completed()].filter(visible));
  const choosing = () => marked().length > 0;
  const partial = () => choosing() && marked().length < scope().length;
  const targets = () => choosing() ? marked() : scope();
  const clearable = () => !choosing() && completed().length > 0 && (filter() === 'all' || filter() === 'completed');
  const failed = () => targets().filter(task => task.phase() === 'failed' && retryable(task));
  createEffect(() => props.onSpeed?.(totalDownloadSpeed(active(), now())));
  return <>
    <div class={styles.overview}>
      <div class={styles.switches}>
        <For each={filters}>{item =>
          <button type="button" aria-pressed={filter() === item.key} onClick={event => {
            const scroll = event.currentTarget.closest<HTMLElement>('.popup-scrollable');
            if(scroll) {
              // Keep the tabs under the pointer even when a filter has no rows.
              scroll.style.height = item.key === 'all' ? '' : scroll.clientHeight + 'px';
              scroll.scrollTop = 0;
            }
            setFilter(item.key);
          }}>
            {i18n(item.label)} <small>{counts()[item.key]}</small>
          </button>
        }</For>
      </div>
      <Show when={rows().length}>
        <div class={driveStyles.transferBar + ' ' + styles.toolbar}>
          <Show when={scope().length}>
            <label class={styles.select} data-partial={partial()}>
              <CheckboxFieldTsx checked={marked().length === scope().length}
                ref={field => createEffect(() => {field.input.indeterminate = partial();})}
                onChange={checked => setSelected(new Set(checked ? scope() : []))} />
              <Show when={choosing()} fallback={i18n('Downloads.Select')}>
                {i18n('Downloads.Marked', [String(marked().length)])}
              </Show>
            </label>
            <Show when={partial()}>
              <span><button class={styles.deselect} type="button" onClick={() => setSelected(new Set<DownloadTask>())}>{i18n('Downloads.Deselect')}</button></span>
            </Show>
          </Show>
          <div class={driveStyles.transferActions}>
            <Show when={targets().some(running)}>
              <Control bulk icon="pause_filled" label={choosing() ? 'Downloads.PauseSelected' : 'Downloads.PauseAll'}
                run={() => batch(() => targets().forEach(task => task.pause()))} />
            </Show>
            <Show when={targets().some(resumable) && (choosing() || filter() !== 'failed')}>
              <Control bulk icon="play_filled" label={choosing() ? 'Downloads.ResumeSelected' : 'Downloads.ResumeAll'}
                run={() => resumeBatch(targets())} />
            </Show>
            <Show when={!choosing() && failed().length}>
              <Control bulk icon="rotate_right" label="Downloads.RetryFailed" run={() => resumeBatch(failed())} />
            </Show>
            <Show when={targets().length}>
              <Control bulk icon="close" label={choosing() ? 'Downloads.CancelSelected' : 'Downloads.CancelAll'}
                run={() => cancel(targets())} />
            </Show>
            <Show when={clearable()}>
              <Control bulk icon="delete" label="Downloads.Clear" run={() => forgetDownloads(user)} />
            </Show>
          </div>
        </div>
      </Show>
    </div>
    <For each={rows()} fallback={
      <div class={styles.empty}>
        <IconTsx icon="download" />
        {i18n(filter() === 'all' ? 'Drive.NoDownload' : 'Downloads.NoMatches')}
      </div>
    }>{task => <Entry task={task} />}</For>
  </>;
}
