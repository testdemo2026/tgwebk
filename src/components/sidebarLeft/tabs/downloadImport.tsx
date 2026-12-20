import Section from '@components/section';
import {createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import InputSearch from '@components/inputSearch';
import {DownloadButton, DownloadField, DownloadSelect} from '@components/downloadControls';
import Row from '@components/rowTsx';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {chooseFolder, desktopDownloads, pickDirectory, readPreferences, requestAccess, savePreferences, type DownloadPreferences} from '@lib/files/downloadPreferences';
import appDownloadManager from '@lib/appDownloadManager';
import {i18n, type LangPackKey} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';
import {offerParallelDownload} from '@lib/files/downloadMode';
import {fileInfo, fileKinds, type FileKind} from '@appManagers/utils/messages/exportChat';
import formatBytes from '@helpers/formatBytes';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';

type Item = Awaited<ReturnType<AppManagers['appMessagesManager']['getChatImportPage']>>[number];
type Source = {peerId: PeerId, name: string};
const pageSize = 5;

function parseManifest(text: string) {
  const data = JSON.parse(text);
  if(!Number.isSafeInteger(data?.id) || data.id <= 0 || !Array.isArray(data.messages)) throw new Error('Invalid export');
  const files = new Map<number, string>();
  for(const row of data.messages) {
    if(row?.type === 'message' && Number.isInteger(row.id) && row.id > 0 && row.id <= 0x7fffffff &&
      typeof row.file === 'string' && row.file && !files.has(row.id)) files.set(row.id, row.file);
  }
  return {id: data.id as number, files};
}

export function DownloadImportSection(props: {
  managers: AppManagers,
  onFolderChange?: (destination: FileSystemDirectoryHandle, path: string) => void
}) {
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
      </Show>
      <Show when={manifest()} keyed>
        {(file) => <DownloadImport managers={props.managers} onFolderChange={props.onFolderChange} file={file} close={() => setManifest(undefined)} />}
      </Show>
    </Section>
  );
}

