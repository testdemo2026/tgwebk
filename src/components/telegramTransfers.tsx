import {createMemo, createSignal, For, JSX, onCleanup, onMount, Show} from 'solid-js';
import {render} from 'solid-js/web';
import type {MyMessage} from '@appManagers/appMessagesManager';
import {telegramTransfer, TransferFile} from '@appManagers/utils/messages/telegramTransfer';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {driveClient, DriveItem, DriveResult} from '@lib/files/guangya';
import {transferCommands, TransferRow} from '@lib/files/transferRunner';
import {readPreferences} from '@lib/files/downloadPreferences';
import rootScope from '@lib/rootScope';
import formatBytes from '@helpers/formatBytes';
import FileIcon from '@components/sidebarLeft/tabs/driveFileIcon';
import {IconTsx} from '@components/iconTsx';
import styles from '@components/telegramTransfers.module.scss';

export {startTransfers} from '@lib/files/transferRunner';

const reasons: Record<string, string> = {
  batch: '本次重复', queued: '已在队列', saved: '已转存', content: '内容相同'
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

function remaining(seconds: number) {
  if(seconds < 60) return Math.ceil(seconds) + ' 秒';
  if(seconds < 3600) return Math.ceil(seconds / 60) + ' 分钟';
  return (seconds / 3600).toFixed(1) + ' 小时';
}

export function TransferLine(props: {
  name: string, size: number, position?: number, speed?: number, state: string, detail?: string,
  tone?: string, children?: JSX.Element
}) {
  const bytes = () => Math.min(props.size || Infinity, props.position || 0);
  const percent = () => Math.min(100, Math.floor(bytes() * 100 / props.size));
  return <div class={styles.line} data-tone={props.tone}>
    <FileIcon item={{name: props.name}} />
    <div class={styles.body}>
      <div class={styles.title}><bdi title={props.name}>{props.name}</bdi><strong>{props.state}</strong></div>
      <Show when={props.position != null && props.size > 0}>
        <progress aria-label={props.name} max={props.size} value={bytes()} />
      </Show>
      <small title={props.detail}>
        <Show when={props.position != null && props.size > 0}>{percent()}% · {formatBytes(bytes())} / </Show>
        {props.size ? formatBytes(props.size) : '大小未知'}
        <Show when={props.speed > 0}> · {formatBytes(props.speed)}/s
          <Show when={props.size > bytes()}> · 约 {remaining((props.size - bytes()) / props.speed)}</Show>
        </Show>
        <Show when={props.detail}> · {props.detail}</Show>
      </small>
    </div>
    <div class={styles.actions}>{props.children}</div>
  </div>;
}

export function openTransfers(messages?: MyMessage[], doc = document) {
  const dialog = doc.createElement('dialog');
  dialog.className = styles.dialog;
  doc.body.append(dialog);
  const files = messages?.map(message => telegramTransfer(message)?.file).filter(file => file?.size);
  const dispose = render(() => <TransferPanel dialog={dialog} files={files} excluded={messages?.length - files?.length} />, dialog);
  dialog.addEventListener('close', () => {
    dispose();
    dialog.remove();
  }, {once: true});
  dialog.showModal();
}

const phases: Record<string, string> = {
  download: '从 Telegram 下载', hash: '校验内容', upload: '上传到光鸭', verify: '云盘确认'
};
const tabs = ['jobs', 'failed', 'done', 'skipped', 'records'] as const;
const names = ['进行中', '失败', '已完成', '已跳过', '去重记录'];
type Tab = typeof tabs[number];

export function TransferPanel(props: {dialog?: HTMLDialogElement, files?: TransferFile[], excluded?: number}) {
  let container: HTMLDivElement;
  const session = getAccountSession();
  const client = driveClient(() => !isSessionLeaving(session));
  const call = transferCommands();
  const [adding, setAdding] = createSignal(!!props.files);
  const [mode, setMode] = createSignal<Tab>('jobs');
  const [jobs, setJobs] = createSignal<TransferRow[]>([]);
  const [recent, setRecent] = createSignal<TransferRow[]>([]);
  const [records, setRecords] = createSignal<TransferRow[]>([]);
  const [count, setCount] = createSignal(0);
  const [selected, setSelected] = createSignal<string[]>([]);
  const [query, setQuery] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const user = rootScope.myId;
  const [fast, setFast] = createSignal(true);
  const [force, setForce] = createSignal(false);
  const [checks, setChecks] = createSignal<string[]>();
  const [folders, setFolders] = createSignal<DriveItem[]>([]);
  const [path, setPath] = createSignal<DriveItem[]>([]);
  const [page, setPage] = createSignal(0);
  const [more, setMore] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  const [folderName, setFolderName] = createSignal('');
  const [limit, setLimit] = createSignal(80);
  let storageKey: string;
  let revision = 0;
  const parentId = () => path()[path().length - 1]?.id || '';
  const destination = () => ['我的云盘', ...path().map(item => item.name)].join(' / ');
  const ready = createMemo(() => (props.files || []).filter((_, i) => checks() && !checks()[i]));
  const skipped = () => (props.files?.length || 0) - ready().length;
  const groups = createMemo(() => ({
    jobs: jobs().filter(row => row.status !== 'failed'),
    failed: jobs().filter(row => row.status === 'failed'),
    done: recent().filter(row => row.status === 'done'),
    skipped: recent().filter(row => row.status === 'skipped'),
    records: records()
  }));
  const filtered = createMemo(() => {
    const key = query().trim().toLowerCase();
    return groups()[mode()].filter(row => !key ||
      [row.name, row.peerId, row.destination, row.date && new Date(row.date).toLocaleDateString()].join(' ').toLowerCase().includes(key));
  });
  const running = () => groups().jobs.filter(job => job.status === 'running');
  const paused = () => groups().jobs.filter(job => job.status === 'paused');
  const speed = (phase: string) => formatBytes(running().reduce((sum, job) => sum + (job.phase === phase ? job.speed || 0 : 0), 0));

  async function refresh() {
    const request = ++revision;
    const result = await call({action: 'list', jobsOnly: mode() !== 'records'});
    if(request !== revision) return;
    setJobs(result.jobs);
    setCount(result.count ?? result.records?.length ?? 0);
    if(result.recent) setRecent(result.recent);
    if(result.records) setRecords(result.records);
  }
  async function perform(fn: () => Promise<void>) {
    if(busy()) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch(reason) {
      const code = (reason as Error).message;
      setError(code === 'Expired' ? '请先在云盘管理中登录光鸭云盘' :
        ['Identity', 'AccountChanged'].includes(code) ? '光鸭账号已变化，请重新打开转存窗口' : '操作失败，请重试 · ' + code);
    } finally {
      setBusy(false);
    }
  }
  async function browse(next: DriveItem[], index = 0) {
    const result = folderPage(await client.call({op: 'files', parentId: next[next.length - 1]?.id || '', page: index}));
    setPath(next);
    setPage(index);
    setMore(result.next);
    setFolders(result.folders);
  }
  async function check() {
    const result = await call({action: 'check', files: props.files, force: force()});
    storageKey = 'guangya.destination.' + result.owner + '.' + user;
    setChecks(result.reasons || props.files.map(() => ''));
  }
  async function init() {
    if(!adding()) return refresh();
    await check();
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if(saved.length) {
        await browse(saved);
        return;
      }
    } catch{
      setNotice('上次目录不可用，请重新选择。');
    }
    await browse([]);
  }
  onMount(() => {
    void perform(init);
    let polling = false;
    const timer = setInterval(() => {
      if(isSessionLeaving(session) || container.ownerDocument.defaultView?.closed) props.dialog?.close();
      else if(!adding() && !polling && !busy() && !error() && mode() !== 'records') {
        polling = true;
        void refresh().catch(e => setError(e.message)).finally(() => polling = false);
      }
    }, 1200);
    onCleanup(() => clearInterval(timer));
  });

  function switchTab(tab: Tab) {
    setMode(tab);
    setLimit(80);
    setSelected([]);
    setQuery('');
    setNotice('');
    void perform(refresh);
  }

  function action(type: 'priority' | 'resume' | 'pause' | 'cancel' | 'clear' | 'clearRecent', rows: TransferRow[]) {
    void perform(async() => {
      const prompt = type === 'clear' ? '清除 ' + rows.length + ' 条去重记录？可再次转存，不会删除云盘文件。' :
        type === 'cancel' ? '取消任务并删除本地临时文件？' :
          type === 'clearRecent' ? '清空完成和跳过历史？去重记录与云盘文件会保留。' : '';
      if(prompt && !container.ownerDocument.defaultView.confirm(prompt)) return;
      await call({action: type, ids: rows.map(row => row.id)});
      setSelected([]);
      if(type === 'resume' && mode() === 'failed') setMode('jobs');
      await refresh();
    });
  }
  async function submit() {
    const prefs = await readPreferences(user);
    const result = await call({action: 'add', fast: fast(), part: prefs.partSize, files: props.files, parentId: parentId(), destination: destination(), force: force()});
    try {
      localStorage.setItem(storageKey, JSON.stringify(path().map(({id, name}) => ({id, name}))));
    } catch{}
    setNotice('已加入 ' + (props.files.length - result.skipped) + ' 项，跳过 ' + result.skipped + ' 项。关闭窗口后继续传输。');
    setAdding(false);
    await refresh();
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
  function status(row: TransferRow) {
    if(mode() === 'records') return '已记录';
    if(row.status === 'done') return row.flash ? '秒传完成' : '转存完成';
    if(row.status === 'skipped') return reasons[row.reason];
    if(row.status === 'failed') return '失败';
    if(row.status === 'paused') return '已暂停';
    if(row.retryAt > Date.now()) return '等待重试 · ' + row.attempt + '/5';
    if(!row.started && !row.offset && row.phase === 'download') return '排队中';
    return phases[row.phase];
  }
  const detail = (row: TransferRow) => [row.error, row.fast === false ? '普通' : '高速', row.date && new Date(row.date).toLocaleString(), row.destination || '我的云盘',
    '聊天 ' + row.peerId].filter(Boolean).join(' · ');

  return <div ref={container} class={styles.panel}>
    <header>
      <strong>{adding() ? '保存到光鸭云盘' : 'Telegram 转存'}</strong>
      <Show when={!adding()}><small>↓ {speed('download')}/s　↑ {speed('upload')}/s</small></Show>
      <Show when={props.dialog}><button aria-label="关闭" onClick={() => props.dialog.close()}><IconTsx icon="close" /></button></Show>
    </header>
    <Show when={error()}><p role="alert">{error()} <button onClick={() => perform(init)}>重试</button></p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <fieldset disabled={busy()}>
      <Show when={adding()} fallback={<>
        <nav class={styles.tabs}>
          <For each={tabs}>{(tab, i) => <button aria-pressed={mode() === tab} onClick={() => switchTab(tab)}>
            {names[i()]} {tab === 'records' ? count() : groups()[tab].length}
          </button>}</For>
        </nav>
        <div class={styles.tools}>
          <input type="search" value={query()} placeholder="文件名、目录或聊天 ID" onInput={e => {setQuery(e.currentTarget.value); setLimit(80);}} />
          <Show when={mode() === 'jobs'}>
            <Show when={running().length}><button onClick={() => action('pause', running())}>全部暂停</button></Show>
            <Show when={paused().length}><button onClick={() => action('resume', paused())}>全部继续</button></Show>
          </Show>
          <Show when={mode() === 'failed' && filtered().length}><button onClick={() => action('resume', filtered())}>重试全部</button></Show>
          <Show when={mode() === 'records'}>
            <button disabled={!selected().length} onClick={() => action('clear', records().filter(r => selected().includes(r.id)))}>清除选中 ({selected().length})</button>
            <button disabled={!filtered().length} onClick={() => action('clear', filtered())}>{query() ? '清除筛选结果' : '清除全部'}</button>
          </Show>
          <Show when={mode() === 'done' || mode() === 'skipped'}><button onClick={() => action('clearRecent', [])}>清空历史</button></Show>
          <button aria-label="刷新" title="刷新" onClick={() => perform(refresh)}><IconTsx icon="rotate_right" /></button>
        </div>
        <Show when={mode() === 'records'}><small>清除记录后可以再次转存，云盘文件会保留。</small></Show>
        <section class={styles.rows}>
          <For each={filtered().slice(0, limit())} fallback={<p>{query() ? '没有匹配的文件' : mode() === 'jobs' ? '暂无进行中的任务。在聊天中多选文件，点击云朵图标即可转存。' : '暂无记录'}</p>}>{row =>
            <div class={styles.entry}>
              <Show when={mode() === 'records'}><input type="checkbox" aria-label={row.name} checked={selected().includes(row.id)}
                onChange={e => setSelected(e.currentTarget.checked ? [...selected(), row.id] : selected().filter(id => id !== row.id))} /></Show>
              <TransferLine name={row.name} size={row.size} detail={detail(row)} state={status(row)} tone={row.status}
                position={mode() === 'jobs' ? row.phase === 'download' ? row.offset : row.phase === 'upload' ? row.uploaded : undefined : undefined}
                speed={row.speed}>
                <Show when={mode() === 'jobs' || mode() === 'failed'}>
                  <Show when={row.status === 'running'}>
                    <button title="优先传输" aria-label="优先传输" onClick={() => action('priority', [row])}>↑</button>
                  </Show>
                  <button onClick={() => action(row.status === 'running' ? 'pause' : 'resume', [row])}>{row.status === 'running' ? '暂停' : row.status === 'failed' ? '重试' : '继续'}</button>
                  <button onClick={() => action('cancel', [row])}>取消</button>
                </Show>
                <Show when={mode() === 'records'}><button onClick={() => action('clear', [row])}>清除</button></Show>
              </TransferLine>
            </div>
          }</For>
          <Show when={filtered().length > limit()}><button onClick={() => setLimit(limit() + 80)}>显示更多</button></Show>
        </section>
      </>}>
        <details class={styles.summary}>
          <summary>待转存 {ready().length} 项 · {formatBytes(ready().reduce((n, item) => n + item.size, 0))}
            <Show when={checks() && skipped()}> · 跳过 {skipped()} 项　</Show>
            <Show when={props.excluded}> · 不支持 {props.excluded} 项　</Show><span>查看明细</span></summary>
          <For each={props.files}>{(file, i) =>
            <TransferLine name={file.name} size={file.size} state={reasons[checks()?.[i()]] || '待转存'} />
          }</For>
        </details>
        <div class={styles.tools}>
          <strong>下载方式</strong>
          <button title="按顺序读取分片，降低网络占用" aria-pressed={!fast()} onClick={() => setFast(false)}>普通下载</button>
          <button title="按 Telegram 下载设置并发读取分片" aria-pressed={fast()} onClick={() => setFast(true)}>高速下载</button>
        </div>
        <small>{fast() ? '使用 Telegram 下载设置中的分片大小、并发数与连接上限。' : '逐片下载，减少网络占用。'}两种方式都支持转存续传。</small>
        <label><input type="checkbox" checked={!force()} onChange={e => {
          setForce(!e.currentTarget.checked);
          setChecks(undefined);
          void perform(check);
        }} />跳过已转存文件</label>
        <Show when={force()}><small>本次允许再次保存，排队中和本次选择内的重复项仍会跳过。</small></Show>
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
          <button onClick={() => perform(async() => {await refresh(); setAdding(false);})}>任务和记录</button>
          <button class={styles.primary} disabled={!!error() || !ready().length} onClick={() => perform(submit)}>开始转存 ({ready().length})</button>
        </footer>
      </Show>
    </fieldset>
  </div>;
}
