import {createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import Section from '@components/section';
import Row from '@components/rowTsx';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {downloads, forgetDownloads, loadDownloads, type DownloadTask} from '@lib/files/activeDownloads';
import {desktopDownloads, readPreferences, requestAccess} from '@lib/files/downloadPreferences';
import appDownloadManager from '@lib/appDownloadManager';
import {getMediaFromMessageOrRich} from '@appManagers/utils/messages/getMediaFromMessage';
import canSaveMessageMedia from '@appManagers/utils/messages/canSaveMessageMedia';
import rootScope from '@lib/rootScope';
import {i18n, type LangPackKey} from '@lib/langPack';
import formatBytes from '@helpers/formatBytes';
import toHHMMSS from '@helpers/string/toHHMMSS';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';

const labels = {
  waiting: 'Downloads.Queued', active: 'Downloads.Active', paused: 'Downloads.Paused',
  failed: 'Downloads.Failed', completed: 'Downloads.Completed'
} as const;

function Action(props: {label: LangPackKey, run: () => void}) {
  return <button type="button" class={styles.action} onClick={() => props.run()}>{i18n(props.label)}</button>;
}

export default function DownloadCenter() {
  const [tab] = useSuperTab();
  const {toastNew, appImManager, tabs} = useHotReloadGuard();
  const user = rootScope.myId;
  const session = getAccountSession();
  void loadDownloads(user);
  const all = createMemo(() => downloads(user));
  const active = createMemo(() => all().filter((task) => task.phase() === 'active'));
  const waiting = createMemo(() => all().filter((task) => task.phase() !== 'active' && task.phase() !== 'completed'));
  const completed = createMemo(() => all().filter((task) => task.phase() === 'completed').reverse());
  const [now, setNow] = createSignal(performance.now());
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
        <bdi class={styles.name}>{data.name}</bdi>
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
        <Row clickable={() => tab.slider.createTab(tabs.AppDownloadsTab).open()}>
          <Row.Title>{i18n('Downloads.Settings')}</Row.Title>
        </Row>
        <Show when={!all().length}>
          <div class={styles.entry}>{i18n('Downloads.Empty')}</div>
        </Show>
        <div class={styles.actions}>
          <Show when={active().length || waiting().some((task) => task.phase() === 'waiting')}>
            <Action label="Downloads.PauseAll" run={() => all().forEach((task) => task.pause())} />
          </Show>
          <Show when={waiting().some((task) => task.phase() !== 'waiting' && (task.retry || task.data.source))}>
            <Action label="Downloads.ResumeAll" run={() => waiting().forEach(resume)} />
          </Show>
        </div>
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
