import {batch, createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import Section from '@components/section';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import {DownloadButton} from '@components/downloadControls';
import Row from '@components/rowTsx';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {cancelDownloads, downloads, forgetDownloads, loadDownloads, type DownloadTask} from '@lib/files/activeDownloads';
import {desktopDownloads, readPreferences, requestAccess} from '@lib/files/downloadPreferences';
import appDownloadManager from '@lib/appDownloadManager';
import {getMediaFromMessageOrRich} from '@appManagers/utils/messages/getMediaFromMessage';
import canSaveMessageMedia from '@appManagers/utils/messages/canSaveMessageMedia';
import rootScope from '@lib/rootScope';
import {i18n, type LangPackKey} from '@lib/langPack';
import formatBytes from '@helpers/formatBytes';
import toHHMMSS from '@helpers/string/toHHMMSS';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';
import DownloadImport from '@components/sidebarLeft/tabs/downloadImport';

const labels = {
  waiting: 'Downloads.Queued', active: 'Downloads.Active', paused: 'Downloads.Paused',
  failed: 'Downloads.Failed', completed: 'Downloads.Completed'
} as const;

function Action(props: {label: LangPackKey, run: () => void}) {
  return (
    <DownloadButton
      danger={['Downloads.CancelAll', 'Downloads.CancelTask', 'Downloads.CancelSelected'].includes(props.label)}
      onClick={() => props.run()}
    >
      {i18n(props.label)}
    </DownloadButton>
  );
}

export default function DownloadCenter() {
  const [tab] = useSuperTab();
  const {toastNew, appImManager, tabs, showPeerPopup} = useHotReloadGuard();
  const user = rootScope.myId;
  const session = getAccountSession();
  void loadDownloads(user);
  const all = createMemo(() => downloads(user));
  const active = createMemo(() => all().filter((task) => task.phase() === 'active'));
  const waiting = createMemo(() => all().filter((task) => task.phase() !== 'active' && task.phase() !== 'completed'));
  const completed = createMemo(() => all().filter((task) => task.phase() === 'completed').reverse());
  const [now, setNow] = createSignal(performance.now());
  const [manifest, setManifest] = createSignal<File>();
  const [invalid, setInvalid] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [selected, setSelected] = createSignal(new Set<DownloadTask>());
  const unfinished = createMemo(() => all().filter((task) => task.phase() !== 'completed'));
  const marked = createMemo(() => unfinished().filter((task) => selected().has(task)));
  createEffect(() => {
    if(marked().length !== selected().size) setSelected(new Set(marked()));
  });
  const retryable = (task: DownloadTask) => !!(task.retry || task.data.source);
  const running = (task: DownloadTask) => task.phase() === 'active' || task.phase() === 'waiting';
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
  function accept(files: FileList) {
    if(files?.length !== 1 || !/\.json$/i.test(files[0].name)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setManifest(files[0]);
  }
  let input: HTMLInputElement;
  const timer = setInterval(() => setNow(performance.now()), 1000);
  onCleanup(() => clearInterval(timer));

  const resume = async(task: DownloadTask) => {
    if(isSessionLeaving(session) || !['paused', 'failed'].includes(task.phase())) return;
    const {source, mediaId, fast, prefix, partSize} = task.data;
    if(!task.retry && !source) return;
    task.set('waiting');
    const valid = () => task.phase() === 'waiting' && !isSessionLeaving(session);
    try {
      if(task.retry) return task.retry();
      const {appMessagesManager, appPeersManager} = tab.managers;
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
      task.data.directory = prefs?.destination && (prefs.destinationPath || prefs.destination.name);
      appDownloadManager.downloadToDisc({media, source, messagePrefix: prefix}, false, Promise.resolve(prefs), task);
    } catch{
      if(valid()) task.set('failed');
    }
  };

  const showFile = async(task: DownloadTask, open: boolean) => {
    const {name, size, directory} = task.data;
    try {
      if(directory) {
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

  function Entry(props: {task: DownloadTask}) {
    const task = props.task;
    const {phase, progress, data} = task;
    const running = () => phase() === 'active';
    const done = () => phase() === 'completed';
    const speed = () => running() && now() - progress().at < 4000 ? progress().speed : 0;
    const percent = () => progress().total ? Math.floor(progress().done * 100 / progress().total) : 0;
    const source = data.source;
    return (
      <article class={styles.entry}>
        <Show when={!done()} fallback={<bdi class={styles.name}>{data.name}</bdi>}>
          <Row class={styles.task}>
            <Row.CheckboxField>
              <CheckboxFieldTsx checked={selected().has(task)} onChange={(checked) => {
                const next = new Set(selected());
                if(checked) next.add(task);
                else next.delete(task);
                setSelected(next);
              }} />
            </Row.CheckboxField>
            <Row.Title><bdi>{data.name}</bdi></Row.Title>
          </Row>
        </Show>
        <div class={styles.detail}>
          {i18n(data.fast ? 'Downloads.Fast' : 'Downloads.Normal')} · {i18n(labels[phase()])}
        </div>
        <Show when={!done() && progress().total}>
          <progress class={styles.bar} max={progress().total} value={progress().done} aria-label={data.name} />
        </Show>
        <div class={styles.detail} dir="auto">
          <Show when={!done()}>{percent()}% · {formatBytes(progress().done)} / </Show>
          {formatBytes(progress().total)}
          <Show when={speed() > 0}>
            {' · '}{i18n('Downloads.Rate', [formatBytes(speed())])}
            <Show when={progress().total > progress().done}>
              {' · '}{i18n('Downloads.Remaining', [toHHMMSS(Math.ceil((progress().total - progress().done) / speed()))])}
            </Show>
          </Show>
        </div>
        <div class={styles.actions}>
          <Show when={running() || phase() === 'waiting'}>
            <Show when={phase() === 'waiting' && data.fast}>
              <Action label="Downloads.StartNext" run={() => task.first()} />
            </Show>
            <Action label="Downloads.Pause" run={() => task.pause()} />
          </Show>
          <Show when={(phase() === 'paused' || phase() === 'failed') && (task.retry || source)}>
            <Action label={data.partSize ? 'Downloads.Continue' : 'Downloads.Restart'} run={() => resume(task)} />
          </Show>
          <Show when={done() && desktopDownloads}>
            <Show when={/\.(mp4|mkv|webm|mov|m4v|avi|mp3|m4a|wav|flac|ogg|opus|jpeg|jpg|gif|png|webp)$/i.test(data.name)}>
              <Action label="Downloads.OpenFile" run={() => showFile(task, true)} />
            </Show>
            <Action label="Downloads.Reveal" run={() => showFile(task, false)} />
          </Show>
          <Show when={source}>
            <Action label="Downloads.Source" run={() => {
              tab.close();
              appImManager.setInnerPeer({peerId: source.peerId, lastMsgId: source.mid});
            }} />
          </Show>
          <Action label={done() ? 'Downloads.Remove' : 'Downloads.CancelTask'} run={() => task.remove()} />
        </div>
      </article>
    );
  }

  return (
    <>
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
          {(file) => <DownloadImport file={file} close={() => setManifest(undefined)} />}
        </Show>
        <Show when={!manifest() && !all().length}>
          <div class={styles.entry}>{i18n('Downloads.Empty')}</div>
        </Show>
        <Show when={unfinished().length}>
          <div class={styles.actions}>
            <Show when={unfinished().some(running)}>
              <Action label="Downloads.PauseAll" run={() => batch(() => unfinished().forEach((task) => task.pause()))} />
            </Show>
            <Show when={waiting().some((task) => !running(task) && retryable(task))}>
              <Action label="Downloads.ResumeAll" run={() => waiting().forEach(resume)} />
            </Show>
            <Show when={waiting().some((task) => task.phase() === 'failed' && retryable(task))}>
              <Action label="Downloads.RetryFailed" run={() => waiting().filter((task) => task.phase() === 'failed').forEach(resume)} />
            </Show>
            <Action label="Downloads.CancelAll" run={() => cancel(unfinished())} />
          </div>
          <Show when={marked().length}>
            <div class={styles.actions}>
              <span>{i18n('Downloads.Marked', [String(marked().length)])}</span>
              <Show when={marked().some(running)}>
                <Action label="Downloads.PauseSelected" run={() => batch(() => marked().forEach((task) => task.pause()))} />
              </Show>
              <Action label="Downloads.CancelSelected" run={() => cancel(marked())} />
              <Action label="Downloads.Deselect" run={() => setSelected(new Set<DownloadTask>())} />
            </div>
          </Show>
        </Show>
      </Section>
      <Show when={active().length}>
        <Section name="Downloads.Active">
          <For each={active()}>{(task) => <Entry task={task} />}</For>
        </Section>
      </Show>
      <Show when={waiting().length}>
        <Section name="Downloads.Waiting" caption="Downloads.HintResume">
          <For each={waiting()}>{(task) => <Entry task={task} />}</For>
        </Section>
      </Show>
      <Show when={completed().length}>
        <Section name="Downloads.Completed" caption="Downloads.ClearHint">
          <Action label="Downloads.Clear" run={() => forgetDownloads(user)} />
          <For each={completed()}>{(task) => <Entry task={task} />}</For>
        </Section>
      </Show>
    </>
  );
}
