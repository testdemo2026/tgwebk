import {createMemo, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import rootScope from '@lib/rootScope';
import apiManagerProxy from '@lib/apiManagerProxy';
import {appSettings} from '@stores/appSettings';
import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import Icon from '@components/icon';
import confirmationPopup from '@components/confirmationPopup';
import VideoTsx from '@components/wrappers/videoTsx';
import choosePhotoSize from '@appManagers/utils/photos/choosePhotoSize';
import toHHMMSS from '@helpers/string/toHHMMSS';
import {plazaClip} from '@components/mediaViewer/videoFeed';
import PlazaLibrary from '@components/videoPlaza/library';
import {recommendations} from '@components/videoPlaza/recommendations';
import {
  channelPages, matches, PAGE, PlazaQueue, savedPages, selectSources,
  type Filters, type Source, type Sources, type VideoRef
} from '@components/videoPlaza/queue';
import '@components/videoPlaza/style.scss';

const sections = ['VideoPlaza.Feed', 'VideoPlaza.ForYou', 'VideoPlaza.Saved', 'VideoPlaza.History'] as const;
type Section = typeof sections[number];
const defaults: Filters = {random: false, unseen: false, vertical: false, maxDuration: 0, maxSize: 0, days: 0};
const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter((value) => value !== item) : [...items, item];

export default function VideoPlaza() {
  const [tab] = useSuperTab();
  const managers = bindManagersToSession(tab.managers);
  const user = rootScope.myId;
  const alive = tab.middlewareHelper.get();
  const [warning, setWarning] = createSignal<LangPackKey>();
  const library = new PlazaLibrary(user, () => setWarning('VideoPlaza.LocalError'));
  const [dismissed, setDismissed] = createSignal(library.dismissed.length);
  const [sources, setSources] = createSignal<Sources>({peers: [], folders: []});
  const [loading, setLoading] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const [section, setSection] = createSignal<Section>('VideoPlaza.Feed');
  const forYou = () => section() === 'VideoPlaza.ForYou';
  const [personalized, setPersonalized] = createSignal(false);
  const [editor, setEditor] = createSignal<'sources' | 'filters'>();
  const [selection, setSelection] = createSignal(library.selection);
  const [filters, setFilters] = createSignal(defaults);
  const [search, setSearch] = createSignal('');
  const [kind, setKind] = createSignal<Source['kind']>();
  const [queue, setQueue] = createSignal<PlazaQueue>(undefined, {equals: false});
  const [start, setStart] = createSignal(0);
  const [opening, setOpening] = createSignal(false);
  const selected = createMemo(() => selectSources(sources(), selection()));
  const selectedPeers = createMemo(() => new Set(selected()));
  const byPeer = createMemo(() => new Map(sources().peers.map((source) => [source.peerId, source])));
  const visible = createMemo(() => {
    const term = search().trim().toLowerCase();
    return sources().peers.filter((source) => (!kind() || source.kind === kind()) && source.title.toLowerCase().includes(term));
  });
  const items = createMemo(() => queue()?.items.slice(start(), start() + PAGE) || []);
  let appliedFilters = defaults;
  let current: PlazaQueue;
  let disposed = false;
  const active = () => !disposed && alive() && rootScope.myId === user;

  onCleanup(() => {
    disposed = true;
    current?.dispose();
  });

  async function refresh() {
    setLoading(true);
    setFailed(false);
    try {
      const catalog = await managers.dialogsStorage.getVideoPlazaSources();
      if(!active()) return;
      setSources(catalog);
      if(editor() !== 'sources') browse(section());
      else {
        current?.dispose();
        current = undefined;
        setQueue(undefined);
      }
    } catch{
      if(active()) setFailed(true);
    } finally {
      if(active()) setLoading(false);
    }
  }
  onMount(() => void refresh());

  function resetDraft() {
    setSelection(library.selection);
    setFilters(appliedFilters);
    setSearch('');
    setKind(undefined);
  }

  function edit(panel: 'sources' | 'filters') {
    if(editor() !== panel) setEditor(panel);
    else if(queue()) {
      resetDraft();
      setEditor(undefined);
    } else setEditor('sources');
  }

  function pageAt(offset: number) {
    setStart(offset);
    tab.scrollable.scrollPosition = 0;
  }

  function browse(mode: Section) {
    current?.dispose();
    current = undefined;
    setQueue(undefined);
    pageAt(0);
    resetDraft();
    setSection(mode);
    setEditor(undefined);
    const saved = mode === 'VideoPlaza.Saved';
    const local = saved || mode === 'VideoPlaza.History';
    if(!local && !selected().length) {
      setEditor('sources');
      return;
    }
    const options = forYou() ? {...filters(), random: false, unseen: false} : filters();
    const watched = new Set(library.history.map(({id}) => id));
    const now = Date.now() / 1000;
    const available = byPeer();
    const profile = forYou() ? recommendations(
      selected(), library.history, library.bookmarks(selected()),
      ({peerId, mid}) => plazaClip(apiManagerProxy.getMessageByPeer(peerId, mid)), now, library.dismissed
    ) : undefined;
    setPersonalized(!!profile?.personalized);
    const batch = local ? savedPages(
      saved ? library.bookmarks(available.keys()) : library.history.filter(({peerId}) => available.has(peerId)),
      async({peerId, mid}: VideoRef) => {
        if(!active() || current !== next) return;
        const message = await managers.appMessagesManager.reloadMessage(peerId, mid);
        if(message?.peerId === peerId && message.mid === mid) return message;
      }
    ) : channelPages(profile?.channels ?? selected(), async(peerId, offsetId, limit) => {
      const page = await managers.appMessagesManager.getHistory({
        peerId, offsetId, limit, inputFilter: {_: 'inputMessagesFilterVideo'}
      });
      if(!active() || current !== next) return {messages: []};
      const messages = page.messages || page.history.map((mid) => apiManagerProxy.getMessageByPeer(peerId, mid));
      return {
        messages,
        next: page.isEnd.top || page.history.length < limit ? undefined : page.history[page.history.length - 1]
      };
    }, options.random);
    const next: PlazaQueue = new PlazaQueue(batch, (message) => {
      const clip = plazaClip(message);
      if(clip && (local || matches(clip, options, watched, now))) return clip;
    }, () => {
      if(active() && next === current) {
        if(start() && start() >= next.items.length) pageAt(Math.max(0, Math.ceil(next.items.length / PAGE) - 1) * PAGE);
        setQueue(next);
      }
    }, (clip) => {
      if(active() && current === next) library.record(clip);
    }, (peerId) => {
      const source = available.get(peerId);
      return source && appSettings.autoDownload?.video?.[source.kind] && !appSettings.autoDownloadNew?.pFlags.disabled ?
        appSettings.autoDownloadNew?.video_size_max || 0 : 0;
    }, profile?.rank, {
      ignored: (clip) => library.ignored(clip),
      toggle: (clip) => {
        if(!active() || current !== next) return;
        library.toggle(clip);
        setDismissed(library.dismissed.length);
      },
      update: (clip, bookmarked, stats) => {
        if(!active() || current !== next) return;
        if(stats) library.progress(clip, stats);
        if(profile) {
          const watch = stats ?? library.history.find(({id}) => id === clip.doc.id)?.watch;
          profile.update(clip, library.ignored(clip), bookmarked, watch);
          setPersonalized(true);
        }
      }
    });
    current = next;
    void next.load();
  }

  async function play(index: number) {
    const source = current;
    const item = source?.items[index];
    if(!item || opening() || !active()) return;
    setOpening(true);
    setWarning(undefined);
    try {
      const {peerId, mid} = item.message;
      const clip = plazaClip(await managers.appMessagesManager.reloadMessage(peerId, mid));
      if(!active() || current !== source || editor() || loading()) return;
      if(clip?.message.peerId !== peerId || clip.message.mid !== mid || clip.doc.id !== item.doc.id) {
        setWarning('VideoFeed.Unavailable');
        return;
      }
      await new hotReloadGuard.AppMediaViewer().openVideoPlaza(source, index, clip);
    } catch{
      if(active()) setWarning('VideoFeed.Unavailable');
    } finally {
      if(active()) setOpening(false);
    }
  }

  async function more() {
    const source = current;
    const offset = start() + PAGE;
    const full = offset <= source.items.length;
    if(offset >= source.items.length) await source.load();
    if(full && active() && current === source && offset < source.items.length) pageAt(offset);
  }

  async function clearRecords(restore = false) {
    const action = restore ? 'VideoPlaza.RestoreAll' : 'VideoPlaza.Clear';
    try {
      await confirmationPopup({
        titleLangKey: action, descriptionLangKey: restore ? 'VideoPlaza.ConfirmRestore' : 'VideoPlaza.Confirm',
        button: {langKey: action, isDanger: true}
      });
    } catch{
      return;
    }
    if(active()) {
      if(restore) {
        library.restore();
        setDismissed(0);
      } else library.clear();
      browse(section());
    }
  }

  const limit = (field: 'maxDuration' | 'maxSize' | 'days', key: LangPackKey, values: number[]) => (
    <label>
      {i18n(key)}
      <select value={filters()[field]} onChange={(e) => setFilters({...filters(), [field]: +e.currentTarget.value})}>
        <option value="0">{I18n.format('VideoPlaza.Any', true)}</option>
        <For each={values}>{(value) => (
          <option value={value}>{field === 'maxSize' ? value + ' MB' :
            I18n.format(field === 'days' ? 'VideoPlaza.Days' : 'VideoPlaza.Seconds', true, [value])}</option>
        )}</For>
      </select>
    </label>
  );

  const flag = (field: 'random' | 'vertical' | 'unseen', key: LangPackKey) => (
    <label>{i18n(key)}<input type="checkbox" checked={filters()[field]}
      onChange={(e) => setFilters({...filters(), [field]: e.currentTarget.checked})} /></label>
  );

  return (
    <div class="video-plaza">
      <div class="vp-tabs">
        <For each={sections}>{(key) => (
          <button aria-pressed={section() === key} disabled={loading() || failed()} onClick={() => browse(key)}>{i18n(key)}</button>
        )}</For>
      </div>
      <Show when={warning()}>{(key) => <p role="alert">{i18n(key())}</p>}</Show>
      <Show when={!loading()} fallback={<p role="status">{i18n('Loading')}</p>}>
        <Show when={!failed()} fallback={<button class="vp-primary" onClick={refresh}>{i18n('VideoPlaza.Retry')}</button>}>
          <Show when={section() === 'VideoPlaza.Feed' || forYou()}>
            <div class="vp-options">
              <button aria-expanded={editor() === 'sources'} onClick={() => edit('sources')}>
                {Icon('folder')}{i18n('VideoPlaza.Count', [selected().length])}
              </button>
              <button aria-expanded={editor() === 'filters'} onClick={() => edit('filters')}>
                {Icon('filter')}{i18n('VideoPlaza.Filters')}
              </button>
            </div>
            <Show when={editor() === 'sources'}>
              <section>
                <h3>{i18n('VideoPlaza.Pick')}</h3>
                <p>{i18n('VideoPlaza.Intro')}</p>
                <Show when={sources().peers.length} fallback={<p>{i18n('VideoPlaza.None')}</p>}>
                  <div class="vp-select-all">
                    <For each={['channels', 'groups'] as const}>{(type) => {
                      const field = type === 'groups' ? 'allGroups' : 'all';
                      return (
                        <Show when={sources().peers.some((source) => source.kind === type)}>
                          <label>{i18n(type === 'groups' ? 'VideoPlaza.AllGroups' : 'VideoPlaza.All')}
                            <input type="checkbox" checked={selection()[field]} onChange={(e) =>
                              setSelection({...selection(), [field]: e.currentTarget.checked})} />
                          </label>
                        </Show>
                      );
                    }}</For>
                  </div>
                  <Show when={!selection().all || !selection().allGroups}>
                    <Show when={sources().folders.length}>
                      <h4>{i18n('VideoPlaza.Folders')}</h4>
                      <div class="vp-folders">
                        <For each={sources().folders}>{({id, title}) => (
                          <button aria-pressed={selection().folders.includes(id)} onClick={() =>
                            setSelection({...selection(), folders: toggle(selection().folders, id)})}>
                            <bdi>{title}</bdi>
                          </button>
                        )}</For>
                      </div>
                    </Show>
                    <div class="vp-options vp-kinds">
                      <button aria-pressed={!kind()} onClick={() => setKind(undefined)}>{i18n('VideoPlaza.AllTypes')}</button>
                      <button aria-pressed={kind() === 'channels'} onClick={() => setKind('channels')}>{i18n('VideoPlaza.Channels')}</button>
                      <button aria-pressed={kind() === 'groups'} onClick={() => setKind('groups')}>{i18n('VideoPlaza.Groups')}</button>
                    </div>
                    <input type="search" value={search()} onInput={(e) => setSearch(e.currentTarget.value)}
                      aria-label={I18n.format('VideoPlaza.Find', true)} placeholder={I18n.format('VideoPlaza.Find', true)} />
                    <div class="vp-channels">
                      <For each={visible()} fallback={<p>{i18n('VideoPlaza.NoResults')}</p>}>{({title, peerId, folders, kind}) => {
                        const group = kind === 'groups';
                        const included = () => (group ? selection().allGroups : selection().all) ||
                          folders.some((id) => selection().folders.includes(id));
                        return (
                          <label>
                            {Icon(group ? 'group' : 'channel')}
                            <bdi>{title}</bdi>
                            <input type="checkbox" disabled={included()} checked={selectedPeers().has(peerId)}
                              aria-label={I18n.format(group ? 'VideoPlaza.GroupName' : 'VideoPlaza.ChannelName', true, [title])}
                              onChange={() => setSelection({...selection(), [kind]: toggle(selection()[kind], peerId)})} />
                          </label>
                        );
                      }}</For>
                    </div>
                  </Show>
                </Show>
                <button class="vp-link" onClick={refresh}>{i18n('VideoPlaza.Refresh')}</button>
              </section>
            </Show>
            <Show when={editor() === 'filters'}>
              <section>
                <Show when={!forYou()} fallback={<p>{i18n('VideoPlaza.ForYouNote')}</p>}>
                  {flag('random', 'VideoPlaza.Shuffle')}
                  {flag('unseen', 'VideoPlaza.Unseen')}
                </Show>
                {flag('vertical', 'VideoPlaza.Vertical')}
                {limit('maxDuration', 'VideoPlaza.Duration', [30, 60, 180, 600])}
                {limit('maxSize', 'VideoPlaza.Size', [10, 50, 100, 500])}
                {limit('days', 'VideoPlaza.Date', [1, 7, 30, 90])}
                <button class="vp-link" onClick={() => setFilters(defaults)}>{i18n('VideoPlaza.Reset')}</button>
              </section>
            </Show>
            <Show when={editor()}>
              <button class="vp-primary" disabled={!selected().length} onClick={() => {
                library.select(selection());
                appliedFilters = filters();
                browse(section());
              }}>{i18n('VideoPlaza.Apply')}</button>
            </Show>
          </Show>
          <Show when={!editor() && queue()}>
            <Show when={forYou()}>
              <div class="vp-recommendations">
                <p>{i18n(personalized() ? 'VideoPlaza.ForYouNote' : 'VideoPlaza.ColdStart')}</p>
                <button class="vp-link" disabled={queue().busy} onClick={() => browse(section())}>
                  {Icon('reload_star')}{i18n('VideoPlaza.RefreshForYou')}
                </button>
              </div>
            </Show>
            <Show when={section() === 'VideoPlaza.History' && library.history.length}>
              <p>{i18n('VideoPlaza.HistoryNote')}</p>
              <button class="vp-link" onClick={() => clearRecords()}>{i18n('VideoPlaza.Clear')}</button>
            </Show>
            <Show when={section() === 'VideoPlaza.History' && dismissed()}>
              <p>{i18n('VideoPlaza.DismissCount', [dismissed()])}</p>
              <button class="vp-link" onClick={() => clearRecords(true)}>{i18n('VideoPlaza.RestoreAll')}</button>
            </Show>
            <Show when={queue().failed}>
              <p role="status">{i18n('VideoPlaza.Partial')} <button class="vp-link" onClick={() => browse(section())}>{i18n('VideoPlaza.Retry')}</button></p>
            </Show>
            <Show when={items().length}>
              <button class="vp-primary" aria-busy={opening()} onClick={() => play(start())}>
                {Icon(filters().random && section() === 'VideoPlaza.Feed' ? 'shuffle' : 'play_filled')}{i18n('VideoPlaza.Start')}
              </button>
              <div class="vp-grid">
                <For each={items()}>{({message, doc, reason}, i) => (
                  <button class="vp-card" aria-busy={opening()} onClick={() => play(start() + i())}>
                    <span class="vp-cover">
                      {Icon('play_filled')}
                      <Show when={doc.thumbs?.length}>
                        <VideoTsx class="vp-media" managers={managers} doc={doc} message={message} boxWidth={0} boxHeight={0}
                          onlyPreview withoutPreloader noInfo noPlayButton photoSize={choosePhotoSize(doc, 180, 220)} />
                      </Show>
                      <span dir="ltr">{toHHMMSS(doc.duration | 0)}</span>
                    </span>
                    <bdi>{byPeer().get(message.peerId)?.title}</bdi>
                    <Show when={reason}><small class="vp-reason">{i18n(reason)}</small></Show>
                    <small>{new Date(message.date * 1000).toLocaleDateString()}</small>
                  </button>
                )}</For>
              </div>
            </Show>
            <Show when={queue().busy}><p role="status">{i18n('Loading')}</p></Show>
            <Show when={!queue().busy && !items().length && !queue().failed}>
              <p>{i18n(section() === 'VideoPlaza.History' ? 'VideoPlaza.NoHistory' :
                section() === 'VideoPlaza.Saved' ? 'VideoPlaza.NoSaved' :
                forYou() ? 'VideoPlaza.NoRecommendations' : 'VideoPlaza.Empty')}</p>
            </Show>
            <div class="vp-options">
              <Show when={start()}><button onClick={() => pageAt(start() - PAGE)}>{i18n('VideoPlaza.Prev')}</button></Show>
              <Show when={queue().more || start() + PAGE < queue().items.length}>
                <button disabled={queue().busy} onClick={more}>{i18n(items().length === PAGE ? 'VideoPlaza.Next' : 'VideoPlaza.More')}</button>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
