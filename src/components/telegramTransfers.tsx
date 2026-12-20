import {createMemo, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {render} from 'solid-js/web';
import type {MyMessage} from '@appManagers/appMessagesManager';
import {telegramTransfer, TransferFile} from '@appManagers/utils/messages/telegramTransfer';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {driveClient, DriveItem, DriveResult, DriveSettings} from '@lib/files/guangya';
import {transferCommands} from '@lib/files/transferRunner';
import {offerParallelDownload} from '@lib/files/downloadMode';
import {readPreferences} from '@lib/files/downloadPreferences';
import {fileKind} from '@appManagers/utils/messages/exportChat';
import getPeerTitleText from '@components/wrappers/getPeerTitleText';
import {hideToast, toast} from '@components/toast';
import rootScope from '@lib/rootScope';
import formatBytes from '@helpers/formatBytes';
import {TransferLine} from '@components/transferLine';
import FileIcon from '@components/sidebarLeft/tabs/driveFileIcon';
import {IconTsx} from '@components/iconTsx';
import styles from '@components/telegramTransfers.module.scss';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';

export {restoreTransfers} from '@lib/files/transferRunner';

const reasons: Record<string, string> = {
  batch: '本次重复', queued: '已在队列', saved: '已转存'
};

export function folderPage(result: DriveResult, exclude: DriveItem[] = []) {
  return {
    next: result.items.length + (result.hidden || 0) + (result.skipped || 0) >= 50,
    folders: result.items.filter(item => item.folder && !exclude.some(file => file.id === item.id))
  };
}

export function DriveFolders(props: {path: DriveItem[], folders: DriveItem[], root: string, browse: (next: DriveItem[]) => void, busy: boolean}) {
  return <div class={styles.folders}>
    <nav aria-label="保存路径">
      <For each={[{name: props.root}, ...props.path]}>{(folder, index) => <>
        <Show when={index()}>/</Show>
        <button type="button" disabled={props.busy} onClick={() => props.browse(props.path.slice(0, index()))}>{folder.name}</button>
      </>}</For>
    </nav>
    <section>
      <For each={props.folders} fallback={<p>{props.busy ? '正在读取目录…' : '此页没有子文件夹'}</p>}>{folder =>
        <button type="button" disabled={props.busy} onClick={() => props.browse([...props.path, folder])}>
          <FileIcon item={folder} /><bdi>{folder.name}</bdi><span>›</span>
        </button>
      }</For>
    </section>
  </div>;
}

const categories = {Video: '视频', Image: '图片', Audio: '音频', Archive: '压缩包', Document: '文档', Other: '其他'};

export function transferCategory(file: TransferFile) {
  if(/\.(exe|msi|apk|apks|xapk|dmg|pkg|ipa|deb|rpm|appimage)$/i.test(file.name) ||
    file.mime === 'application/vnd.android.package-archive') return '应用程序';
  if(file.mime === 'application/pdf' || /\.(srt|ass|vtt|ods|odp|mobi|azw3)$/i.test(file.name)) return '文档';
  return categories[fileKind(file.name, file.mime)];
}

async function organize(files: TransferFile[], settings: DriveSettings) {
  const titles = new Map<PeerId, string>();
  if(settings.telegramByChat) {
    await Promise.all([...new Set(files.map(file => file.peerId))].map(async peerId => {
      const title = await getPeerTitleText({peerId, plainText: true}).catch(() => '');
      const clean = Array.from(title.normalize().replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').trim()).slice(0, 80).join('').replace(/[. ]+$/, '');
      titles.set(peerId, clean || '聊天 ' + peerId);
    }));
  }
  return files.map(file => ({...file, folders: [titles.get(file.peerId), settings.telegramByType && transferCategory(file)].filter(Boolean)}));
}

export async function transferDestination(call: ReturnType<typeof transferCommands>) {
  const user = rootScope.myId;
  const {owner} = await call({action: 'identity'});
  const key = 'guangya.destination.' + owner + '.' + user;
  const path: DriveItem[] = JSON.parse(localStorage.getItem(key) || 'null');
  return {path, key};
}

function transferError(code: string) {
  if(code === 'Expired') return '请先在云盘管理中登录光鸭云盘';
  if(code === 'Directory') return '转存目录不可用，请在光鸭云盘的 Telegram 设置中重新选择';
  if(['Identity', 'AccountChanged'].includes(code)) return '光鸭账号已变化，请重新打开转存窗口';
  return '转存失败，请重试 · ' + code;
}

async function enqueue(call: ReturnType<typeof transferCommands>, files: TransferFile[], settings: DriveSettings, path?: DriveItem[]) {
  const user = rootScope.myId;
  const fast = offerParallelDownload(user);
  const [prefs, items] = await Promise.all([fast ? readPreferences(user) : undefined, organize(files, settings)]);
  return call({action: 'add', organize: true, path, stream: settings.telegramStream, fast, part: prefs?.partSize,
    files: items, force: !settings.telegramDedup});
}

export function openTransfers(messages: MyMessage[], doc = document) {
  const files = messages.map(message => telegramTransfer(message)?.file).filter(file => file?.size);
  const managers = bindManagersToSession(rootScope.managers);
  const session = getAccountSession();
  const settings = driveClient(() => !isSessionLeaving(session)).loadSettings();
  if(!files.length) return toast('所选消息没有可转存的文件');
  if(!settings.telegramConfirm) {
    const call = transferCommands();
    const pending = window.setTimeout(() => {
      if(!isSessionLeaving(session)) toast('正在准备转存…');
    }, 500);
    void transferDestination(call).then(({path}) => enqueue(call, files, settings, path)).then(result => {
      if(isSessionLeaving(session)) return;
      const skipped = result.skipped || 0;
      const content = doc.createElement('span');
      const queued = files.length - skipped;
      content.append(queued ? '已加入转存队列 ' + queued + ' 项' + (skipped ? ' · 跳过 ' + skipped + ' 项' : '') :
        skipped === 1 ? reasons[result.reasons?.[0]] || '已跳过' : '已跳过 ' + skipped + ' 个重复文件');
      const view = doc.createElement('button');
      view.type = 'button';
      view.className = styles.view;
      view.textContent = '查看';
      view.onclick = () => {
        hideToast();
        void import('@components/sidebarLeft/tabs/downloadPopup').then(({default: show}) => show(managers));
      };
      content.append(view);
      toast(content);
    }).catch(error => {
      if(!isSessionLeaving(session)) toast(transferError(error.message));
    }).finally(() => clearTimeout(pending));
    return;
  }
  const dialog = doc.createElement('dialog');
  dialog.className = styles.dialog;
  doc.body.append(dialog);
  const dispose = render(() => <TransferPanel dialog={dialog} files={files} excluded={messages.length - files.length} />, dialog);
  dialog.addEventListener('close', () => {
    dispose();
    dialog.remove();
  }, {once: true});
  dialog.showModal();
}

export function TransferPanel(props: {dialog?: HTMLDialogElement, files?: TransferFile[], excluded?: number, picker?: {key: string, save: (path: DriveItem[]) => void}}) {
  let container: HTMLDivElement;
  const session = getAccountSession();
  const client = driveClient(() => !isSessionLeaving(session));
  const call = transferCommands();
  const [notice, setNotice] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const settings = client.loadSettings();
  const [stream, setStream] = createSignal(settings.telegramStream);
  const [force, setForce] = createSignal(!settings.telegramDedup);
  const [checks, setChecks] = createSignal<string[]>();
  const [folders, setFolders] = createSignal<DriveItem[]>([]);
  const [path, setPath] = createSignal<DriveItem[]>([]);
  const [page, setPage] = createSignal(0);
  const [more, setMore] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  const [folderName, setFolderName] = createSignal('');
  const parentId = () => path()[path().length - 1]?.id || '';
  const ready = createMemo(() => (props.files || []).filter((_, i) => checks() && !checks()[i]));
  const skipped = () => (props.files?.length || 0) - ready().length;
  async function perform(fn: () => Promise<void>) {
    if(busy()) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch(reason) {
      setError(transferError((reason as Error).message));
    } finally {
      setBusy(false);
    }
  }
  async function browse(next: DriveItem[], index = 0) {
    const result = folderPage(await client.call({op: 'files', parentId: next[next.length - 1]?.id || '', page: index}));
    const changed = (next[next.length - 1]?.id || '') !== parentId();
    setPath(next);
    setPage(index);
    setMore(result.next);
    setFolders(result.folders);
    if(changed || !checks()) {
      setChecks(undefined);
      await check();
    }
  }
  async function check() {
    if(props.picker) return;
    const result = await call({action: 'check', files: props.files, force: force(), parentId: parentId()});
    setChecks(result.reasons || props.files.map(() => ''));
  }
  async function init() {
    const saved = await transferDestination(call);
    if(props.picker && saved.key !== props.picker.key) throw new Error('AccountChanged');
    const initial = saved.path || (props.picker ? [] : (await call({action: 'root'})).path || []);
    try {
      await browse(initial);
    } catch(reason) {
      if(!initial.length) throw reason;
      setNotice('上次目录不可用，请重新选择。');
      await browse([]);
    }
  }
  onMount(() => {
    void perform(init);
    const timer = setInterval(() => {
      if(isSessionLeaving(session) || container.ownerDocument.defaultView?.closed) props.dialog?.close();
    }, 1200);
    onCleanup(() => clearInterval(timer));
  });

  async function submit() {
    const result = await enqueue(call, props.files, {...settings, telegramStream: stream(), telegramDedup: !force()}, path());
    props.dialog?.close();
    toast('已加入 ' + (props.files.length - result.skipped) + ' 项，跳过 ' + result.skipped + ' 项。可在传输中心查看。');
  }
  async function saveFolder() {
    await call({action: 'identity'});
    const folders = path().map(({id, name}) => ({id, name}));
    localStorage.setItem(props.picker.key, JSON.stringify(folders));
    props.picker.save(folders);
  }
  async function mkdir() {
    const name = folderName().trim();
    if(!name || /[\\/]/.test(name)) throw new Error('请输入有效的文件夹名称');
    const {folderId} = await client.call({op: 'mkdir', parentId: parentId(), name});
    setCreating(false);
    setFolderName('');
    if(folderId) await browse([...path(), {id: folderId, name}]);
    else await browse(path());
  }
  return <div ref={container} class={styles.panel}>
    <Show when={!props.picker}><header>
      <strong>保存到光鸭云盘</strong>
      <Show when={props.dialog}><button aria-label="关闭" onClick={() => props.dialog.close()}><IconTsx icon="close" /></button></Show>
    </header></Show>
    <Show when={error()}><p role="alert">{error()} <button onClick={() => perform(init)}>重试</button></p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <fieldset disabled={busy()}>
      <Show when={!props.picker}>
        <details class={styles.summary}>
          <summary>待转存 {ready().length} 项 · {formatBytes(ready().reduce((n, item) => n + item.size, 0))}
            <Show when={checks() && skipped()}> · 跳过 {skipped()} 项　</Show>
            <Show when={props.excluded}> · 不支持 {props.excluded} 项　</Show><span>查看明细</span></summary>
          <For each={props.files}>{(file, i) =>
            <TransferLine name={file.name} size={file.size} state={reasons[checks()?.[i()]] || '待转存'} />
          }</For>
        </details>
        <div class={styles.tools}>
          <strong>转存方式</strong>
          <button aria-pressed={!stream()} onClick={() => setStream(false)}>下载后上传</button>
          <button aria-pressed={stream()} onClick={() => setStream(true)}>边下边传</button>
        </div>
        <small>{stream() ? '超过 5 MiB 的文件分片上传，跳过秒传，仍需完整临时空间。较小文件按原方式转存。' :
          '下载完成后校验内容，优先尝试秒传。'}</small>
        <label><input type="checkbox" checked={!force()} onChange={e => {
          setForce(!e.currentTarget.checked);
          setChecks(undefined);
          void perform(check);
        }} />跳过已转存文件</label>
        <Show when={force()}><small>本次允许再次保存，排队中和本次选择内的重复项仍会跳过。</small></Show>
        <small>本次目录下将按{[settings.telegramByChat && '聊天名称', settings.telegramByType && '文件类型'].filter(Boolean).join(' / ') || '原目录'}保存，不更改默认位置。</small>
      </Show>
      <div class={styles.tools}><strong>保存位置</strong>
        <button onClick={() => setCreating(!creating())}>＋ 新建文件夹</button>
      </div>
      <Show when={creating()}><div class={styles.tools}>
        <input aria-label="文件夹名称" placeholder="输入文件夹名称" value={folderName()} onInput={e => setFolderName(e.currentTarget.value)}
          onKeyDown={e => {if(e.key === 'Enter') void perform(mkdir);}} />
        <button onClick={() => perform(mkdir)}>创建并进入</button>
      </div></Show>
      <DriveFolders path={path()} root="我的云盘" folders={folders()} busy={busy()} browse={next => perform(() => browse(next))} />
      <Show when={page() || more()}><div class={styles.tools}>
        <button disabled={!page()} onClick={() => perform(() => browse(path(), page() - 1))}>上一页</button>
        <button disabled={!more()} onClick={() => perform(() => browse(path(), page() + 1))}>下一页</button>
      </div></Show>
      <footer>
        <Show when={!props.picker} fallback={<button class={styles.primary} disabled={!!error()} onClick={() => perform(saveFolder)}>使用此目录</button>}>
          <button class={styles.primary} disabled={!!error() || !ready().length} onClick={() => perform(submit)}>开始转存 ({ready().length})</button>
        </Show>
      </footer>
    </fieldset>
  </div>;
}
