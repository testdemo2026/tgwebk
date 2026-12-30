import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {IconTsx} from '@components/iconTsx';
import RippleElement from '@components/rippleElement';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';
import formatBytes from '@helpers/formatBytes';
import {I18n, i18n, type LangPackKey} from '@lib/langPack';
import type {
  DriveDirectLinkLog,
  DriveItem,
  DriveResult,
  DriveTrafficPoint,
  DriveTrafficStats
} from '@lib/files/guangya';

type TrafficKind = 'direct' | 'share';
type ViewMode = 'day' | 'month';
type LimitUnit = 'MB' | 'GB' | 'TB';
type LimitDraft = {amount: string, unit: LimitUnit};

const UNIT_BYTES: Record<LimitUnit, number> = {
  MB: 1024 * 1024,
  GB: 1024 * 1024 * 1024,
  TB: 1024 * 1024 * 1024 * 1024
};
const UNITS: LimitUnit[] = ['MB', 'GB', 'TB'];

function toDateInput(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function defaultRange(): [string, string] {
  const end = new Date();
  const start = new Date(end.getTime() - 29 * 86400 * 1000);
  return [toDateInput(start), toDateInput(end)];
}

function formatDateDot(value: number, withTime = false) {
  if(!value) return '–';
  const ms = value > 1e12 ? value : value * 1000;
  const date = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  const base = `${date.getFullYear()}.${two(date.getMonth() + 1)}.${two(date.getDate())}`;
  if(!withTime) return base;
  const timeText = I18n.getTimeFormat() === 'h12' ?
    I18n.formatDateTime(date, {hour: '2-digit', minute: '2-digit'}) :
    (I18n.timeFormatVersion(), `${two(date.getHours())}:${two(date.getMinutes())}`);
  return `${base} ${timeText}`;
}

function formatTrafficBytes(bytes: number) {
  if(!bytes || bytes <= 0) return '0 B';
  return formatBytes(bytes, 2);
}

function bytesToLimitDraft(bytes: number): LimitDraft {
  if(!bytes || bytes <= 0) return {amount: '', unit: 'GB'};
  for(const unit of ['TB', 'GB', 'MB'] as LimitUnit[]) {
    const step = UNIT_BYTES[unit];
    if(bytes >= step && bytes % step === 0) {
      return {amount: String(bytes / step), unit};
    }
  }
  return {amount: String(Math.max(1, Math.round(bytes / UNIT_BYTES.MB))), unit: 'MB'};
}

function draftToBytes(draft: LimitDraft) {
  if(!draft.amount.trim()) return 0;
  return Number(draft.amount) * UNIT_BYTES[draft.unit];
}

function validateLimit(draft: LimitDraft): LangPackKey | undefined {
  if(!draft.amount) return undefined;
  if(!/^\d+$/.test(draft.amount)) return 'Drive.LimitDigitsOnly';
  if(Number(draft.amount) === 0) return 'Drive.LimitPositiveInt';
  return undefined;
}

const fileSourceKeys: Record<number, LangPackKey> = {
  0: 'Drive.FileSourceUpload',
  1: 'Drive.FileSourceSave',
  2: 'Drive.FileSourceCloud'
};

const emptyStats: DriveTrafficStats = {
  totalRemained: 0,
  totalTraffic: 0,
  totalUsed: 0,
  usedLastDay: 0,
  usedThisMonth: 0,
  callsLastDay: 0,
  purchaseRemainedTraffic: 0,
  rewardRemainedTraffic: 0,
  purchaseTotalTraffic: 0,
  rewardTotalTraffic: 0,
  statistics: []
};

export function WebkDropdown<T extends string>(props: {
  value: T,
  options: readonly {value: T, label: string | HTMLElement}[],
  icon?: Icon,
  disabled?: boolean,
  dropUp?: boolean,
  class?: string,
  ariaLabel?: string,
  onChange: (value: T) => void
}) {
  const [open, setOpen] = createSignal(false);
  let wrapRef: HTMLDivElement;

  createEffect(() => {
    if(!open()) return;
    const onDown = (event: PointerEvent) => {
      if(wrapRef && !wrapRef.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if(event.key === 'Escape') setOpen(false);
    };
    const doc = wrapRef?.ownerDocument || document;
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey, true);
    });
  });

  const activeLabel = () => props.options.find((opt) => opt.value === props.value)?.label ?? props.value;

  return (
    <div class={props.class ? `${driveStyles.viewSelect} ${props.class}` : driveStyles.viewSelect} ref={wrapRef}>
      <RippleElement component="button" type="button" class={driveStyles.viewSelectBtn}
        classList={{[driveStyles.viewSelectBtnOpen]: open()}}
        disabled={props.disabled}
        aria-label={props.ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => setOpen((prev) => !prev)}>
        <Show when={props.icon}><IconTsx icon={props.icon} /></Show>
        <span>{activeLabel()}</span>
        <IconTsx icon="down" class={driveStyles.viewSelectCaret} />
      </RippleElement>
      <Show when={open()}>
        <div class={driveStyles.viewSelectMenu} classList={{[driveStyles.viewSelectMenuUp]: props.dropUp}} role="listbox">
          <For each={props.options}>{(opt) => {
            const active = () => opt.value === props.value;
            return (
              <RippleElement component="button" type="button" role="option" aria-selected={active()}
                class={driveStyles.menuEntry}
                classList={{[driveStyles.viewSelectActive]: active()}}
                onClick={() => {
                  props.onChange(opt.value);
                  setOpen(false);
                }}>
                <span class={driveStyles.menuLabel}>{opt.label}</span>
                <Show when={active()}>
                  <IconTsx icon="check" class={driveStyles.viewSelectCheck} />
                </Show>
              </RippleElement>
            );
          }}</For>
        </div>
      </Show>
    </div>
  );
}

