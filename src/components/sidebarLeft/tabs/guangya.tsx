import {createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {DriveInfo, DrivePreview} from '@components/sidebarLeft/tabs/guangyaPreview';
import Section from '@components/section';
import Row from '@components/rowTsx';
import {IconTsx} from '@components/iconTsx';
import RippleElement from '@components/rippleElement';
import {InputFieldTsx} from '@components/inputFieldTsx';
import {DownloadButton} from '@components/downloadControls';
import icon from '@components/sidebarLeft/tabs/guangya.png';
import styles from '@components/sidebarLeft/tabs/downloadCenter.module.scss';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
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

  function Button(props: {label: LangPackKey, click: () => void, danger?: boolean, primary?: boolean, disabled?: boolean}) {
    return (
      <DownloadButton disabled={busy() || props.disabled} danger={props.danger} primary={props.primary} onClick={props.click}>
        {i18n(props.label)}
      </DownloadButton>
    );
  }

  function Menu(props: {label: LangPackKey, icon: Icon, click: () => void, danger?: boolean}) {
    return (
      <Row disabled={busy()} color={props.danger ? 'danger' : undefined} clickable={() => !busy() && props.click()}>
        <Row.Icon noBackground icon={props.icon} />
        <Row.Title>{i18n(props.label)}</Row.Title>
      </Row>
    );
  }

  function Link(props: {text: string}) {
    return (
      <div class={styles.entry}>
        <bdi dir="ltr">{props.text}</bdi>
        <Button label="CopyLink" click={() => run(async() => {
          await copyTextToClipboard(props.text, undefined, {rethrow: true});
          setMessage('Drive.Copied');
        })} />
      </div>
    );
  }

  function Select(props: {label: LangPackKey, choices: Record<number, LangPackKey> | readonly LangPackKey[], value: number, change: (value: number) => void}) {
    return (
      <label class={driveStyles.control}>
        {i18n(props.label)}
        <select disabled={busy()} value={props.value} onChange={(event) => props.change(Number(event.currentTarget.value))}>
          <For each={Object.keys(props.choices)}>{(key) => (
            <option value={key} selected={+key === props.value}>{I18n.format(props.choices[+key], true)}</option>
          )}</For>
        </select>
      </label>
    );
  }

  function ShareSettings() {
    const change = (update: ShareOptions) => setOptions((prev) => ({...prev, ...update}));
    return (
      <>
        <Select label="Drive.Validity" value={options().validateDuration ?? 604800}
          choices={{86400: 'Drive.Day', 604800: 'Drive.Week', 2592000: 'Drive.Month', 0: 'Drive.Forever'}}
          change={(validateDuration) => change({validateDuration})} />
        <Select label="Drive.Visibility" value={options().shareType ?? 0}
          choices={['Drive.Open', 'Drive.Random', 'Drive.Custom']} change={(shareType) => change({shareType})} />
        <Show when={options().shareType} fallback={i18n('Drive.Public')}>
          <Show when={options().shareType === 2}>
            <InputFieldTsx plainText label="Drive.Custom" value={code()} onRawInput={setCode} disabled={busy()} />
          </Show>
          <label class={driveStyles.control}>
            {i18n('Drive.AutoFill')}
            <input type="checkbox" disabled={busy()} checked={options().autoFillCode}
              onChange={(event) => change({autoFillCode: event.currentTarget.checked})} />
          </label>
        </Show>
        <details>
          <summary>{i18n('Drive.Advanced')}</summary>
          <label class={driveStyles.control}>{i18n('Drive.Traffic')}
            <input type="number" min="0" disabled={busy()} value={options().trafficLimit ?? '0'}
              onInput={(event) => change({trafficLimit: event.currentTarget.value})} />
          </label>
          <label class={driveStyles.control}>{i18n('Drive.Saves')}
            <input type="number" min="0" disabled={busy()} value={options().maxRestoreCount ?? 0}
              onInput={(event) => change({maxRestoreCount: event.currentTarget.valueAsNumber})} />
          </label>
          <label class={driveStyles.control}>{i18n('Drive.DownloadType')}
            <input type="checkbox" disabled={busy()} checked={options().downloadType === 0}
              onChange={(event) => change({downloadType: event.currentTarget.checked ? 0 : 1})} />
          </label>
        </details>
      </>
    );
  }

  function Entry(props: {item: DriveItem, asCard?: boolean}) {
    const item = props.item;
    const [thumbnail, setThumbnail] = createSignal(item.thumbnail);
    const isTask = view() === 'tasks';
    const isShare = view() === 'shares';
    const isVideo = () => !item.folder && previewKind(item) === 'video';
    const browse = item.folder && view() !== 'trash';
    const choose = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest('button');
      if(busy() || (button && button !== event.currentTarget)) return;
      setMessage(undefined);
      if(batch()) {
        setBatch((list) => list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);
      } else if(browse) open(item);
      else setSelected(item);
    };
    if(props.asCard) {
      return (
        <div class={driveStyles.card}>
          <button type="button" class={driveStyles.cardMain} aria-label={item.name} disabled={busy()} onClick={choose}>
            <div class={driveStyles.cardMedia}>
              <Show when={thumbnail()} fallback={<IconTsx icon={driveIcon(item)} />}>
                <img src={thumbnail()} alt="" loading="lazy" decoding="async" onError={() => setThumbnail(undefined)} />
                <Show when={isVideo()}>
                  <span class={driveStyles.playBadge}><IconTsx icon="play_filled" /></span>
                </Show>
              </Show>
            </div>
            <div class={driveStyles.cardName}><bdi dir="auto">{item.name}</bdi></div>
          </button>
          <div class={driveStyles.cardMeta}>
            <span>{item.folder ? i18n('Drive.Folder') : formatBytes(item.size)}</span>
            <Show when={batch()}>
              <input type="checkbox" aria-label={item.name} checked={batch().includes(item)} onChange={() => setBatch((list) => list.includes(item) ? list.filter((other) => other !== item) : [...list, item])} />
            </Show>
            <Show when={browse && !source() && !batch()}>
              <Button label="MultiAccount.More" click={() => setSelected(item)} />
            </Show>
          </div>
        </div>
      );
    }
    return (
      <Row noWrap clickable={isTask && !item.id ? false : choose} disabled={busy()}>
        <Show when={thumbnail()} fallback={<Row.Icon noBackground icon={isTask ? 'clouddownload' : isShare ? 'link' : driveIcon(item)} />}>
          <Row.Media size="40">
            <div class={driveStyles.thumbWrap}>
              <img class={driveStyles.thumb} src={thumbnail()} alt="" loading="lazy" decoding="async" onError={() => setThumbnail(undefined)} />
              <Show when={isVideo()}>
                <span class={driveStyles.playBadge}><IconTsx icon="play_filled" /></span>
              </Show>
            </div>
          </Row.Media>
        </Show>
        <Row.Title><bdi dir="auto">{item.name}</bdi></Row.Title>
        <Row.Subtitle>
          {isTask ? <>{i18n(taskStatus[item.status] || 'Drive.Tasks')} {item.progress != null && item.progress + '%'}{item.size > 0 && ' · ' + formatBytes(item.size)}</> :
            isShare ? item.url : item.folder ? i18n('Drive.Folder') : formatBytes(item.size)}
          {item.updated > 0 && ' · ' + new Date(item.updated * 1000).toLocaleDateString()}
        </Row.Subtitle>
        <Show when={batch()}>
          <Row.RightContent><input type="checkbox" aria-label={item.name} checked={batch().includes(item)} /></Row.RightContent>
        </Show>
        <Show when={browse && !source() && !batch()}>
          <Row.RightContent>
            <Button label="MultiAccount.More" click={() => setSelected(item)} />
          </Row.RightContent>
        </Show>
      </Row>
    );
  }

  return (
    <>
      <Section caption={!signedIn() && (client.persistent ? 'Drive.DesktopHint' : 'Drive.Hint')}>
        <Row>
          <Row.Media size="40"><img src={icon} width="40" height="40" alt="" /></Row.Media>
          <Row.Title>{profile()?.name || i18n('Drive.Guangya')}</Row.Title>
          <Row.Subtitle>
            <Show when={profile()} keyed fallback={signedIn() ? i18n('Drive.Guangya') : i18n('Drive.Login')}>
              {(data) => <>
                {data.vip ? 'VIP' : i18n('Drive.Plan')}
                {data.vip && data.expiry > 0 && ' · ' + new Date(data.expiry * 1000).toLocaleDateString()}
                <Show when={Number(data.total) > 0}>
                  <div>{formatBytes(Number(data.used || 0))} / {formatBytes(Number(data.total))}</div>
                  <progress class={styles.bar} aria-label={I18n.format('Drive.Space', true)} value={Number(data.used || 0)} max={Number(data.total)} />
                </Show>
              </>}
            </Show>
          </Row.Subtitle>
        </Row>
        <Show when={message() || busy() && !qr()}>
          <div role="status" class={styles.entry}>
            {i18n(message() || 'Loading')} {providerCode() && '(' + providerCode() + ')'} {progress() != null && progress() + '%'}
          </div>
        </Show>
        <Show when={!ready() && !busy()}>
          <Button label="Drive.Refresh" click={initialize} />
          <Show when={message() === 'Drive.Storage'}>
            <Button danger label="Drive.Forget" click={logout} />
          </Show>
        </Show>
        <Show when={ready() && !signedIn()}>
          <div class={driveStyles.login}>
            <Show when={scanning()} fallback={
              <>
                <InputFieldTsx plainText label="Drive.Phone" disabled={busy() || sent()} value={phone()} onRawInput={setPhone} autocomplete="tel" />
                <Show when={sent()}>
                  <InputFieldTsx plainText label="Drive.Code" disabled={busy()} onRawInput={setCode} autocomplete="one-time-code" />
                  <Button label="Cancel" click={() => {setSent(false); setCode('');}} />
                </Show>
                <Button primary disabled={!(sent() ? code() : phone()).trim()} label={sent() ? 'Drive.Login' : 'Drive.Send'} click={authenticate} />
                <Button label="Drive.Scan" click={startScan} />
              </>
            }>
              <div>{i18n('Drive.ScanHint')}</div>
              {qr()}
              <Show when={!qr() && !busy()}>
                <Button label="Drive.Refresh" click={startScan} />
              </Show>
              <Button label="Drive.UsePhone" click={stopScan} />
            </Show>
          </div>
        </Show>
      </Section>
      <Show when={signedIn()}>
        <Show when={!source() && !selected() && !action()}>
          <Section>
            <div class={driveStyles.navigation}>
              <For each={Object.keys(navigation) as (keyof typeof navigation)[]}>{(key) =>
                <RippleElement
                  component="button"
                  type="button"
                  class={driveStyles.category}
                  aria-pressed={key === view()}
                  disabled={busy()}
                  onClick={() => switchView(key)}
                >
                  <IconTsx icon={navigation[key]} class={driveStyles.icon} />
                  {i18n(views[key])}
                </RippleElement>
              }</For>
            </div>
            <Show when={vaultRoot()} fallback={<Menu label="Drive.Vault" icon="lock" click={() => start('unlock')} />}>
              <Menu label="Drive.Lock" icon="lock" click={() => switchView('files')} />
            </Show>
            <Show when={view() === 'files' && !source()}>
              <Select label="Drive.Type" choices={categories} value={location().category || 0}
                change={(category) => navigate({...root(), category, orderBy: category ? 3 : 0, sortType: category ? 1 : 0})} />
            </Show>
            <Show when={sortKeys()}>
              <div class={driveStyles.controls}>
                <Select label="Drive.Order" choices={sortKeys()} value={location().orderBy ?? +Object.keys(sortKeys())[0]}
                  change={(orderBy) => navigate({...location(), orderBy, page: 0})} />
                <Button label={(location().sortType ?? +(view() === 'shares')) ? 'Drive.Desc' : 'Drive.Asc'}
                  click={() => navigate({...location(), sortType: 1 - (location().sortType ?? +(view() === 'shares')), page: 0})} />
              </div>
            </Show>
            <Show when={view() === 'vault' || view() === 'files' && !location().category}>
              <input ref={input} type="file" hidden onChange={() => {
                if(input.files.length) upload(input.files[0]);
                input.value = '';
              }} />
              <div class={styles.actions}>
                <Button label="Drive.Upload" click={() => input.click()} />
                <Button label="Drive.New" click={() => start('mkdir')} />
                <Show when={!vaultRoot()}>
                  <Button label="Search" click={() => start('search')} />
                  <Button label="Drive.Import" click={() => start('import')} />
                  <Button label="Drive.Offline" click={() => start('offline')} />
                </Show>
              </div>
            </Show>
            <Show when={view() === 'trash' && items().length}>
              <Button danger label="Drive.ClearTrash" click={() => start('clearTrash')} />
            </Show>
            <Show when={taskId()}>
              <Button label="Drive.CheckTask" click={() => inspect('taskStatus')} />
            </Show>
            <Show when={link()}><Link text={link()} /></Show>
          </Section>
        </Show>
        <Section name={views[view()]} nameRight={!action() && !selected() && <Button label="Drive.Refresh" click={() => run(refresh)} />}>
          <Show when={!action() && !selected() && !source() && view() !== 'tasks' && items().length > 0}>
            <div class={styles.actions}>
              <Show when={batch()} fallback={
                <>
                  <Button label="Drive.Batch" click={() => setBatch([])} />
                  <Show when={regular() || view() === 'shared'}>
                    <Button label={grid() ? 'Drive.List' : 'Drive.Grid'} click={() => setGrid((v) => !v)} />
                  </Show>
                </>
              }>
                <Button label="Drive.All" click={() => setBatch(items())} />
                <Button label="Cancel" click={clearSelection} />
                <Button label="MultiAccount.More" disabled={!batch().length} click={() => setSelected(batch()[0])} />
                {i18n('Drive.Chosen', [String(batch().length)])}
              </Show>
            </div>
          </Show>
          <Show when={view() === 'tasks' && !selected() && !action()}>
            <div class={styles.actions}>
              <Button label="Drive.Offline" click={() => start('offline')} />
              <Button label="Drive.Recent" disabled={!location().completed} click={() => switchView('tasks')} />
              <Button label="Downloads.Completed" disabled={location().completed} click={() => switchView('tasks', true)} />
            </div>
          </Show>
          <Show when={folder() || location().query}>
            <div class={styles.entry}><bdi dir="auto">{location().query || location().path.map((part) => part.name).join(' / ')}</bdi></div>
          </Show>
          <Show when={info()} keyed>{(data) => <DriveInfo data={data} />}</Show>
          <Show when={selected()} keyed>
            {(item) => (
              <>
                <div class={styles.entry}><bdi dir="auto">{chosen().map((file) => file.name).join(' · ')}</bdi></div>
                <Show when={!action()}>
                  <div class={styles.actions}>
                    <Button label="Drive.BackToList" click={clearSelection} />
                    <Show when={(regular() || view() === 'shared') && !multiple() && !item.folder && previewableSiblings().length > 1}>
                      <Button label="Downloads.Previous" disabled={previewableSiblings().indexOf(item) <= 0} click={() => stepPreview(-1)} />
                      <Button label="Downloads.Next" disabled={previewableSiblings().indexOf(item) >= previewableSiblings().length - 1} click={() => stepPreview(1)} />
                    </Show>
                  </div>
                  <Show when={view() === 'trash'}>
                    <Menu label="Drive.Restore" icon="undo" click={() => start('recycle')} />
                    <Menu danger label="Drive.DeleteForever" icon="delete" click={() => start('purge')} />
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
                    <Menu danger label="Drive.DeleteTask" icon="delete" click={() => start('deleteTask')} />
                  </Show>
                  <Show when={view() === 'shares'}>
                    <Show when={!multiple()}>
                      <Show when={item.url}><Link text={[item.url, item.code].filter(Boolean).join(' ')} /></Show>
                      <Menu label="Drive.UpdateShare" icon="edit" click={() => start('updateShare')} />
                    </Show>
                    <Menu danger label="Drive.Unshare" icon="link" click={() => start('unshare')} />
                  </Show>
                  <Show when={(regular() || view() === 'shared') && !multiple() && !item.folder}>
                    <Show when={previewKind(item)}>
                      <DrivePreview item={item} client={client} share={location().ref} locked={lock} />
                    </Show>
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
                    <Menu label={vaultRoot() ? 'Drive.MoveOut' : 'Drive.MoveIn'} icon="lock"
                      click={() => start(vaultRoot() ? 'moveOut' : 'moveIn')} />
                    <Show when={!vaultRoot()}>
                      <Menu label="Drive.Share" icon="link" click={() => start('share')} />
                      <Menu danger label="Drive.Remove" icon="delete" click={() => start('delete')} />
                    </Show>
                  </Show>
                  <Button label="Cancel" click={clearSelection} />
                </Show>
              </>
            )}
          </Show>
          <Show when={action()} keyed>
            {(op) => (
              <div class={styles.entry}>
                <Show when={op === 'moveOut'}>{i18n('Drive.MoveOutHint')}</Show>
                <Show when={op === 'moveIn'}>{i18n('Drive.MoveInHint')}</Show>
                <Show when={op === 'purge'}>{i18n('Drive.PermanentSelection')}</Show>
                <Show when={op === 'deleteTask'}>{i18n('Drive.DeleteTaskHint')}</Show>
                <Show when={requiresPassword(op)}>
                  {i18n('Drive.VaultHint')}
                  <label class={driveStyles.control}>{i18n('Drive.Password')}
                    <input ref={password} type="password" autocomplete="off" disabled={busy()} maxLength={16}
                      onKeyDown={(event) => {if(event.key === 'Enter') submit();}} />
                  </label>
                </Show>
                <Show when={op === 'clearTrash'}>{i18n('Drive.Permanent')}</Show>
                <Show when={op === 'share' || op === 'updateShare'}><ShareSettings /></Show>
                <Show when={op === 'offline'}>
                  <input ref={torrent} type="file" hidden accept=".torrent" onChange={() => {
                    if(torrent.files.length) inspect('torrent', torrent.files[0]);
                    torrent.value = '';
                  }} />
                  <Button label="Drive.Torrent" click={() => torrent.click()} />
                  <Button label="Drive.Resolve" disabled={!value().trim()} click={() => inspect('resolve')} />
                </Show>
                <Show when={op === 'import'}>{i18n('Drive.ImportHint')}</Show>
                <Show when={op in fields}>
                  <InputFieldTsx plainText label={fields[op as keyof typeof fields]} value={value()} disabled={busy()} onRawInput={setValue} />
                </Show>
                <Show when={op === 'import'}>
                  <Button label="Drive.Summary" disabled={!value().trim()} click={() => inspect('summary')} />
                  <Button label="Drive.Browse" disabled={!value().trim()} click={() => run(async() => {
                    destination = location();
                    await load(root('shared'), {url: value().trim(), code: code()});
                  })} />
                  <InputFieldTsx plainText label="Drive.Passcode" onRawInput={setCode} disabled={busy()} />
                </Show>
                <div class={styles.actions}>
                  <Button label="Cancel" click={clearSelection} />
                  <Button
                    danger={op === 'clearTrash' || op === 'delete' || op === 'purge' || op === 'unshare' || op === 'deleteTask'}
                    disabled={op in fields && !value().trim()}
                    label={labels[op]}
                    click={submit}
                  />
                </div>
              </div>
            )}
          </Show>
          <Show when={!selected() && !action()}>
            <Show when={source()} keyed>
              {(pending) => (
                <div class={styles.entry}>
                  {i18n(labels[pending.op])} · <bdi>{pending.items.map((item) => item.name).join(' · ')}</bdi>
                  <div class={styles.actions}>
                    <Button label="Cancel" click={() => finishPick(false)} />
                    <Button label="Drive.Here" click={() => finishPick(true)} />
                  </div>
                </div>
              )}
            </Show>
            <Show when={folder()}>
              <Menu label="Drive.Parent" icon="arrow_up" click={() => navigate({...location(), page: 0, path: location().path.slice(0, -1)})} />
            </Show>
            <Show when={skipped() > 0}>
              <div role="status" class={styles.entry}>{i18n('Drive.Skipped', [String(skipped())])}</div>
            </Show>
            <Show when={grid() && !source() && (regular() || view() === 'shared') && items().length > 0} fallback={
              <For each={source() ? items().filter((item) => item.folder && !source().items.some((file) => item.id === file.id)) : items()} fallback={
                <Show when={!busy() && (!message() || message() === 'Drive.Submitted')}>
                  <div class={styles.entry}>{i18n('Drive.Empty')}</div>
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
            <div class={styles.actions}>
              <Show when={location().page > 0}>
                <Button label="Downloads.Previous" click={() => navigate({...location(), page: location().page - 1})} />
              </Show>
              <Show when={view() === 'tasks' ? !!cursor() : hasNext()}>
                <Button label="Downloads.Next" click={() => navigate({
                  ...location(), page: location().page + 1,
                  cursors: cursor() ? [...(location().cursors || []).slice(0, location().page), cursor()] : undefined
                })} />
              </Show>
            </div>
          </Show>
        </Section>
        <Section>
          <Menu label="Drive.Logout" icon="logout" click={logout} />
        </Section>
      </Show>
    </>
  );
}
