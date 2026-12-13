import {createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {DriveInfo, DrivePreview} from '@components/sidebarLeft/tabs/guangyaPreview';
import Section from '@components/section';
import Row from '@components/rowTsx';
import {IconTsx} from '@components/iconTsx';
import {ButtonIconTsx} from '@components/buttonIconTsx';
import RippleElement from '@components/rippleElement';
import {InputFieldTsx} from '@components/inputFieldTsx';
import PasswordInputField from '@components/passwordInputField';
import {DownloadButton} from '@components/downloadControls';
import icon from '@components/sidebarLeft/tabs/guangya.png';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
import classNames from '@helpers/string/classNames';
import {getRowIconBackgroundImage} from '@helpers/rowIconBackground';
import formatBytes from '@helpers/formatBytes';
import lastItem from '@helpers/array/lastItem';
import {copyTextToClipboard} from '@helpers/clipboard';
import {driveClient, driveIcon, previewKind, type DriveResult, type ShareOptions, type DriveAction, type DriveItem, type DriveProfile, type DriveView} from '@lib/files/guangya';
import {I18n, i18n, type LangPackKey} from '@lib/langPack';

const views = {
  vault: 'Drive.Vault', shared: 'Drive.Shared', files: 'Drive.Files', shares: 'Drive.Shares', tasks: 'Drive.Tasks', trash: 'Drive.Trash', search: 'Search'
} as const;
const navigation = {files: 'folder', shares: 'link', tasks: 'clouddownload', trash: 'delete'} as const;
const taskStatus = [
  'Downloads.Queued', 'Drive.Running', 'Downloads.Completed', 'Downloads.Failed', 'Chat.Service.Call.Cancelled', 'Drive.Partial'
] as const;
const labels = {
  moveIn: 'Drive.MoveIn', moveOut: 'Drive.MoveOut',
  updateShare: 'Drive.UpdateShare', restoreShare: 'Drive.RestoreShare', clearTrash: 'Drive.ClearTrash', unlock: 'Drive.Unlock',
  mkdir: 'Drive.New', rename: 'Drive.Rename', delete: 'Drive.Remove', purge: 'Drive.DeleteForever', recycle: 'Drive.Restore',
  copy: 'Copy', move: 'Drive.Move', share: 'Drive.Share', unshare: 'Drive.Unshare',
  import: 'Drive.Import', offline: 'Drive.Offline', retryTask: 'Drive.RetryTask', deleteTask: 'Drive.DeleteTask', search: 'Search'
} as const;
const fields = {
  share: 'Drive.Name', updateShare: 'Drive.Name', mkdir: 'Drive.Name', rename: 'Drive.Name', search: 'Downloads.Search', import: 'Drive.ImportUrl', offline: 'Drive.Url'
} as const;
const errors = ['Locked', 'VaultError', 'Expired', 'Invalid', 'Unsupported', 'Busy', 'LoginFailed', 'Captcha', 'Pending', 'QrExpired', 'Rejected', 'InvalidList', 'Storage'];
type Action = DriveAction | 'search' | 'purge';
const categories: Record<number, LangPackKey> = {
  0: 'Downloads.AllTypes',
  1: 'Downloads.Image',
  2: 'Downloads.Video',
  3: 'Downloads.Audio',
  4: 'Downloads.Document',
  5: 'Downloads.Archive',
  9: 'Drive.Torrents'
};
const sortLabels: Record<string, Record<number, LangPackKey>> = {
  files: {0: 'Drive.Name', 1: 'Drive.Size', 2: 'Drive.Created', 3: 'Drive.Type'},
  trash: {10: 'Drive.Name', 11: 'Drive.Retention', 12: 'Drive.Removed', 13: 'Drive.Size', 14: 'Drive.Type'},
  shares: {1: 'Drive.ShareTime', 2: 'Drive.Name', 4: 'Drive.Status'}
};
type Location = {
  ref?: string, category?: number, orderBy?: number, sortType?: number,
  view: DriveView, path: DriveItem[], query?: string, page: number, cursors?: string[], completed?: boolean
};
const root = (view: DriveView = 'files'): Location => ({view, path: [], page: 0});

export default function Guangya() {
  let active = true;
  let input: HTMLInputElement;
  const client = driveClient(() => active);
  const [busy, setBusy] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [signedIn, setSignedIn] = createSignal(false);
  const [phone, setPhone] = createSignal('');
  const [sent, setSent] = createSignal(false);
  const [scanning, setScanning] = createSignal(false);
  const [qr, setQr] = createSignal<HTMLElement>();
  const [cursor, setCursor] = createSignal<string>();
  let timer: number;
  const [code, setCode] = createSignal('');
  const [profile, setProfile] = createSignal<DriveProfile>();
  const [location, setLocation] = createSignal(root());
  const [items, setItems] = createSignal<DriveItem[]>([]);
  const [selected, setSelected] = createSignal<DriveItem>();
  const [action, setAction] = createSignal<Action>();
  const [value, setValue] = createSignal('');
  const [message, setMessage] = createSignal<LangPackKey>();
  const [providerCode, setProviderCode] = createSignal<number>();
  const [hasNext, setHasNext] = createSignal(false);
  const [skipped, setSkipped] = createSignal(0);
  const [progress, setProgress] = createSignal<number>();
  const [link, setLink] = createSignal<string>();
  const [info, setInfo] = createSignal<DriveResult>();
  const [options, setOptions] = createSignal<ShareOptions>({});
  const [batch, setBatch] = createSignal<DriveItem[]>();
  const [taskId, setTaskId] = createSignal<string>();
  const [vaultRoot, setVaultRoot] = createSignal<string>();
  const [grid, setGrid] = createSignal(false);
  let password: HTMLInputElement;
  let torrent: HTMLInputElement;
  let lockTimer: number;
  let destination: Location;
  const chosen = () => batch()?.length ? batch() : [selected()];
  const ids = () => chosen().map((item) => item.id);
  const multiple = () => chosen().length > 1;
  const [source, setSource] = createSignal<{items: DriveItem[], op: 'move' | 'copy', from: Location}>();
  const view = () => location().view;
  const folder = () => lastItem(location().path);
  const parentId = () => folder()?.id || vaultRoot() || '';
  const regular = () => view() === 'files' || view() === 'search' || view() === 'vault';
  const home = () => root(vaultRoot() ? 'vault' : 'files');
  const sortKeys = () => sortLabels[view() === 'vault' || view() === 'shared' ? 'files' : view()];
  const previewableSiblings = () => items().filter((entry) => !entry.folder && previewKind(entry));

  function resetVaultTimer() {
    window.clearTimeout(lockTimer);
    if(vaultRoot()) lockTimer = window.setTimeout(lock, 600000);
  }

  function lock() {
    window.clearTimeout(lockTimer);
    setSkipped(0);
    setHasNext(false);
    setVaultRoot(undefined);
    setSource(undefined);
    setItems([]);
    clearSelection();
    setLocation(root());
    setMessage('Drive.Locked');
    return client.lock();
  }
  const requiresPassword = (op: Action) => op === 'unlock' || op === 'moveIn';

  onCleanup(() => {
    active = false;
    window.clearTimeout(lockTimer);
    void client.lock();
    window.clearTimeout(timer);
  });

  function stopScan() {
    window.clearTimeout(timer);
    setScanning(false);
    setQr(undefined);
    setMessage(undefined);
  }

  function schedulePoll(seconds: number) {
    timer = window.setTimeout(() => {
      if(!active || !scanning()) return;
      void run(async() => {
        try {
          const result = await client.call({op: 'qrPoll'});
          if(!result.signedIn) {
            schedulePoll(result.interval);
            return;
          }
        } catch(error) {
          setQr(undefined);
          throw error;
        }
        stopScan();
        setSignedIn(true);
        await refresh();
      });
    }, seconds * 1000);
  }

  function startScan() {
    return run(async() => {
      stopScan();
      setScanning(true);
      setSent(false);
      setCode('');
      const [{url, interval}, {default: QRCodeStyling}] = await Promise.all([
        client.call({op: 'qrStart'}), import('qr-code-styling' as any)
      ]);
      if(!active) return;
      const host = document.createElement('div');
      host.className = driveStyles.qr;
      new QRCodeStyling({data: url, type: 'svg', width: 224, height: 224, margin: 16}).append(host);
      setQr(host);
      schedulePoll(interval);
    });
  }

  function clearSelection() {
    setInfo(undefined);
    setSelected(undefined);
    setAction(undefined);
    setBatch(undefined);
    setOptions({});
    setCode('');
    setLink(undefined);
    setValue('');
  }

  function reset() {
    setSkipped(0);
    setHasNext(false);
    stopScan();
    clearSelection();
    setPhone('');
    setVaultRoot(undefined);
    setTaskId(undefined);
    void client.lock();
    setSource(undefined);
    setSent(false);
    setProfile(undefined);
    setSignedIn(false);
    setItems([]);
    setLocation(root());
  }

  async function run(task: () => Promise<void>) {
    if(busy()) return;
    setBusy(true);
    setProviderCode(undefined);
    setMessage(undefined);
    try {
      await task();
    } catch(error) {
      if(!active) return;
      const reason = error instanceof Error ? error.message : '';
      if(error instanceof Error && 'providerCode' in error && typeof error.providerCode === 'number') {
        setProviderCode(error.providerCode);
      }
      if(reason === 'Expired') reset();
      if(reason === 'Locked') void lock();
      setMessage(errors.includes(reason) ? 'Drive.' + reason as LangPackKey : 'Drive.Failed');
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  }

  async function load(next: Location, link?: {url: string, code: string}) {
    const {items, cursor, ref, hidden = 0, skipped = 0} = await client.call({
      ...link, ref: next.ref, orderBy: next.orderBy, sortType: next.sortType, category: next.category,
      cursor: next.cursors?.[next.page - 1], completed: next.completed,
      op: next.view, page: next.page, parentId: lastItem(next.path)?.id || '', name: next.query
    });
    clearSelection();
    setCursor(cursor);
    setSkipped(skipped);
    setHasNext(items.length + skipped + hidden === 50);
    setItems(items);
    setLocation(ref ? {...next, ref} : next);
    resetVaultTimer();
  }

  async function refresh() {
    await load(location());
    if(vaultRoot()) return;
    try {
      setProfile(await client.call({op: 'profile'}));
    } catch(error) {
      if(error instanceof Error && error.message === 'Expired') throw error;
      setProfile(undefined);
    }
  }

  function initialize() {
    return run(async() => {
      const status = await client.call({op: 'status'});
      setReady(true);
      setSignedIn(status.signedIn);
      if(status.signedIn) await refresh();
    });
  }
  onMount(initialize);

  const logout = () => run(async() => {
    await client.call({op: 'logout'});
    reset();
    setReady(true);
  });

  function authenticate() {
    return run(async() => {
      if(!sent()) {
        const number = phone().trim();
        await client.call({op: 'send', phone: /^1\d{10}$/.test(number) ? '+86 ' + number : number});
        setSent(true);
      } else {
        await client.call({op: 'login', code: code()});
        setCode('');
        setSent(false);
        setSignedIn(true);
        await refresh();
      }
    });
  }

  const navigate = (next: Location) => run(() => load(next));
  function switchView(view: DriveView, completed = false) {
    setSkipped(0);
    setHasNext(false);
    const next = {...root(view), completed};
    if(vaultRoot()) return run(async() => {
      await lock();
      setMessage(undefined);
      await load(next);
    });
    clearSelection();
    setItems([]);
    setCursor(undefined);
    setLocation(next);
    setLink(undefined);
    return navigate(next);
  }
  const open = (item: DriveItem) => navigate({
    ...(view() === 'search' ? root() : location()), page: 0, path: [...location().path, item]
  });

  function start(op: Action) {
    setInfo(undefined);
    const edit = op === 'updateShare';
    setCode(edit && selected().code !== '-' ? selected().code || '' : '');
    setOptions(edit ? selected().options || {} : {});
    setValue(op === 'rename' || op === 'share' || edit ? selected().name : '');
    setMessage(undefined);
    setAction(op);
  }

  function pick(op: 'move' | 'copy') {
    const pending = {op, items: chosen(), from: location()};
    return run(async() => {
      await load(home());
      setSource(pending);
    });
  }

  function finishPick(save: boolean) {
    return run(async() => {
      const {op, items, from} = source();
      if(save) {
        const result = await client.call({op, ids: items.map((item) => item.id), parentId: parentId()});
        setTaskId(result.taskId);
      }
      setSource(undefined);
      if(save) setMessage('Drive.Submitted');
      await load(save ? location() : from);
    });
  }

  function submit() {
    return run(async() => {
      const op = action();
      const text = value().trim();
      if(op === 'search') return load({...root('search'), query: text});
      if(requiresPassword(op)) {
        const secret = password.value;
        password.value = '';
        try {
          const result = await client.call({op: 'unlock', password: secret});
          if(!active || action() !== op) return void client.lock();
          setVaultRoot(result.root);
          resetVaultTimer();
          if(op === 'moveIn') {
            await client.call({op, ids: ids(), confirm: true});
            setMessage('Drive.Submitted');
          }
          await load(home());
        } catch(error) {
          const unlocked = !!vaultRoot();
          if(unlocked) await lock();
          if(!unlocked && error instanceof Error && error.message === 'Rejected') throw new Error('VaultError');
          throw error;
        }
        return;
      }
      const wireOp: DriveAction = op === 'purge' ? 'delete' : op;
      const result = await client.call({
        op: wireOp, id: selected()?.id, ids: selected() ? ids() : undefined, name: text, url: text, code: code(),
        options: options(), confirm: op === 'clearTrash' || op === 'moveOut', ref: location().ref,
        parentId: op === 'restoreShare' ? lastItem(destination.path)?.id || '' : parentId()
      });
      setTaskId(result.taskId);
      clearSelection();
      if(op === 'share' || op === 'updateShare' && result.url) {
        setLink([result.url, result.code].filter(Boolean).join(' '));
        return;
      }
      setMessage('Drive.Submitted');
      await load(op === 'offline' ? root('tasks') : op === 'restoreShare' ? destination :
        op === 'clearTrash' ? root('trash') : location());
    });
  }

  function download() {
    return run(async() => {
      const {url} = await client.call({op: 'download', ref: location().ref, id: selected().id});
      if(url) {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.download = selected().name;
        anchor.click();
      }
      setMessage('Drive.Submitted');
      resetVaultTimer();
    });
  }

  function inspect(op: 'resolve' | 'summary' | 'taskStatus' | 'cloudTask' | 'detail' | 'shareSize' | 'torrent', file?: File) {
    return run(async() => {
      if(file && file.size > 5 * 1024 * 1024) throw new Error('Invalid');
      const result = await client.call({
        op, url: value().trim(), id: selected()?.id || taskId(), ref: location().ref,
        ids: selected() ? ids() : undefined
      }, file && new Uint8Array(await file.arrayBuffer()));
      if(op === 'torrent') setValue(result.url);
      setInfo(result);
      resetVaultTimer();
    });
  }

  function upload(file: File) {
    return run(async() => {
      await client.upload(file, parentId(), (checking, percent) => {
        setMessage(checking ? 'Drive.Checking' : 'Drive.Upload');
        setProgress(percent);
      });
      setMessage('Drive.Submitted');
      await refresh();
    });
  }

  function stepPreview(delta: number) {
    const siblings = previewableSiblings();
    const index = siblings.indexOf(selected());
    if(index === -1) return;
    const next = siblings[index + delta];
    if(!next) return;
    setInfo(undefined);
    setMessage(undefined);
    setSelected(next);
  }

  const infoKeys: LangPackKey[] = ['Drive.Submitted', 'Drive.Copied', 'Drive.Checking', 'Drive.Upload', 'Drive.Locked', 'Loading'];
  const canCreate = () => view() === 'vault' || view() === 'files' && !location().category;
  const browsing = () => !source() && !selected() && !action();
  const hasDanger = () => view() === 'trash' || view() === 'tasks' || view() === 'shares' || regular() && !vaultRoot();
  const hasTools = () => view() === 'files' || view() === 'vault' || view() === 'tasks' ||
    view() === 'trash' && items().length > 0 || !!taskId() || !!link();
  const togglePick = (item: DriveItem) => setBatch((list) => list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);

  function Button(props: {label: LangPackKey, click: () => void, danger?: boolean, primary?: boolean, disabled?: boolean}) {
    return (
      <DownloadButton disabled={busy() || props.disabled} danger={props.danger} primary={props.primary} onClick={props.click}>
        {i18n(props.label)}
      </DownloadButton>
    );
  }

  function Menu(props: {label: LangPackKey, icon: Icon, click: () => void, danger?: boolean, tile?: boolean, subtitle?: LangPackKey}) {
    return (
      <Row disabled={busy()} color={props.danger ? 'danger' : undefined} clickable={() => !busy() && props.click()}>
        <Row.Icon noBackground={!props.tile} icon={props.icon} />
        <Row.Title>{i18n(props.label)}</Row.Title>
        <Show when={props.subtitle}>
          <Row.Subtitle>{i18n(props.subtitle)}</Row.Subtitle>
        </Show>
      </Row>
    );
  }

  function Tool(props: {label: LangPackKey, icon: Icon, click: () => void}) {
    return (
      <RippleElement component="button" type="button" class={driveStyles.tool} disabled={busy()} onClick={props.click}>
        <span class={driveStyles.toolIcon} style={{'background-image': getRowIconBackgroundImage(props.icon)}}>
          <IconTsx icon={props.icon} />
        </span>
        <span class={driveStyles.toolLabel}>{i18n(props.label)}</span>
      </RippleElement>
    );
  }

  function Chip(props: {label: LangPackKey, checked: boolean, click: () => void}) {
    return (
      <button
        type="button"
        role="radio"
        class={driveStyles.chip}
        aria-checked={props.checked}
        disabled={busy()}
        onClick={() => !props.checked && props.click()}
      >
        {i18n(props.label)}
      </button>
    );
  }

  function Link(props: {text: string}) {
    return (
      <div class={driveStyles.link}>
        <IconTsx icon="link" class={driveStyles.linkIcon} />
        <bdi dir="ltr" class={driveStyles.linkText}>{props.text}</bdi>
        <Button label="CopyLink" click={() => run(async() => {
          await copyTextToClipboard(props.text, undefined, {rethrow: true});
          setMessage('Drive.Copied');
        })} />
      </div>
    );
  }

  function Select(props: {label: LangPackKey, choices: Record<number, LangPackKey> | readonly LangPackKey[], value: number, change: (value: number) => void, compact?: boolean}) {
    return (
      <label class={props.compact ? driveStyles.sort : driveStyles.control}>
        <span class={driveStyles.controlLabel}>{i18n(props.label)}</span>
        <select disabled={busy()} value={props.value} onChange={(event) => props.change(Number(event.currentTarget.value))}>
          <For each={Object.keys(props.choices)}>{(key) => (
            <option value={key} selected={+key === props.value}>{I18n.format(props.choices[+key], true)}</option>
          )}</For>
        </select>
      </label>
    );
  }

  function Toggle(props: {label: LangPackKey, checked: boolean, change: (checked: boolean) => void}) {
    return (
      <label class={driveStyles.control}>
        <span class={driveStyles.controlLabel}>{i18n(props.label)}</span>
        <input type="checkbox" class={driveStyles.check} disabled={busy()} checked={props.checked}
          onChange={(event) => props.change(event.currentTarget.checked)} />
      </label>
    );
  }

  function ShareSettings() {
    const change = (update: ShareOptions) => setOptions((prev) => ({...prev, ...update}));
    return (
      <div class={driveStyles.group}>
        <Select label="Drive.Validity" value={options().validateDuration ?? 604800}
          choices={{86400: 'Drive.Day', 604800: 'Drive.Week', 2592000: 'Drive.Month', 0: 'Drive.Forever'}}
          change={(validateDuration) => change({validateDuration})} />
        <Select label="Drive.Visibility" value={options().shareType ?? 0}
          choices={['Drive.Open', 'Drive.Random', 'Drive.Custom']} change={(shareType) => change({shareType})} />
        <Show when={options().shareType} fallback={<p class={driveStyles.hint}>{i18n('Drive.Public')}</p>}>
          <Show when={options().shareType === 2}>
            <InputFieldTsx plainText label="Drive.Custom" value={code()} onRawInput={setCode} disabled={busy()} />
          </Show>
          <Toggle label="Drive.AutoFill" checked={options().autoFillCode} change={(autoFillCode) => change({autoFillCode})} />
        </Show>
        <details class={driveStyles.advanced}>
          <summary>{i18n('Drive.Advanced')}</summary>
          <label class={driveStyles.control}>
            <span class={driveStyles.controlLabel}>{i18n('Drive.Traffic')}</span>
            <input type="number" min="0" disabled={busy()} value={options().trafficLimit ?? '0'}
              onInput={(event) => change({trafficLimit: event.currentTarget.value})} />
          </label>
          <label class={driveStyles.control}>
            <span class={driveStyles.controlLabel}>{i18n('Drive.Saves')}</span>
            <input type="number" min="0" disabled={busy()} value={options().maxRestoreCount ?? 0}
              onInput={(event) => change({maxRestoreCount: event.currentTarget.valueAsNumber})} />
          </label>
          <Toggle label="Drive.DownloadType" checked={options().downloadType === 0}
            change={(checked) => change({downloadType: checked ? 0 : 1})} />
        </details>
      </div>
    );
  }

  function Thumb(props: {item: DriveItem, src: string, fail: () => void, size?: 'card'}) {
    return (
      <>
        <img class={props.size ? undefined : driveStyles.thumb} src={props.src} alt="" loading="lazy" decoding="async" onError={props.fail} />
        <Show when={!props.item.folder && previewKind(props.item) === 'video'}>
          <span class={driveStyles.playBadge}><IconTsx icon="play_filled" /></span>
        </Show>
      </>
    );
  }

  function Entry(props: {item: DriveItem, asCard?: boolean}) {
    const item = props.item;
    const [thumbnail, setThumbnail] = createSignal(item.thumbnail);
    const isTask = view() === 'tasks';
    const isShare = view() === 'shares';
    const browse = item.folder && view() !== 'trash';
    const picked = () => !!batch()?.includes(item);
    const more = () => (
      <ButtonIconTsx icon="more" class={driveStyles.more} disabled={busy()}
        aria-label={I18n.format('MultiAccount.More', true)} onClick={() => setSelected(item)} />
    );
    const choose = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest('button');
      if(busy() || (button && button !== event.currentTarget)) return;
      setMessage(undefined);
      if(batch()) togglePick(item);
      else if(browse) open(item);
      else setSelected(item);
    };
    if(props.asCard) {
      return (
        <div class={driveStyles.card} classList={{[driveStyles.picked]: picked()}}>
          <button type="button" class={driveStyles.cardMain} aria-label={item.name} disabled={busy()} onClick={choose}>
            <div class={driveStyles.cardMedia}>
              <Show when={thumbnail()} fallback={<IconTsx icon={driveIcon(item)} />}>
                <Thumb item={item} src={thumbnail()} fail={() => setThumbnail(undefined)} size="card" />
              </Show>
              <Show when={batch()}>
                <span class={driveStyles.cardCheck} classList={{[driveStyles.on]: picked()}}><IconTsx icon="check" /></span>
              </Show>
            </div>
            <div class={driveStyles.cardName}><bdi dir="auto">{item.name}</bdi></div>
          </button>
          <div class={driveStyles.cardMeta}>
            <span>{item.folder ? i18n('Drive.Folder') : formatBytes(item.size)}</span>
            <Show when={browse && !source() && !batch()}>{more()}</Show>
          </div>
        </div>
      );
    }
    return (
      <Row noWrap class={driveStyles.file} classList={{[driveStyles.picked]: picked()}}
        clickable={isTask && !item.id ? false : choose} disabled={busy()}>
        <Show when={thumbnail()} fallback={<Row.Icon noBackground icon={isTask ? 'clouddownload' : isShare ? 'link' : driveIcon(item)} />}>
          <Row.Media size="40">
            <div class={driveStyles.thumbWrap}>
              <Thumb item={item} src={thumbnail()} fail={() => setThumbnail(undefined)} />
            </div>
          </Row.Media>
        </Show>
        <Row.Title><bdi dir="auto">{item.name}</bdi></Row.Title>
        <Row.Subtitle>
          {isTask ? <>{i18n(taskStatus[item.status] || 'Drive.Tasks')} {item.progress != null && item.progress + '%'}{item.size > 0 && ' · ' + formatBytes(item.size)}</> :
            isShare ? <bdi dir="ltr">{item.url}</bdi> : item.folder ? i18n('Drive.Folder') : formatBytes(item.size)}
          {item.updated > 0 && ' · ' + new Date(item.updated * 1000).toLocaleDateString()}
        </Row.Subtitle>
        <Show when={batch()}>
          <Row.RightContent>
            <input type="checkbox" class={driveStyles.check} aria-label={item.name} checked={picked()} tabIndex={-1} />
          </Row.RightContent>
        </Show>
        <Show when={browse && !source() && !batch()}>
          <Row.RightContent>{more()}</Row.RightContent>
        </Show>
      </Row>
    );
  }

  function Header(props: {item: DriveItem}) {
    const item = props.item;
    return (
      <Row noWrap>
        <Show when={!multiple() && item.thumbnail} fallback={
          <Row.Icon icon={multiple() ? 'select' : view() === 'tasks' ? 'clouddownload' : view() === 'shares' ? 'link' : driveIcon(item)} />
        }>
          <Row.Media size="40">
            <div class={driveStyles.thumbWrap}><img class={driveStyles.thumb} src={item.thumbnail} alt="" /></div>
          </Row.Media>
        </Show>
        <Row.Title><bdi dir="auto">{chosen().map((file) => file.name).join(' · ')}</bdi></Row.Title>
        <Row.Subtitle>
          {multiple() ? i18n('Drive.Chosen', [String(chosen().length)]) : item.folder ? i18n('Drive.Folder') : formatBytes(item.size)}
          {!multiple() && item.updated > 0 && ' · ' + new Date(item.updated * 1000).toLocaleDateString()}
        </Row.Subtitle>
      </Row>
    );
  }

  const notice = () => (
    <Show when={message() || busy() && !qr()}>
      <div role="status" class={driveStyles.notice} classList={{[driveStyles.error]: !!message() && !infoKeys.includes(message())}}>
        <Show when={!message() || message() === 'Drive.Upload' || message() === 'Drive.Checking'}>
          <span class={driveStyles.spinner} aria-hidden="true" />
        </Show>
        <span>
          {i18n(message() || 'Loading')} {providerCode() && '(' + providerCode() + ')'} {progress() != null && progress() + '%'}
        </span>
      </div>
    </Show>
  );

  const storage = () => {
    const data = profile();
    const total = Number(data?.total);
    return total > 0 ? {used: Number(data.used || 0), total} : undefined;
  };

  return (
    <div class={driveStyles.drive}>
      <Section caption={!signedIn() && (client.persistent ? 'Drive.DesktopHint' : 'Drive.Hint')}>
        <Row noWrap>
          <Row.Media size="abitbigger"><img class={driveStyles.logo} src={icon} alt="" /></Row.Media>
          <Row.Title>{profile()?.name || i18n('Drive.Guangya')}</Row.Title>
          <Row.Subtitle>
            <Show when={profile()} keyed fallback={signedIn() ? i18n('Drive.Provider') : i18n('Drive.Login')}>
              {(data) => (
                <span class={driveStyles.plan}>
                  <Show when={data.vip} fallback={i18n('Drive.Plan')}>
                    <span class={driveStyles.vip}>VIP</span>
                    {data.expiry > 0 && new Date(data.expiry * 1000).toLocaleDateString()}
                  </Show>
                </span>
              )}
            </Show>
          </Row.Subtitle>
        </Row>
        <Show when={storage()} keyed>
          {(space) => (
            <div class={driveStyles.storage}>
              <div class={driveStyles.storageText}>
                <span>{i18n('Drive.Space')}</span>
                <span class={driveStyles.storageValue}>{i18n('Drive.SpaceOf', [formatBytes(space.used), formatBytes(space.total)])}</span>
              </div>
              <progress class={driveStyles.bar} aria-label={I18n.format('Drive.Space', true)} value={space.used} max={space.total} />
            </div>
          )}
        </Show>
        <Show when={!ready() && !busy()}>
          <div class={driveStyles.footer}>
            <Show when={message() === 'Drive.Storage'}>
              <Button danger label="Drive.Forget" click={logout} />
            </Show>
            <Button label="Drive.Refresh" click={initialize} />
          </div>
        </Show>
      </Section>
      {notice()}
      <Show when={ready() && !signedIn()}>
        <Section>
          <div class={driveStyles.login}>
            <Show when={scanning()} fallback={
              <>
                <InputFieldTsx plainText label="Drive.Phone" disabled={busy() || sent()} value={phone()} onRawInput={setPhone} autocomplete="tel" />
                <Show when={sent()}>
                  <InputFieldTsx plainText label="Drive.Code" disabled={busy()} onRawInput={setCode} autocomplete="one-time-code" />
                </Show>
                <Button primary disabled={!(sent() ? code() : phone()).trim()} label={sent() ? 'Drive.Login' : 'Drive.Send'} click={authenticate} />
                <div class={driveStyles.loginLinks}>
                  <Button label="Drive.Scan" click={startScan} />
                  <Show when={sent()}>
                    <Button label="Cancel" click={() => {setSent(false); setCode('');}} />
                  </Show>
                </div>
              </>
            }>
              <p class={driveStyles.hint}>{i18n('Drive.ScanHint')}</p>
              {qr()}
              <div class={driveStyles.loginLinks}>
                <Button label="Drive.UsePhone" click={stopScan} />
                <Show when={!qr() && !busy()}>
                  <Button label="Drive.Refresh" click={startScan} />
                </Show>
              </div>
            </Show>
          </div>
        </Section>
      </Show>
      <Show when={signedIn()}>
        <Show when={browsing()}>
          <div class={classNames('menu-horizontal-scrollable is-between-sections', driveStyles.tabs)}>
            <div class="menu-horizontal-div" role="group">
              <For each={Object.keys(navigation) as (keyof typeof navigation)[]}>{(key) => (
                <button
                  type="button"
                  class="menu-horizontal-div-item"
                  classList={{active: key === view()}}
                  aria-pressed={key === view()}
                  disabled={busy()}
                  onClick={() => key !== view() && switchView(key)}
                >
                  <i class="menu-horizontal-div-item-background" aria-hidden="true" />
                  <span class="menu-horizontal-div-item-span">{i18n(views[key])}</span>
                </button>
              )}</For>
            </div>
          </div>
          <Show when={hasTools()}>
            <Section>
              <Show when={canCreate()}>
                <input ref={input} type="file" hidden onChange={() => {
                  if(input.files.length) upload(input.files[0]);
                  input.value = '';
                }} />
                <div class={driveStyles.tools}>
                  <Tool label="Drive.Upload" icon="upload" click={() => input.click()} />
                  <Tool label="Drive.ToolFolder" icon="folder_add" click={() => start('mkdir')} />
                  <Show when={!vaultRoot()}>
                    <Tool label="Search" icon="search" click={() => start('search')} />
                    <Tool label="Drive.ToolImport" icon="link" click={() => start('import')} />
                    <Tool label="Drive.ToolOffline" icon="clouddownload" click={() => start('offline')} />
                  </Show>
                </div>
              </Show>
              <Show when={view() === 'files' || view() === 'vault'}>
                <Show when={vaultRoot()} fallback={<Menu tile label="Drive.Vault" subtitle="Drive.VaultSubtitle" icon="lock" click={() => start('unlock')} />}>
                  <Menu tile label="Drive.Lock" subtitle="Drive.VaultOpen" icon="lockoff" click={() => switchView('files')} />
                </Show>
              </Show>
              <Show when={view() === 'tasks'}>
                <Menu tile label="Drive.Offline" icon="clouddownload" click={() => start('offline')} />
              </Show>
              <Show when={view() === 'trash' && items().length}>
                <Menu danger label="Drive.ClearTrash" icon="delete" click={() => start('clearTrash')} />
              </Show>
              <Show when={taskId()}>
                <Menu label="Drive.CheckTask" icon="info" click={() => inspect('taskStatus')} />
              </Show>
              <Show when={link()}><Link text={link()} /></Show>
            </Section>
          </Show>
        </Show>

        <Show when={selected() || action()} fallback={
          <Section
            name={view() === 'vault' ? 'Drive.Vault' : views[view()]}
            nameRight={!source() && <Button label="Drive.Refresh" click={() => run(refresh)} />}
          >
            <Show when={source()} keyed>
              {(pending) => (
                <div class={driveStyles.pick}>
                  <div class={driveStyles.pickText}>
                    {i18n(labels[pending.op])} · <bdi dir="auto">{pending.items.map((item) => item.name).join(' · ')}</bdi>
                  </div>
                  <div class={driveStyles.footer}>
                    <Button label="Cancel" click={() => finishPick(false)} />
                    <Button primary label="Drive.Here" click={() => finishPick(true)} />
                  </div>
                </div>
              )}
            </Show>
            <Show when={info()} keyed>{(data) => <DriveInfo data={data} />}</Show>
            <Show when={view() === 'files' && !folder() && !source()}>
              <div class={driveStyles.chips} role="radiogroup" aria-label={I18n.format('Drive.Type', true)}>
                <For each={Object.keys(categories)}>{(key) => (
                  <Chip label={categories[+key]} checked={+key === (location().category || 0)}
                    click={() => navigate({...root(), category: +key, orderBy: +key ? 3 : 0, sortType: +key ? 1 : 0})} />
                )}</For>
              </div>
            </Show>
            <Show when={view() === 'tasks' && !source()}>
              <div class={driveStyles.chips} role="radiogroup">
                <Chip label="Drive.Recent" checked={!location().completed} click={() => switchView('tasks')} />
                <Chip label="Downloads.Completed" checked={!!location().completed} click={() => switchView('tasks', true)} />
              </div>
            </Show>
            <Show when={!source() && view() !== 'tasks' && (sortKeys() || items().length > 0)}>
              <div class={driveStyles.toolbar}>
                <Show when={batch()} fallback={
                  <>
                    <Show when={sortKeys()}>
                      <Select compact label="Drive.Order" choices={sortKeys()} value={location().orderBy ?? +Object.keys(sortKeys())[0]}
                        change={(orderBy) => navigate({...location(), orderBy, page: 0})} />
                      <Button label={(location().sortType ?? +(view() === 'shares')) ? 'Drive.Desc' : 'Drive.Asc'}
                        click={() => navigate({...location(), sortType: 1 - (location().sortType ?? +(view() === 'shares')), page: 0})} />
                    </Show>
                    <span class={driveStyles.spacer} />
                    <Show when={items().length > 0}>
                      <Button label="Drive.Batch" click={() => setBatch([])} />
                      <Show when={regular() || view() === 'shared'}>
                        <Button label={grid() ? 'Drive.List' : 'Drive.Grid'} click={() => setGrid((v) => !v)} />
                      </Show>
                    </Show>
                  </>
                }>
                  <span class={driveStyles.chosen}>{i18n('Drive.Chosen', [String(batch().length)])}</span>
                  <span class={driveStyles.spacer} />
                  <Button label="Drive.All" click={() => setBatch(items())} />
                  <Button label="MultiAccount.More" disabled={!batch().length} click={() => setSelected(batch()[0])} />
                  <Button label="Cancel" click={clearSelection} />
                </Show>
              </div>
            </Show>
            <Show when={location().query}>
              <div class={driveStyles.path}><IconTsx icon="search" /><bdi dir="auto">{location().query}</bdi></div>
            </Show>
            <Show when={folder()}>
              <Row clickable={() => !busy() && navigate({...location(), page: 0, path: location().path.slice(0, -1)})} disabled={busy()}>
                <Row.Icon noBackground icon="arrow_up" />
                <Row.Title>{i18n('Drive.Parent')}</Row.Title>
                <Row.Subtitle><bdi dir="auto">{location().path.map((part) => part.name).join(' / ')}</bdi></Row.Subtitle>
              </Row>
            </Show>
            <Show when={skipped() > 0}>
              <div role="status" class={driveStyles.hint}>{i18n('Drive.Skipped', [String(skipped())])}</div>
            </Show>
            <Show when={grid() && !source() && (regular() || view() === 'shared') && items().length > 0} fallback={
              <For each={source() ? items().filter((item) => item.folder && !source().items.some((file) => item.id === file.id)) : items()} fallback={
                <Show when={!busy() && (!message() || message() === 'Drive.Submitted')}>
                  <div class={driveStyles.empty}>
                    <IconTsx icon={navigation[view() as keyof typeof navigation] || 'folder'} class={driveStyles.emptyIcon} />
                    {i18n('Drive.Empty')}
                  </div>
                </Show>
              }>
                {(item) => <Entry item={item} />}
              </For>
            }>
              <div class={driveStyles.grid}>
                <For each={items()}>
                  {(item) => <Entry item={item} asCard />}
                </For>
              </div>
            </Show>
            <Show when={location().page > 0 || (view() === 'tasks' ? !!cursor() : hasNext())}>
              <div class={driveStyles.pager}>
                <Button label="Downloads.Previous" disabled={location().page <= 0} click={() => navigate({...location(), page: location().page - 1})} />
                <span class={driveStyles.page}>{i18n('Drive.Page', [String(location().page + 1)])}</span>
                <Button label="Downloads.Next" disabled={!(view() === 'tasks' ? cursor() : hasNext())} click={() => navigate({
                  ...location(), page: location().page + 1,
                  cursors: cursor() ? [...(location().cursors || []).slice(0, location().page), cursor()] : undefined
                })} />
              </div>
            </Show>
          </Section>
        }>
          <Show when={selected()} keyed>
            {(item) => (
              <>
                <Section>
                  <Show when={!action()}>
                    <div class={driveStyles.detailBar}>
                      <Button label="Drive.BackToList" click={clearSelection} />
                      <span class={driveStyles.spacer} />
                      <Show when={(regular() || view() === 'shared') && !multiple() && !item.folder && previewableSiblings().length > 1}>
                        <Button label="Downloads.Previous" disabled={previewableSiblings().indexOf(item) <= 0} click={() => stepPreview(-1)} />
                        <Button label="Downloads.Next" disabled={previewableSiblings().indexOf(item) >= previewableSiblings().length - 1} click={() => stepPreview(1)} />
                      </Show>
                    </div>
                  </Show>
                  <Header item={item} />
                  <Show when={!action() && (regular() || view() === 'shared') && !multiple() && !item.folder && previewKind(item)}>
                    <DrivePreview item={item} client={client} share={location().ref} locked={lock} />
                  </Show>
                  <Show when={info()} keyed>{(data) => <DriveInfo data={data} />}</Show>
                  <Show when={!action() && view() === 'shares' && !multiple() && item.url}>
                    <Link text={[item.url, item.code].filter(Boolean).join(' ')} />
                  </Show>
                </Section>
                <Show when={!action()}>
                  <Section>
                    <Show when={view() === 'trash'}>
                      <Menu label="Drive.Restore" icon="undo" click={() => start('recycle')} />
                    </Show>
                    <Show when={view() === 'tasks'}>
                      <Menu label="Drive.CheckTask" icon="info" click={() => inspect('cloudTask')} />
                      <Show when={!location().completed}>
                        <Menu label="Drive.RetryTask" icon="rotate_left" click={() => run(async() => {
                          await client.call({op: 'retryTask', id: item.id, ids: ids()});
                          clearSelection();
                          setMessage('Drive.Submitted');
                          await load(location());
                        })} />
                      </Show>
                    </Show>
                    <Show when={view() === 'shares' && !multiple()}>
                      <Menu label="Drive.UpdateShare" icon="edit" click={() => start('updateShare')} />
                    </Show>
                    <Show when={(regular() || view() === 'shared') && !multiple() && !item.folder}>
                      <Menu label="MediaViewer.Context.Download" icon="download" click={download} />
                    </Show>
                    <Show when={view() === 'shared'}>
                      <Menu label="Drive.ShareSize" icon="info" click={() => inspect('shareSize')} />
                      <Menu label="Drive.RestoreShare" icon="folder" click={() => start('restoreShare')} />
                    </Show>
                    <Show when={regular()}>
                      <Show when={!multiple()}>
                        <Menu label="Drive.Details" icon="info" click={() => inspect('detail')} />
                        <Menu label="Drive.Rename" icon="edit" click={() => start('rename')} />
                      </Show>
                      <Menu label="Copy" icon="copy" click={() => pick('copy')} />
                      <Menu label="Drive.Move" icon="forward" click={() => pick('move')} />
                      <Menu label={vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn'} icon={vaultRoot() ? 'lockoff' : 'lock'}
                        click={() => start(vaultRoot() ? 'moveOut' : 'moveIn')} />
                      <Show when={!vaultRoot()}>
                        <Menu label="Drive.Share" icon="link" click={() => start('share')} />
                      </Show>
                    </Show>
                  </Section>
                  <Show when={hasDanger()}>
                    <Section>
                      <Show when={view() === 'trash'}>
                        <Menu danger label="Drive.DeleteForever" icon="delete" click={() => start('purge')} />
                      </Show>
                      <Show when={view() === 'tasks'}>
                        <Menu danger label="Drive.DeleteTask" icon="delete" click={() => start('deleteTask')} />
                      </Show>
                      <Show when={view() === 'shares'}>
                        <Menu danger label="Drive.Unshare" icon="link" click={() => start('unshare')} />
                      </Show>
                      <Show when={regular() && !vaultRoot()}>
                        <Menu danger label="Drive.Remove" icon="delete" click={() => start('delete')} />
                      </Show>
                    </Section>
                  </Show>
                </Show>
              </>
            )}
          </Show>
          <Show when={action()} keyed>
            {(op) => (
              <Section name={labels[op]}>
                <div class={driveStyles.form}>
                  <Show when={op === 'moveOut'}><p class={driveStyles.hint}>{i18n('Drive.MoveOutHint')}</p></Show>
                  <Show when={op === 'moveIn'}><p class={driveStyles.hint}>{i18n('Drive.MoveInHint')}</p></Show>
                  <Show when={op === 'purge'}><p class={driveStyles.hint}>{i18n('Drive.PermanentSelection')}</p></Show>
                  <Show when={op === 'deleteTask'}><p class={driveStyles.hint}>{i18n('Drive.DeleteTaskHint')}</p></Show>
                  <Show when={op === 'clearTrash'}><p class={driveStyles.hint}>{i18n('Drive.Permanent')}</p></Show>
                  <Show when={op === 'import'}><p class={driveStyles.hint}>{i18n('Drive.ImportHint')}</p></Show>
                  <Show when={requiresPassword(op)}>
                    <p class={driveStyles.hint}>{i18n('Drive.VaultHint')}</p>
                    <InputFieldTsx
                      InputFieldClass={PasswordInputField}
                      label="Drive.Password"
                      maxLength={16}
                      disabled={busy()}
                      instanceRef={(field) => {
                        password = field.input as HTMLInputElement;
                        password.addEventListener('keydown', (event) => {
                          if(event.key === 'Enter') submit();
                        });
                      }}
                    />
                  </Show>
                  <Show when={op === 'share' || op === 'updateShare'}><ShareSettings /></Show>
                  <Show when={op in fields}>
                    <InputFieldTsx plainText label={fields[op as keyof typeof fields]} value={value()} disabled={busy()} onRawInput={setValue} />
                  </Show>
                  <Show when={op === 'import'}>
                    <InputFieldTsx plainText label="Drive.Passcode" onRawInput={setCode} disabled={busy()} />
                    <div class={driveStyles.inline}>
                      <Button label="Drive.Summary" disabled={!value().trim()} click={() => inspect('summary')} />
                      <Button label="Drive.Browse" disabled={!value().trim()} click={() => run(async() => {
                        destination = location();
                        await load(root('shared'), {url: value().trim(), code: code()});
                      })} />
                    </div>
                  </Show>
                  <Show when={op === 'offline'}>
                    <input ref={torrent} type="file" hidden accept=".torrent" onChange={() => {
                      if(torrent.files.length) inspect('torrent', torrent.files[0]);
                      torrent.value = '';
                    }} />
                    <div class={driveStyles.inline}>
                      <Button label="Drive.Torrent" click={() => torrent.click()} />
                      <Button label="Drive.Resolve" disabled={!value().trim()} click={() => inspect('resolve')} />
                    </div>
                  </Show>
                  <Show when={!selected()}>
                    <Show when={info()} keyed>{(data) => <DriveInfo data={data} />}</Show>
                  </Show>
                </div>
                <div class={driveStyles.footer}>
                  <Button label="Cancel" click={clearSelection} />
                  <Button
                    primary={!(op === 'clearTrash' || op === 'delete' || op === 'purge' || op === 'unshare' || op === 'deleteTask')}
                    danger={op === 'clearTrash' || op === 'delete' || op === 'purge' || op === 'unshare' || op === 'deleteTask'}
                    disabled={op in fields && !value().trim()}
                    label={labels[op]}
                    click={submit}
                  />
                </div>
              </Section>
            )}
          </Show>
        </Show>
        <Show when={browsing()}>
          <Section>
            <Menu danger label="Drive.Logout" icon="logout" click={logout} />
          </Section>
        </Show>
      </Show>
    </div>
  );
}