function TrafficChart(props: {points: DriveTrafficPoint[]}) {
  const [hoverIndex, setHoverIndex] = createSignal<number>();
  const width = 760;
  const height = 240;
  const pad = {top: 18, right: 20, bottom: 32, left: 64};
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const maxTraffic = createMemo(() => {
    const peak = props.points.reduce((max, point) => Math.max(max, point.traffic), 0);
    return peak > 0 ? peak * 1.15 : 1024;
  });

  const coords = createMemo(() => {
    const list = props.points;
    if(!list.length) return [];
    const max = maxTraffic();
    return list.map((point, index) => {
      const x = pad.left + (list.length === 1 ? innerW / 2 : (index / (list.length - 1)) * innerW);
      const y = pad.top + innerH - (point.traffic / max) * innerH;
      return {x, y, point};
    });
  });

  const linePath = createMemo(() => {
    const pts = coords();
    if(!pts.length) return '';
    return pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  });

  const areaPath = createMemo(() => {
    const pts = coords();
    if(!pts.length) return '';
    const baseY = (pad.top + innerH).toFixed(1);
    const first = pts[0];
    const last = pts[pts.length - 1];
    return `${linePath()} L${last.x.toFixed(1)},${baseY} L${first.x.toFixed(1)},${baseY} Z`;
  });

  const yTicks = createMemo(() => {
    const max = maxTraffic();
    return [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      value: max * ratio,
      y: pad.top + innerH - ratio * innerH
    }));
  });

  const xTickIndices = createMemo(() => {
    const len = props.points.length;
    if(!len) return [];
    if(len <= 7) return props.points.map((_, i) => i);
    const step = Math.ceil((len - 1) / 6);
    const indices: number[] = [];
    for(let i = 0; i < len; i += step) indices.push(i);
    if(indices[indices.length - 1] !== len - 1) indices.push(len - 1);
    return indices;
  });

  const activePoint = () => {
    const idx = hoverIndex();
    return idx != null ? coords()[idx] : undefined;
  };

  return (
    <div class={driveStyles.chartWrap} onMouseLeave={() => setHoverIndex(undefined)}>
      <Show when={props.points.length} fallback={
        <div class={driveStyles.chartEmpty}>{i18n('Drive.NoUsageData')}</div>
      }>
        <svg class={driveStyles.chartSvg} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id="driveTrafficArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--primary-color)" stop-opacity="0.28" />
              <stop offset="100%" stop-color="var(--primary-color)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <For each={yTicks()}>{(tick) => (
            <>
              <line x1={pad.left} x2={width - pad.right} y1={tick.y} y2={tick.y} class={driveStyles.chartGrid} />
              <text x={pad.left - 8} y={tick.y + 4} text-anchor="end" class={driveStyles.chartAxisText}>
                {formatTrafficBytes(tick.value)}
              </text>
            </>
          )}</For>
          <path d={areaPath()} fill="url(#driveTrafficArea)" />
          <path d={linePath()} class={driveStyles.chartLine} />
          <Show when={activePoint()} keyed>{(active) => (
            <>
              <line x1={active.x} x2={active.x} y1={pad.top} y2={pad.top + innerH} class={driveStyles.chartGuide} />
              <circle cx={active.x} cy={active.y} r="4.5" class={driveStyles.chartDot} />
            </>
          )}</Show>
          <For each={xTickIndices()}>{(index) => {
            const pt = () => coords()[index];
            return (
              <Show when={pt()}>
                <text x={pt().x} y={height - 10} text-anchor="middle" class={driveStyles.chartAxisText}>
                  {pt().point.date.length >= 10 ? pt().point.date.slice(5) : pt().point.date}
                </text>
              </Show>
            );
          }}</For>
          <For each={coords()}>{(pt, index) => {
            const slotW = coords().length > 1 ? innerW / (coords().length - 1) : innerW;
            return (
              <rect
                x={Math.max(pad.left, pt.x - slotW / 2)}
                y={pad.top}
                width={slotW}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(index())}
              />
            );
          }}</For>
        </svg>
        <Show when={activePoint()} keyed>{(active) => (
          <div class={driveStyles.chartTooltip}
            style={{
              left: `${Math.min(72, Math.max(8, (active.x / width) * 100))}%`
            }}>
            <strong>{active.point.date}</strong>
            <div><span>{i18n('Drive.ChartTraffic')}</span><b>{formatTrafficBytes(active.point.traffic)}</b></div>
            <div><span>{i18n('Drive.ChartCalls')}</span><b>{i18n('Drive.CallsCount', [String(active.point.count)])}</b></div>
          </div>
        )}</Show>
      </Show>
    </div>
  );
}