function DownloadImport(props: {
  file: File,
  managers: AppManagers,
  onFolderChange?: (destination: FileSystemDirectoryHandle, path: string) => void,
  close: () => void
}) {
  const {managers} = props;
  const session = getManagersSession(managers);
  const user = rootScope.myId;
  let disposed = false;
  onCleanup(() => disposed = true);
  const stopped = () => disposed || isSessionLeaving(session);
  const [status, setStatus] = createSignal<LangPackKey>('Downloads.ImportReading');
  const [sources, setSources] = createSignal<Source[]>([]);
  const [source, setSource] = createSignal<Source>();
  const [checked, setChecked] = createSignal(0);
  const [items, setItems] = createSignal<Item[]>([]);
  const [excluded, setExcluded] = createSignal(new Set<Item>());
  const fast = offerParallelDownload(user);
  const [query, setQuery] = createSignal('');
  function Search() {
    const search = new InputSearch({
      placeholder: 'Downloads.Search',
      debounceTime: 0,
      onChange: (value) => {
        setQuery(value);
        setPage(0);
      }
    });
    onCleanup(() => search.remove());
    return search.container;
  }
  const [kind, setKind] = createSignal<FileKind>();
  const [minimum, setMinimum] = createSignal(0);
  const info = createMemo(() => new Map(items().map((item) => [item, fileInfo(item.media, item.file)])));
  const filtered = createMemo(() => {
    const term = query().trim().toLowerCase();
    return items().filter((item) => {
      const details = info().get(item);
      return (!term || item.file.toLowerCase().includes(term)) && (!kind() || details.kind === kind()) &&
        (!minimum() || details.size > minimum() * 1024 ** 2);
    });
  });
  const selected = createMemo(() => items().filter((item) => !excluded().has(item)));
  function selectAll() {
    const matches = new Set(filtered());
    setExcluded(new Set(items().filter((item) => !matches.has(item))));
  }
  const [page, setPage] = createSignal(0);
  const visible = createMemo(() => filtered().slice(page() * pageSize, (page() + 1) * pageSize));
  const [busy, setBusy] = createSignal(false);
  const [prefs, setPrefs] = createSignal<DownloadPreferences>();
  let files: Map<number, string>;
  const [changedFolder, setChangedFolder] = createSignal(false);

  async function read() {
    let manifest: ReturnType<typeof parseManifest>;
    try {
      if(!/\.json$/i.test(props.file.name)) return setStatus('Downloads.ImportInvalid');
      const text = await props.file.text();
      if(stopped()) return;
      manifest = parseManifest(text);
    } catch{
      return setStatus('Downloads.ImportInvalid');
    }
    files = manifest.files;
    if(!files.size) return setStatus('Downloads.ImportEmpty');
    try {
      // The export stores the absolute ID. A user and a group can share it.
      const candidates = await Promise.all([-manifest.id, manifest.id].map(async(id) => {
        const peerId = id as PeerId;
        const peer = await managers.appPeersManager.getPeer(peerId);
        if(peer?._ === 'user') return {peerId, name: [peer.first_name, peer.last_name].filter(Boolean).join(' ') || String(id)};
        if(peer?._ === 'channel' || peer?._ === 'chat') return {peerId, name: peer.title};
      }));
      if(stopped()) return;
      const available = candidates.filter(Boolean);
      if(!available.length) return setStatus('Downloads.ImportUnknown');
      if(available.length === 1) return await scan(available[0]);
      setSources(available);
      setStatus('Downloads.ImportChoose');
    } catch{
      setStatus('Downloads.ImportFailed');
    }
  }

  async function scan(chat: Source) {
    setSources([]);
    setSource(chat);
    setStatus(undefined);
    try {
      const ids = [...files.keys()];
      const found: Item[] = [];
      for(let i = 0; i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100);
        const rows = await managers.appMessagesManager.getChatImportPage(chat.peerId, batch);
        if(stopped()) return;
        const byId = new Map(rows.map((row) => [row.id, row]));
        for(const id of batch) {
          const row = byId.get(id);
          if(row && row.file === files.get(id)) found.push(row);
        }
        setChecked(i + batch.length);
      }
      if(!found.length) return setStatus('Downloads.ImportEmpty');
      if(fast) setPrefs(await readPreferences(user));
      if(!stopped()) setItems(found);
    } catch{
      setStatus('Downloads.ImportFailed');
    }
  }
  void read();

  async function folder() {
    setBusy(true);
    try {
      const change = await chooseFolder('destination');
      if(stopped()) return;
      setPrefs({...prefs(), ...change});
      setChangedFolder(true);
      setStatus(undefined);
    } catch(error) {
      if(!(error instanceof DOMException) || error.name !== 'AbortError') setStatus('Downloads.Permission');
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    if(busy() || stopped()) return;
    setBusy(true);
    try {
      const options = prefs();
      if(options) await requestAccess(options);
      if(stopped()) return;
      if(changedFolder()) {
        const latest = await readPreferences(user);
        if(stopped()) return;
        await savePreferences(user, {...latest, destination: options.destination, destinationPath: options.destinationPath});
        if(!stopped()) props.onFolderChange?.(options.destination, options.destinationPath);
      }
      if(stopped()) return;
      appDownloadManager.downloadBatch(selected(), options);
      props.close();
    } catch{
      setStatus('Downloads.Permission');
      setBusy(false);
    }
  }

  const count = () => selected().length;
  const bytes = createMemo(() => selected().reduce((sum, item) => sum + (info().get(item).size || 0), 0));
  const unknown = createMemo(() => selected().filter((item) => info().get(item).size == null).length);
  const pages = () => Math.ceil(filtered().length / pageSize);
  return (
    <div class={styles.entry}>
      <bdi class={styles.name}>{props.file.name}</bdi>
      <Show when={source()}><div><bdi>{source().name}</bdi></div></Show>
      <div class={styles.detail} role="status">
        {status() ? i18n(status()) : !items().length && i18n('Downloads.ImportProgress', [String(checked()), String(files.size)])}
        <Show when={items().length}>
          <div class={styles.summary}>
            {i18n('Downloads.ImportCount', [String(count()), String(items().length)])} · {formatBytes(bytes())}
            <Show when={unknown()}> + {i18n('Downloads.UnknownSize', [String(unknown())])}</Show>
          </div>
          <Show when={files.size > items().length}>{i18n('Downloads.Unavailable', [String(files.size - items().length)])}</Show>
        </Show>
      </div>
      <For each={sources()}>{(chat) =>
        <Row clickable={() => scan(chat)}><Row.Title>{chat.name} ({chat.peerId})</Row.Title></Row>
      }</For>
      <Show when={items().length}>
        <Search />
        <div class={styles.filters}>
          <DownloadSelect<FileKind>
            value={kind()}
            options={[
              {value: undefined, label: () => i18n('Downloads.AllTypes')},
              ...fileKinds.map((value) => ({value, label: () => i18n(`Downloads.${value}`)}))
            ]}
            onChange={(value) => {
              setKind(value);
              setPage(0);
            }}
          />
          <DownloadField numeric label="Downloads.LargerMB" onInput={(value) => {
            setMinimum(Math.max(0, +value));
            setPage(0);
          }} />
        </div>
        <div class={styles.actions}>
          <DownloadButton disabled={busy() || !filtered().length} onClick={selectAll}>
            {i18n('Downloads.Select')}
          </DownloadButton>
          <DownloadButton disabled={busy() || !count()} onClick={() => setExcluded(new Set(items()))}>
            {i18n('Downloads.Deselect')}
          </DownloadButton>
        </div>
        <div>
          <For each={visible()}>{(item) => {
            const details = info().get(item);
            return (
              <Row class={styles.file} disabled={busy()} noWrap>
                <Row.CheckboxField>
                  <CheckboxFieldTsx disabled={busy()} checked={!excluded().has(item)} onChange={(checked) => {
                    const next = new Set(excluded());
                    if(checked) next.delete(item);
                    else next.add(item);
                    setExcluded(next);
                  }} />
                </Row.CheckboxField>
                <Row.Title><bdi title={item.file}>{item.file}</bdi></Row.Title>
                <Row.Subtitle>
                  {i18n(`Downloads.${details.kind}`)} · #{item.id}
                  <Show when={details.size != null}> · {formatBytes(details.size)}</Show>
                </Row.Subtitle>
              </Row>
            );
          }}</For>
        </div>
        <Show when={pages() > 1}>
          <div class={styles.pagination}>
            <DownloadButton disabled={!page()} onClick={() => setPage(page() - 1)}>{i18n('Downloads.Previous')}</DownloadButton>
            <span>{page() + 1} / {pages()}</span>
            <DownloadButton disabled={page() + 1 >= pages()} onClick={() => setPage(page() + 1)}>{i18n('Downloads.Next')}</DownloadButton>
          </div>
        </Show>
        <Show when={!desktopDownloads?.folder}>
          <Show when={fast && pickDirectory} fallback={<div class={styles.detail}>{i18n('Downloads.Browser')}</div>}>
            <Row disabled={busy()} clickable={folder}>
              <Row.Title>{i18n('Downloads.Directory')}</Row.Title>
              <Row.Subtitle><bdi style={{'white-space': 'normal'}}>{prefs().destinationPath || prefs().destination?.name || i18n('Downloads.Browser')}</bdi></Row.Subtitle>
            </Row>
            <Show when={changedFolder()}><div class={styles.detail}>{i18n('Downloads.ImportHint')}</div></Show>
          </Show>
        </Show>
      </Show>
      <div class={styles.footer}>
        <Show when={items().length}>
          <DownloadButton primary disabled={busy() || !count()} onClick={start}>
            {i18n('Downloads.ImportStart')} ({count()})
          </DownloadButton>
        </Show>
        <DownloadButton onClick={props.close}>{i18n('Cancel')}</DownloadButton>
      </div>
    </div>
  );
}