export function TrafficPanel(props: {
  kind: TrafficKind,
  call: (args: any) => Promise<DriveResult>,
  onOpenShareLogs: () => void,
  onOpenFileLocation: (item: DriveItem) => void,
  onNotify: (key: LangPackKey) => void
}) {
  const [range, setRange] = createSignal<[string, string]>(defaultRange());
  const [viewMode, setViewMode] = createSignal<ViewMode>('day');
  const [stats, setStats] = createSignal<DriveTrafficStats>(emptyStats);
  const [error, setError] = createSignal(false);

  const [modal, setModal] = createSignal<'logs' | 'limits'>();
  const [modalLoading, setModalLoading] = createSignal(false);
  const [logRange, setLogRange] = createSignal<[string, string]>(defaultRange());
  const [logRows, setLogRows] = createSignal<DriveDirectLinkLog[]>([]);
  const [savedLimits, setSavedLimits] = createSignal<{dailyLimit: number, dailyIpLimit: number}>();
  const [dailyDraft, setDailyDraft] = createSignal<LimitDraft>({amount: '', unit: 'GB'});
  const [dailyIpDraft, setDailyIpDraft] = createSignal<LimitDraft>({amount: '', unit: 'GB'});
  const [savingLimits, setSavingLimits] = createSignal(false);

  const today = toDateInput(new Date());
  const bizType = () => props.kind === 'direct' ? 8 : 15;
  let seq = 0;

  async function fetchStats() {
    const id = ++seq;
    const [startDate, endDate] = range();
    setError(false);
    try {
      const result = await props.call({
        op: 'trafficStats',
        bizType: bizType(),
        groupBy: viewMode() === 'month' ? 1 : 0,
        startDate,
        endDate
      });
      if(id !== seq) return;
      setStats(result.traffic || emptyStats);
    } catch{
      if(id !== seq) return;
      setError(true);
    }
  }

  createEffect(() => {
    props.kind;
    range();
    viewMode();
    void fetchStats();
  });

  async function fetchLogs(nextRange = logRange()) {
    setModalLoading(true);
    try {
      const result = await props.call({
        op: 'directLinkLogs',
        page: 0,
        startDate: nextRange[0],
        endDate: nextRange[1]
      });
      setLogRows(result.logs || []);
    } catch{
      setLogRows([]);
    } finally {
      setModalLoading(false);
    }
  }

  function openLogs() {
    setModal('logs');
    setLogRows([]);
    void fetchLogs(logRange());
  }

  async function openLimits() {
    setModal('limits');
    setModalLoading(true);
    setSavedLimits(undefined);
    try {
      const result = await props.call({op: 'directLinkLimits'});
      const dailyLimit = Number(result.dailyLimit || 0);
      const dailyIpLimit = Number(result.dailyIpLimit || 0);
      setSavedLimits({dailyLimit, dailyIpLimit});
      setDailyDraft(bytesToLimitDraft(dailyLimit));
      setDailyIpDraft(bytesToLimitDraft(dailyIpLimit));
    } catch{
      setSavedLimits({dailyLimit: 0, dailyIpLimit: 0});
      setDailyDraft({amount: '', unit: 'GB'});
      setDailyIpDraft({amount: '', unit: 'GB'});
    } finally {
      setModalLoading(false);
    }
  }

  const dailyError = () => validateLimit(dailyDraft());
  const dailyIpError = () => validateLimit(dailyIpDraft());

  async function saveLimits() {
    const initial = savedLimits();
    if(!initial || dailyError() || dailyIpError() || savingLimits()) return;
    const payload = {
      dailyLimit: draftToBytes(dailyDraft()),
      dailyIpLimit: draftToBytes(dailyIpDraft())
    };
    if(payload.dailyLimit === initial.dailyLimit && payload.dailyIpLimit === initial.dailyIpLimit) {
      props.onNotify('Drive.LimitUnchanged');
      setModal(undefined);
      return;
    }
    setSavingLimits(true);
    try {
      await props.call({op: 'setDirectLinkLimits', ...payload});
      props.onNotify('Drive.LimitSaved');
      setModal(undefined);
    } finally {
      setSavingLimits(false);
    }
  }

  const usedPercent = () => {
    const total = stats().totalTraffic;
    return total > 0 ? Math.min(100, (stats().totalUsed / total) * 100) : 0;
  };
  const remainPercent = () => {
    const total = stats().totalTraffic;
    return (total > 0 ? (stats().totalRemained / total) * 100 : 0).toFixed(2);
  };

  const viewOptions = () => [
    {value: 'day' as const, label: i18n('Drive.DayView')},
    {value: 'month' as const, label: i18n('Drive.MonthView')}
  ];
  const unitOptions = UNITS.map((unit) => ({value: unit, label: unit}));

  return (
    <div class={driveStyles.trafficPage}>
      <div class={driveStyles.trafficCards}>
        <div class={driveStyles.trafficCard}>
          <div class={driveStyles.trafficCardTop}>
            <div class={driveStyles.trafficMetric}>
              <span class={driveStyles.trafficLabel}>{i18n('Drive.TrafficRemaining')}</span>
              <div class={driveStyles.trafficBigRow}>
                <strong class={driveStyles.trafficBig}>{formatTrafficBytes(stats().totalRemained)}</strong>
                <span class={driveStyles.trafficInfoTip} tabIndex={0} aria-label={I18n.formatReactive('Drive.Details')}>
                  <IconTsx icon="info" />
                  <div class={driveStyles.trafficPopover}>
                    <div><span>{i18n('Drive.PurchaseRemained')}</span><b>{formatTrafficBytes(stats().purchaseRemainedTraffic)}</b></div>
                    <div><span>{i18n('Drive.RewardRemained')}</span><b>{formatTrafficBytes(stats().rewardRemainedTraffic)}</b></div>
                    <hr />
                    <div><span>{i18n('Drive.PurchaseTotal')}</span><b>{formatTrafficBytes(stats().purchaseTotalTraffic)}</b></div>
                    <div><span>{i18n('Drive.RewardTotal')}</span><b>{formatTrafficBytes(stats().rewardTotalTraffic)}</b></div>
                  </div>
                </span>
              </div>
            </div>
            <span class={driveStyles.trafficDivider} />
            <div class={driveStyles.trafficSideMeta}>
              <div>{i18n('Drive.TrafficUsed', [formatTrafficBytes(stats().totalUsed)])}</div>
              <div>{i18n('Drive.TrafficTotal', [formatTrafficBytes(stats().totalTraffic)])}</div>
            </div>
          </div>
          <div class={driveStyles.trafficProgressWrap}>
            <div class={driveStyles.trafficProgressTrack}>
              <div class={driveStyles.trafficProgressFill} style={{width: `${usedPercent()}%`}} />
            </div>
            <div class={driveStyles.trafficProgressText}>
              <span>{formatTrafficBytes(stats().totalUsed)} / {formatTrafficBytes(stats().totalTraffic)}</span>
              <span>{i18n('Drive.TrafficRemainPct', [remainPercent()])}</span>
            </div>
          </div>
        </div>

        <div class={driveStyles.trafficCard}>
          <div class={driveStyles.trafficCardTop}>
            <div class={driveStyles.trafficMetric}>
              <span class={driveStyles.trafficLabel}>{i18n('Drive.TrafficMonthUsed')}</span>
              <strong class={driveStyles.trafficBig}>{formatTrafficBytes(stats().usedThisMonth)}</strong>
            </div>
            <span class={driveStyles.trafficDivider} />
            <div class={driveStyles.trafficSideMeta}>
              <div>{i18n('Drive.TrafficYesterdayUsed', [formatTrafficBytes(stats().usedLastDay)])}</div>
              <div>{i18n('Drive.TrafficYesterdayCalls', [String(stats().callsLastDay)])}</div>
            </div>
          </div>
          <div class={driveStyles.trafficCardFooter}>
            <Show when={props.kind === 'direct'} fallback={
              <RippleElement component="button" type="button" class={driveStyles.trafficLogBtn} onClick={props.onOpenShareLogs}>
                <IconTsx icon="forward" />
                {i18n('Drive.ShareLogs')}
              </RippleElement>
            }>
              <RippleElement component="button" type="button" class={driveStyles.trafficLogBtn} onClick={openLogs}>
                <IconTsx icon="document" />
                {i18n('Drive.DirectLinkLogs')}
              </RippleElement>
              <RippleElement component="button" type="button" class={driveStyles.trafficLogBtn} onClick={openLimits}>
                <IconTsx icon="settings" />
                {i18n('Drive.TrafficLimits')}
              </RippleElement>
            </Show>
          </div>
        </div>
      </div>

      <div class={driveStyles.trafficChartCard}>
        <div class={driveStyles.trafficChartControls}>
          <div class={driveStyles.dateRange}>
            <IconTsx icon="calendar" />
            <input type="date" value={range()[0]} max={range()[1]} onChange={(e) => {
              const next = e.currentTarget.value;
              if(next) setRange([next, range()[1]]);
            }} />
            <span class={driveStyles.dateRangeArrow}>→</span>
            <input type="date" value={range()[1]} min={range()[0]} max={today} onChange={(e) => {
              const next = e.currentTarget.value;
              if(next) setRange([range()[0], next]);
            }} />
          </div>
          <WebkDropdown
            value={viewMode()}
            options={viewOptions()}
            icon="calendar"
            onChange={setViewMode}
          />
        </div>
        <Show when={!error()} fallback={<div class={driveStyles.chartEmpty}>{i18n('Drive.Failed')}</div>}>
          <TrafficChart points={stats().statistics} />
        </Show>
      </div>

      <Show when={modal()}>
        <div class={driveStyles.shade} onClick={(event) => event.target === event.currentTarget && setModal(undefined)}>
          <div class={driveStyles.sheet} role="dialog" aria-modal="true"
            classList={{[driveStyles.trafficModalWide]: modal() === 'logs', [driveStyles.trafficLimitsModal]: modal() === 'limits'}}>
            <div class={driveStyles.dialogTitle}>
              <h3>{i18n(modal() === 'logs' ? 'Drive.DirectLinkLogs' : 'Drive.TrafficLimits')}</h3>
              <span class={driveStyles.spacer} />
              <button type="button" class={driveStyles.square} aria-label={I18n.formatReactive('Close')}
                onClick={() => setModal(undefined)}>
                <IconTsx icon="close" />
              </button>
            </div>

            <Show when={modal() === 'logs'}>
              <div class={driveStyles.trafficLogBar}>
                <div class={driveStyles.dateRange}>
                  <IconTsx icon="calendar" />
                  <input type="date" value={logRange()[0]} max={logRange()[1]} onChange={(e) => {
                    const next = e.currentTarget.value;
                    if(next) {
                      const updated: [string, string] = [next, logRange()[1]];
                      setLogRange(updated);
                      void fetchLogs(updated);
                    }
                  }} />
                  <span class={driveStyles.dateRangeArrow}>→</span>
                  <input type="date" value={logRange()[1]} min={logRange()[0]} max={today} onChange={(e) => {
                    const next = e.currentTarget.value;
                    if(next) {
                      const updated: [string, string] = [logRange()[0], next];
                      setLogRange(updated);
                      void fetchLogs(updated);
                    }
                  }} />
                </div>
                <span class={driveStyles.hint}>{i18n('Drive.DirectLogHint')}</span>
              </div>
              <div class={driveStyles.trafficTableWrap}>
                <Show when={!modalLoading()} fallback={<div class={driveStyles.chartEmpty}>{i18n('Loading')}</div>}>
                  <Show when={logRows().length} fallback={<div class={driveStyles.chartEmpty}>{i18n('Drive.NoUsageData')}</div>}>
                    <table class={driveStyles.trafficTable}>
                      <thead>
                        <tr>
                          <th>{i18n('Drive.DownloadTime')}</th>
                          <th>{i18n('Drive.TrafficCost')}</th>
                          <th>{i18n('Drive.FileName')}</th>
                          <th>{i18n('Drive.Size')}</th>
                          <th>{i18n('Drive.FilePath')}</th>
                          <th>URL</th>
                          <th>{i18n('Drive.FileSource')}</th>
                          <th>{i18n('Drive.LinkCreated')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={logRows()}>{(row) => (
                          <tr>
                            <td>{formatDateDot(row.downloadTime, true)}</td>
                            <td>{formatTrafficBytes(row.traffic)}</td>
                            <td title={row.fileName}>{row.fileName || '–'}</td>
                            <td>{row.fileSize ? formatTrafficBytes(row.fileSize) : '–'}</td>
                            <td title={row.filePath} aria-label={row.filePath || I18n.formatReactive('Drive.FilePath')}>
                              <Show when={row.fileId} fallback={row.filePath || '–'}>
                                <button type="button" class={driveStyles.pathLink}
                                  aria-label={row.filePath || I18n.formatReactive('Drive.OpenLocation')}
                                  onClick={() => {
                                    setModal(undefined);
                                    props.onOpenFileLocation({id: row.fileId, name: row.fileName || row.filePath});
                                  }}>
                                  {row.filePath || '–'}
                                </button>
                              </Show>
                            </td>
                            <td title={row.url}>{row.url || '–'}</td>
                            <td>{i18n(fileSourceKeys[row.fileSource] || 'Drive.FileSourceUpload')}</td>
                            <td>{formatDateDot(row.createTime, true)}</td>
                          </tr>
                        )}</For>
                      </tbody>
                    </table>
                  </Show>
                </Show>
              </div>
            </Show>

            <Show when={modal() === 'limits'}>
              <div class={driveStyles.form}>
                <div class={driveStyles.limitField}>
                  <label>{i18n('Drive.DailyLimit')}</label>
                  <div class={driveStyles.limitInputRow}>
                    <input type="text" inputMode="numeric" disabled={modalLoading() || savingLimits()}
                      placeholder={I18n.formatReactive('Drive.LimitPlaceholder')}
                      value={dailyDraft().amount}
                      onInput={(e) => setDailyDraft((prev) => ({...prev, amount: e.currentTarget.value}))} />
                    <WebkDropdown
                      value={dailyDraft().unit}
                      options={unitOptions}
                      disabled={modalLoading() || savingLimits()}
                      ariaLabel={I18n.formatReactive('Drive.DailyLimit')}
                      onChange={(unit) => setDailyDraft((prev) => ({...prev, unit}))}
                    />
                  </div>
                  <Show when={dailyError()}><span class={driveStyles.limitError}>{i18n(dailyError())}</span></Show>
                </div>
                <div class={driveStyles.limitField}>
                  <label>{i18n('Drive.DailyIpLimit')}</label>
                  <div class={driveStyles.limitInputRow}>
                    <input type="text" inputMode="numeric" disabled={modalLoading() || savingLimits()}
                      placeholder={I18n.formatReactive('Drive.LimitPlaceholder')}
                      value={dailyIpDraft().amount}
                      onInput={(e) => setDailyIpDraft((prev) => ({...prev, amount: e.currentTarget.value}))} />
                    <WebkDropdown
                      value={dailyIpDraft().unit}
                      options={unitOptions}
                      disabled={modalLoading() || savingLimits()}
                      ariaLabel={I18n.formatReactive('Drive.DailyIpLimit')}
                      onChange={(unit) => setDailyIpDraft((prev) => ({...prev, unit}))}
                    />
                  </div>
                  <Show when={dailyIpError()}><span class={driveStyles.limitError}>{i18n(dailyIpError())}</span></Show>
                </div>
              </div>
              <div class={driveStyles.footer}>
                <RippleElement component="button" type="button" class="btn-primary btn-transparent"
                  disabled={savingLimits()} onClick={() => setModal(undefined)}>
                  {i18n('Cancel')}
                </RippleElement>
                <RippleElement component="button" type="button" class="btn-primary btn-color-primary"
                  disabled={modalLoading() || savingLimits() || !!dailyError() || !!dailyIpError()}
                  onClick={() => void saveLimits()}>
                  {i18n('Drive.Confirm')}
                </RippleElement>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
