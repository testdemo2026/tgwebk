import {createMemo, createSignal, For, JSX, onCleanup, onMount, Show} from 'solid-js';
import {IconTsx} from '@components/iconTsx';
import formatBytes from '@helpers/formatBytes';
import toHHMMSS from '@helpers/string/toHHMMSS';
import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import {
  DEFAULT_YTDLP_CONFIG,
  isAndroidPlatform,
  isAuthLikeYtDlpError,
  matchSiteForUrl,
  supportsYtDlpTransfer,
  ytdlpClient,
  type YtDlpAudioFormat,
  type YtDlpConfig,
  type YtDlpDestination,
  type YtDlpDownloadRequest,
  type YtDlpEnvStatus,
  type YtDlpFormatItem,
  type YtDlpInspectResult,
  type YtDlpMode,
  type YtDlpQuality,
  type YtDlpSiteAccount,
  type YtDlpSubtitlesMode,
  type YtDlpTask,
  type YtDlpTaskStatus,
  type YtDlpVideoContainer
} from '@lib/tools/ytdlp';
import {isChineseDocumentLang} from '@/langZh/detect';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {exportDestination, ytDlpDefaults, ytDlpSettingsFor} from '@lib/files/exportSettings';
import {driveClient, type DriveItem} from '@lib/files/guangya';
import {preferUploadMedia} from '@lib/files/downloadMode';
import {exportLabels} from '@lib/files/telegramExportRunner';
import rootScope from '@lib/rootScope';
import {cancelYtDlpTask, startYtDlpTransfers, transferAccount} from '@lib/tools/ytdlpTransfer';
import {DriveFolders, folderPage} from '@components/telegramTransfers';
import {DENO_TOOL_ICON, FFMPEG_TOOL_ICON, YTDLP_SITE_ICONS, YTDLP_TOOL_ICON} from '@components/sidebarLeft/tabs/ytdlpIcons';
import YtDlpSettingsView, {
  audioOptions,
  containerOptions,
  cookieSourceOptions,
  destinationOptions,
  DropdownHostContext,
  type DropdownHostContextValue,
  modeQuickOptions,
  qualityOptions,
  type SelectOption,
  subtitleOptions,
  transferModeOptions,
  WebkSelect,
  type YtDlpTransferMethods
} from '@components/sidebarLeft/tabs/ytdlpSettings';
import styles from '@components/sidebarLeft/tabs/ytdlp.module.scss';

const STATUS_KEYS: Record<YtDlpTaskStatus, LangPackKey> = {
  queued: 'Tools.YtDlpStatusQueued',
  fetching: 'Tools.YtDlpStatusFetching',
  downloading: 'Tools.YtDlpStatusDownloading',
  processing: 'Tools.YtDlpStatusProcessing',
  uploading: 'Transfers.Uploading',
  sending: 'Transfers.Sending',
  completed: 'Tools.YtDlpStatusCompleted',
  failed: 'Tools.YtDlpStatusFailed',
  cancelled: 'Tools.YtDlpStatusCancelled'
};

type TaskFilter = 'all' | 'active' | 'completed' | 'failed';
type NavId = 'workbench' | 'accounts' | 'environment' | 'settings';
type NavGroup = 'main' | 'system';
type InspectOptionTab = 'basic' | 'advanced';

interface NavItemDef {
  id: NavId;
  group: NavGroup;
  icon: GlyphName;
  label: LangPackKey;
  badge?: () => number;
  warn?: () => boolean;
}

const FILTER_KEYS: Record<TaskFilter, LangPackKey> = {
  all: 'Tools.YtDlpFilterAll',
  active: 'Tools.YtDlpFilterActive',
  completed: 'Tools.YtDlpFilterCompleted',
  failed: 'Tools.YtDlpFilterFailed'
};

function isActiveStatus(status: YtDlpTaskStatus) {
  return status === 'queued' || status === 'fetching' || status === 'downloading' || status === 'processing' ||
    status === 'uploading' || status === 'sending';
}

function transferError(code: string) {
  if(code === 'Expired') return I18n.format('Drive.Login', true);
  if(code === 'Unconfirmed') return I18n.format('Tools.YtDlpUnconfirmed', true);
  return isChineseDocumentLang() && exportLabels[code] || code;
}

function matchesFilter(task: YtDlpTask, f: TaskFilter) {
  if(f === 'all') return true;
  if(f === 'active') return isActiveStatus(task.status);
  if(f === 'completed') return task.status === 'completed';
  return task.status === 'failed' || task.status === 'cancelled';
}

function formatCleanVersion(raw?: string): string {
  const s = (raw || '').trim();
  if(!s) return '-';
  const ffmpegMatch = s.match(/ffmpeg\s+version\s+([^\s]+)/i);
  if(ffmpegMatch) return ffmpegMatch[1].replace(/-full_build.*|-essentials_build.*/i, '');
  const denoMatch = s.match(/^deno\s+([^\s]+)/i);
  if(denoMatch) return denoMatch[1];
  const qjsMatch = s.match(/quickjs\s+version\s+([^\s]+)/i);
  if(qjsMatch) return qjsMatch[1];
  return s.split(/\s+/)[0];
}

function formatRuntimeLabel(name?: string, android?: boolean): string {
  const lower = (name || '').toLowerCase();
  if(lower === 'deno') return 'Deno';
  if(lower === 'quickjs') return 'QuickJS';
  return android ? 'QuickJS' : 'Deno';
}

function formatByteCount(bytes?: number): string {
  if(!bytes || bytes <= 0) return '';
  return formatBytes(bytes).textContent || '';
}

function formatPathShort(fullPath?: string): string {
  const raw = (fullPath || '').trim().replace(/[\\/]+$/, '');
  if(!raw) return 'Downloads';
  const parts = raw.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || raw;
}

function formatQualityShort(q: YtDlpQuality): string {
  if(q === 'best') return I18n.format('Tools.YtDlpQualityBest', true);
  if(q === '2160') return '4K';
  if(q === '1440') return '2K';
  return `${q}p`;
}

function formatFormatOption(f: YtDlpFormatItem): string {
  const parts: string[] = [f.formatId];
  if(f.hasVideo && f.hasAudio) {
    parts.push(f.resolution || (f.height ? `${f.height}p` : 'video+audio'));
  } else if(f.hasVideo) {
    parts.push(`${f.resolution || (f.height ? `${f.height}p` : 'video')} (+audio)`);
  } else {
    parts.push('audio only');
  }
  parts.push(f.ext.toUpperCase());
  if(f.fps && f.fps >= 50) parts.push(`${Math.round(f.fps)}fps`);
  if(f.formatNote) parts.push(f.formatNote);
  if(f.filesize) parts.push(formatByteCount(f.filesize));
  return parts.join(' · ');
}

function extractUrls(input: string): string[] {
  return input
  .split(/[\r\n]+/)
  .map((line) => line.trim())
  .filter((line) => /^https?:\/\/\S+/i.test(line));
}

function countCookiesPreview(rawText: string): number {
  const text = rawText.trim();
  if(!text) return 0;
  if(text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cookies) ? parsed.cookies : null);
      if(list) {
        return list.filter((c: any) => c && typeof c.name === 'string' && c.name.trim()).length;
      }
    } catch{}
  }
  const netscapeNames = new Set<string>();
  for(const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if(!line) continue;
    if(line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if(line.startsWith('#')) continue;
    const cols = line.split('\t');
    if(cols.length >= 7 && cols[5].trim()) {
      netscapeNames.add(`${cols[0].trim()}|${cols[5].trim()}`);
    }
  }
  if(netscapeNames.size > 0) return netscapeNames.size;

  const headerNames = new Set<string>();
  const cleaned = text.replace(/^\s*cookie\s*:\s*/i, '').replace(/\r?\n/g, '; ');
  for(const part of cleaned.split(';')) {
    const seg = part.trim();
    const eq = seg.indexOf('=');
    if(eq <= 0) continue;
    const name = seg.slice(0, eq).trim();
    if(!name || /\s/.test(name)) continue;
    if(/^(path|domain|expires|max-age|samesite|secure|httponly|priority|partitioned)$/i.test(name)) continue;
    headerNames.add(name);
  }
  return headerNames.size;
}

/* ------------------------------------------------------------------------ */
/* Icons: one consistent line set (24px grid, rounded 1.9 stroke)            */
/* ------------------------------------------------------------------------ */

type GlyphName =
  'link' | 'clipboard' | 'search' | 'download' | 'bolt' | 'video' | 'audio' | 'sliders' |
  'folder' | 'chevronDown' | 'chevronRight' | 'play' | 'retry' | 'terminal' | 'trash' |
  'close' | 'check' | 'alert' | 'info' | 'user' | 'cookie' | 'globe' | 'chip' | 'shield' |
  'plus' | 'refresh' | 'code' | 'film' | 'stack' | 'logout' | 'save' | 'settings';

const GLYPHS: Record<GlyphName, {d: string, fill?: boolean}> = {
  link: {d: 'M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2'},
  clipboard: {d: 'M15.5 5H17a2 2 0 0 1 2 2v11.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1.5M9.5 3.5h5a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1zM9 12h6M9 15.5h4'},
  search: {d: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.4-4.4'},
  download: {d: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14'},
  bolt: {d: 'M13.2 3.5L5.8 13h5.7l-1 7.5L18.2 11h-5.7z'},
  video: {d: 'M4.5 8A2.5 2.5 0 0 1 7 5.5h7A2.5 2.5 0 0 1 16.5 8v8a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 16zM16.5 10.2l3.1-2a.9.9 0 0 1 1.4.8v6a.9.9 0 0 1-1.4.8l-3.1-2'},
  audio: {d: 'M9 17.5V6.8l10-2.3v10.8M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15.3a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'},
  sliders: {d: 'M4 7.5h9M18 7.5h2M4 16.5h2M11 16.5h9M15.5 5.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM8.5 14.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'},
  folder: {d: 'M3.5 7.5A2.5 2.5 0 0 1 6 5h3.4a1.5 1.5 0 0 1 1.1.4L12 7h6a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5z'},
  chevronDown: {d: 'M7 10l5 5 5-5'},
  chevronRight: {d: 'M10 7l5 5-5 5'},
  play: {d: 'M8 6.2v11.6a1 1 0 0 0 1.5.9l9.3-5.8a1 1 0 0 0 0-1.8L9.5 5.3A1 1 0 0 0 8 6.2z', fill: true},
  retry: {d: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4.5v3.8h3.8'},
  terminal: {d: 'M6.5 4.5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM8 9.5l2.5 2.5L8 14.5M12.5 14.5H16'},
  trash: {d: 'M5 7h14M10 7V5.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V7M7 7l.8 11.2A2 2 0 0 0 9.8 20h4.4a2 2 0 0 0 2-1.8L17 7M10.5 11v5M13.5 11v5'},
  close: {d: 'M7 7l10 10M17 7L7 17'},
  check: {d: 'M5.5 12.5l4 4 9-9'},
  alert: {d: 'M12 8v5M12 16.2v.3M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'},
  info: {d: 'M12 11v5M12 7.7v.3M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'},
  user: {d: 'M12 12a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5zM5 19.5c.8-3.2 3.6-5 7-5s6.2 1.8 7 5'},
  cookie: {d: 'M20 12.4A8 8 0 1 1 11.6 4a3 3 0 0 0 3.4 3.5 3 3 0 0 0 3.5 3.4 3 3 0 0 0 1.5 1.5zM9 9.8v.3M8.5 14.4v.3M13 15.4v.3M12.2 11.4v.3'},
  globe: {d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.3 2.3 3.4 5.2 3.4 8.5s-1.1 6.2-3.4 8.5c-2.3-2.3-3.4-5.2-3.4-8.5s1.1-6.2 3.4-8.5z'},
  chip: {d: 'M8 6.5h8A1.5 1.5 0 0 1 17.5 8v8a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 16V8A1.5 1.5 0 0 1 8 6.5zM10 3.5v3M14 3.5v3M10 17.5v3M14 17.5v3M3.5 10h3M3.5 14h3M17.5 10h3M17.5 14h3M10.5 10.5h3v3h-3z'},
  shield: {d: 'M12 3.5l7 2.8v5.2c0 4.4-3 7.8-7 9-4-1.2-7-4.6-7-9V6.3zM9 12l2 2 4-4'},
  plus: {d: 'M12 5v14M5 12h14'},
  refresh: {d: 'M19.5 12a7.5 7.5 0 0 1-13.2 4.9M4.5 12a7.5 7.5 0 0 1 13.2-4.9M17.7 3.5v3.6h-3.6M6.3 20.5v-3.6h3.6'},
  code: {d: 'M8.5 8l-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13'},
  film: {d: 'M5.5 4.5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM8 4.5v15M16 4.5v15M4.5 9h3.5M4.5 15h3.5M16 9h3.5M16 15h3.5'},
  stack: {d: 'M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4'},
  logout: {d: 'M14 4.5h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h9'},
  save: {d: 'M5 6.5a2 2 0 0 1 2-2h8.2a2 2 0 0 1 1.4.6l1.8 1.8a2 2 0 0 1 .6 1.4v9.2a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2zM8.5 4.5V8h6V4.5M8 19.5v-5h8v5'},
  settings: {d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'}
};

function Glyph(props: {name: GlyphName, class?: string}) {
  const g = () => GLYPHS[props.name];
  return (
    <svg class={props.class ? `${styles.glyph} ${props.class}` : styles.glyph} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d={g().d}
        fill={g().fill ? 'currentColor' : 'none'}
        stroke={g().fill ? 'none' : 'currentColor'}
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/**
 * Official yt-dlp icon fetched from the official yt-dlp GitHub organization.
 */
export function YtDlpIcon() {
  return (
    <img src={YTDLP_TOOL_ICON} alt="" draggable={false} />
  );
}

/* ------------------------------------------------------------------------ */
/* Small WebK-flavoured controls                                             */
/* ------------------------------------------------------------------------ */

function CheckBox(props: {checked: boolean}) {
  return (
    <span class={styles.checkBox} classList={{[styles.checked]: props.checked}} aria-hidden="true">
      <svg viewBox="0 0 12 12" fill="none">
        <path d="M2.2 6.2L4.8 8.8L9.8 3.4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
  );
}

function Toggle(props: {checked: boolean, onChange: (checked: boolean) => void, children: JSX.Element, disabled?: boolean}) {
  return (
    <label class={styles.toggleRow} classList={{[styles.disabled]: props.disabled}}>
      <span class={styles.toggleText}>{props.children}</span>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
      />
      <span class={styles.switch} classList={{[styles.on]: props.checked}} aria-hidden="true" />
    </label>
  );
}

function SelectField<T extends string = string>(props: {
  label: JSX.Element,
  ariaLabel?: string,
  value: T,
  options: readonly SelectOption<T>[],
  onChange: (value: T) => void,
  disabled?: boolean,
  class?: string,
  name?: string
}) {
  return (
    <WebkSelect
      variant="field"
      label={props.label}
      ariaLabel={props.ariaLabel}
      value={props.value}
      options={props.options}
      onChange={props.onChange}
      disabled={props.disabled}
      class={props.class}
      name={props.name}
    />
  );
}

function QuickSelectPill<T extends string = string>(props: {
  icon?: GlyphName,
  value: T,
  options: readonly SelectOption<T>[],
  title?: string,
  onChange: (value: T) => void,
  disabled?: boolean,
  name?: string
}) {
  return (
    <WebkSelect
      variant="pill"
      icon={props.icon ? <Glyph name={props.icon} class={styles.quickPillIcon} /> : undefined}
      value={props.value}
      options={props.options}
      ariaLabel={props.title}
      onChange={props.onChange}
      disabled={props.disabled}
      name={props.name}
    />
  );
}

function TextField(props: {
  label?: JSX.Element,
  value: string,
  onInput: (value: string) => void,
  placeholder?: string,
  onEnter?: () => void,
  icon?: GlyphName,
  mono?: boolean
}) {
  return (
    <label class={styles.field} classList={{[styles.noLabel]: !props.label, [styles.withIcon]: !!props.icon}}>
      <Show when={props.label}>
        <span class={styles.fieldLabel}>{props.label}</span>
      </Show>
      <Show when={props.icon}>
        <Glyph name={props.icon} class={styles.fieldIcon} />
      </Show>
      <input
        type="text"
        class={styles.input}
        classList={{[styles.mono]: props.mono}}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if(props.onEnter && e.key === 'Enter') {
            e.preventDefault();
            props.onEnter();
          }
        }}
        placeholder={props.placeholder}
        spellcheck={false}
      />
    </label>
  );
}

function IconButton(props: {
  icon: GlyphName,
  label: LangPackKey,
  onClick: () => void,
  tone?: 'primary' | 'danger',
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      class={styles.iconBtn}
      classList={{[styles.tonePrimary]: props.tone === 'primary', [styles.toneDanger]: props.tone === 'danger'}}
      title={I18n.format(props.label, true)}
      aria-label={I18n.format(props.label, true)}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <Glyph name={props.icon} />
    </button>
  );
}

function ProgressRing(props: {progress: number, indeterminate?: boolean}) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <svg class={styles.ring} classList={{[styles.spinning]: props.indeterminate}} viewBox="0 0 36 36" aria-hidden="true">
      <circle class={styles.ringTrack} cx="18" cy="18" r={r} />
      <circle
        class={styles.ringFill}
        cx="18"
        cy="18"
        r={r}
        stroke-dasharray={`${c}`}
        stroke-dashoffset={`${props.indeterminate ? c * .72 : c * (1 - Math.max(0, Math.min(100, props.progress)) / 100)}`}
      />
    </svg>
  );
}

function Banner(props: {tone?: 'info' | 'error' | 'success', icon?: GlyphName, children: JSX.Element}) {
  return (
    <div
      class={styles.banner}
      classList={{[styles.error]: props.tone === 'error', [styles.success]: props.tone === 'success'}}
    >
      <Glyph name={props.icon || (props.tone === 'error' ? 'alert' : 'info')} class={styles.bannerIcon} />
      <div class={styles.bannerBody}>{props.children}</div>
    </div>
  );
}

function CardHeader(props: {icon: GlyphName, title: JSX.Element, extra?: JSX.Element, children?: JSX.Element}) {
  return (
    <div class={styles.cardHeader}>
      <div class={styles.cardTitle}>
        <span class={styles.cardTitleIcon}><Glyph name={props.icon} /></span>
        <span class={styles.cardTitleText}>{props.title}</span>
        {props.extra}
      </div>
      <Show when={props.children}>
        <div class={styles.cardHeaderActions}>{props.children}</div>
      </Show>
    </div>
  );
}

function PathRow(props: {icon: GlyphName, label: JSX.Element, path: string, children?: JSX.Element}) {
  return (
    <div class={styles.pathRow}>
      <span class={styles.pathTile}><Glyph name={props.icon} /></span>
      <div class={styles.pathText}>
        <span class={styles.pathLabel}>{props.label}</span>
        <span class={styles.pathValue} title={props.path}>{props.path}</span>
      </div>
      <Show when={props.children}>
        <div class={styles.pathActions}>{props.children}</div>
      </Show>
    </div>
  );
}

/**
 * Adaptive dialog container: centered large modal on desktop, native-style bottom sheet on narrow/Android screens.
 */
function AdaptiveDialog(props: {
  open: boolean,
  onClose: () => void,
  title: JSX.Element,
  icon?: GlyphName,
  size?: 'large' | 'medium',
  headerExtra?: JSX.Element,
  footer?: JSX.Element,
  children: JSX.Element
}) {
  return (
    <Show when={props.open}>
      <div
        class={styles.modalBackdrop}
        role="dialog"
        aria-modal="true"
        onClick={(e) => {
          if(e.target === e.currentTarget) props.onClose();
        }}
      >
        <div class={styles.modalDialog} classList={{[styles.modalMedium]: props.size === 'medium'}}>
          <div class={styles.sheetHandle} aria-hidden="true"><span /></div>
          <div class={styles.modalHeader}>
            <div class={styles.modalTitleGroup}>
              <Show when={props.icon}>
                <span class={styles.cardTitleIcon}><Glyph name={props.icon} /></span>
              </Show>
              <span class={styles.modalTitle}>{props.title}</span>
              {props.headerExtra}
            </div>
            <button
              type="button"
              class={styles.iconBtn}
              aria-label="Close"
              onClick={() => props.onClose()}
            >
              <Glyph name="close" />
            </button>
          </div>
          <div class={styles.modalBody}>{props.children}</div>
          <Show when={props.footer}>
            <div class={styles.modalFooter}>{props.footer}</div>
          </Show>
        </div>
      </div>
    </Show>
  );
}

const SITE_ZH_NAMES: Record<string, string> = {
  bilibili: '哔哩哔哩 (Bilibili)',
  douyin: '抖音 (Douyin)',
  xiaohongshu: '小红书',
  weibo: '微博 (Weibo)'
};

function getSiteDisplayName(site: YtDlpSiteAccount): string {
  if(!site.custom && isChineseDocumentLang() && SITE_ZH_NAMES[site.id]) {
    return SITE_ZH_NAMES[site.id];
  }
  return site.name;
}

function getSafeDataImageUrl(url?: string): string | undefined {
  return typeof url === 'string' && url.startsWith('data:image/') ? url : undefined;
}

function SiteAvatar(props: {site: YtDlpSiteAccount, showCheck?: boolean}) {
  const [brokenUrl, setBrokenUrl] = createSignal('');
  const iconAsset = createMemo(() => {
    const preset = !props.site.custom ? YTDLP_SITE_ICONS[props.site.id] : undefined;
    if(preset) return preset;
    const customUrl = getSafeDataImageUrl(props.site.iconDataUrl);
    if(customUrl && customUrl !== brokenUrl()) return {src: customUrl, bleed: false};
    return undefined;
  });

  return (
    <span class={styles.siteAvatar}>
      <span
        class={styles.siteAvatarFrame}
        classList={{
          [styles.bleed]: !!iconAsset()?.bleed,
          [styles.fallback]: !iconAsset()
        }}
      >
        <Show
          when={iconAsset()}
          fallback={<Glyph name="globe" class={styles.siteAvatarGlyph} />}
        >
          {(asset) => (
            <img
              class={styles.siteAvatarImg}
              src={asset().src}
              alt=""
              draggable={false}
              onError={() => setBrokenUrl(asset().src)}
            />
          )}
        </Show>
      </span>
      <Show when={props.showCheck && props.site.loggedIn}>
        <span class={styles.siteAvatarCheck}><Glyph name="check" /></span>
      </Show>
    </span>
  );
}

export default function YtDlpWorkbench(props: {onClose?: () => void, registerBack?: (close: () => boolean) => void}) {
  const android = isAndroidPlatform();
  const [tab, setTab] = createSignal<NavId>('workbench');
  const [env, setEnv] = createSignal<YtDlpEnvStatus>();
  const [envError, setEnvError] = createSignal('');
  const [config, setConfig] = createSignal<YtDlpConfig>({...DEFAULT_YTDLP_CONFIG});
  const [savedNotice, setSavedNotice] = createSignal<'' | 'saved' | 'reset'>('');
  const [settingsResetToken, setSettingsResetToken] = createSignal(0);
  const [cookiesSavedNotice, setCookiesSavedNotice] = createSignal(false);
  const [cacheClearedNotice, setCacheClearedNotice] = createSignal('');

  const [sites, setSites] = createSignal<YtDlpSiteAccount[]>([]);
  const [supportsInAppLogin, setSupportsInAppLogin] = createSignal(false);
  const [storagePaths, setStoragePaths] = createSignal<{loginDir: string, cookiesDir: string, cacheDir: string}>();
  const [loggingInSiteId, setLoggingInSiteId] = createSignal('');
  const [showMoreSites, setShowMoreSites] = createSignal(false);
  const [customSiteUrl, setCustomSiteUrl] = createSignal('');
  const [customSiteName, setCustomSiteName] = createSignal('');
  const [siteError, setSiteError] = createSignal('');
  const [cookieLoginSite, setCookieLoginSite] = createSignal<YtDlpSiteAccount>();
  const [cookieLoginInput, setCookieLoginInput] = createSignal('');
  const [cookieLoginError, setCookieLoginError] = createSignal('');
  const [cookieLoginSaving, setCookieLoginSaving] = createSignal(false);

  const [urlInput, setUrlInput] = createSignal('');
  const [inspecting, setInspecting] = createSignal(false);
  const [inspectError, setInspectError] = createSignal('');
  const [inspectResult, setInspectResult] = createSignal<YtDlpInspectResult>();
  const [inspectModalOpen, setInspectModalOpen] = createSignal(false);
  const [inspectOptTab, setInspectOptTab] = createSignal<InspectOptionTab>('basic');
  const [selectedEntries, setSelectedEntries] = createSignal<Set<number>>(new Set());
  const [playlistFilter, setPlaylistFilter] = createSignal('');

  const [mode, setMode] = createSignal<YtDlpMode>('video');
  const [quality, setQuality] = createSignal<YtDlpQuality>('best');
  const [videoContainer, setVideoContainer] = createSignal<YtDlpVideoContainer>('mp4');
  const [audioFormat, setAudioFormat] = createSignal<YtDlpAudioFormat>('mp3');
  const [formatId, setFormatId] = createSignal('');
  const [subtitles, setSubtitles] = createSignal<YtDlpSubtitlesMode>('none');
  const [embedSubtitles, setEmbedSubtitles] = createSignal(false);
  const [embedThumbnail, setEmbedThumbnail] = createSignal(false);
  const [embedMetadata, setEmbedMetadata] = createSignal(true);
  const [downloadDir, setDownloadDir] = createSignal('');
  const [overrideFilename, setOverrideFilename] = createSignal('');

  const [tasks, setTasks] = createSignal<YtDlpTask[]>([]);
  const [filter, setFilter] = createSignal<TaskFilter>('all');
  const [detailTaskId, setDetailTaskId] = createSignal<string>('');
  const [copiedUrl, setCopiedUrl] = createSignal(false);
  const [actionError, setActionError] = createSignal('');
  const session = getAccountSession();
  const user = rootScope.myId;
  const account = transferAccount();
  const active = () => !isSessionLeaving(session) && rootScope.myId === user;
  const nativeTransfers = supportsYtDlpTransfer();
  const methods = ytDlpSettingsFor(user);
  const [transferMethods, setTransferMethods] = createSignal<YtDlpTransferMethods>(methods.read());
  const [destination, setDestination] = createSignal<'local' | YtDlpDestination['kind']>('local');
  const [target, setTarget] = createSignal<YtDlpDestination>();
  const [stream, setStream] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [browsing, setBrowsing] = createSignal(false);
  const [path, setPath] = createSignal<DriveItem[]>([]);
  const [folders, setFolders] = createSignal<DriveItem[]>([]);
  const [page, setPage] = createSignal(0);
  const [more, setMore] = createSignal(false);
  const local = () => destination() === 'local';
  const useStream = () => !local() && stream();
  const skipMetadata = () => useStream() && mode() === 'video' && !embedThumbnail() && subtitles() === 'none';
  const canSubmit = () => !busy() && !browsing() && (local() || target()?.kind === destination());
  let owner: string;
  let client: ReturnType<typeof driveClient>;
  let pickerButton: HTMLButtonElement;
  let browseRevision = 0;

  let activeDropdownClose: (() => void) | undefined;
  const closeOpenDropdown = () => {
    if(!activeDropdownClose) return false;
    const fn = activeDropdownClose;
    activeDropdownClose = undefined;
    fn();
    return true;
  };
  const dropdownHost: DropdownHostContextValue = {
    getHost: () => rootEl,
    registerOpen: (close) => {
      if(activeDropdownClose && activeDropdownClose !== close) {
        activeDropdownClose();
      }
      activeDropdownClose = close;
      return () => {
        if(activeDropdownClose === close) activeDropdownClose = undefined;
      };
    }
  };

  function closeFolders() {
    ++browseRevision;
    setBrowsing(false);
    pickerButton?.focus();
  }

  function closeOverlay() {
    if(closeOpenDropdown()) return true;
    if(browsing()) closeFolders();
    else if(cookieLoginSite()) setCookieLoginSite(undefined);
    else if(detailTaskId()) setDetailTaskId('');
    else if(inspectModalOpen()) setInspectModalOpen(false);
    else return false;
    return true;
  }
  props.registerBack?.(closeOverlay);

  const changeDestination = (kind: ReturnType<typeof destination>) => {
    setDestination(kind);
    setTarget(undefined);
    ++browseRevision;
    setBrowsing(false);
    setActionError('');
    if(kind === 'local') return;
    const latestMethods = methods.read();
    setTransferMethods(latestMethods);
    setStream(latestMethods[kind]);
    if(kind === 'telegram') {
      const saved = exportDestination(user).read();
      if(saved) setTarget({kind, ...saved});
    }
  };

  async function browse(next: DriveItem[], index = 0) {
    if(busy() || !active()) return;
    const revision = ++browseRevision;
    setBusy(true);
    setActionError('');
    try {
      client ||= driveClient(active);
      const identity = await client.call({op: 'ytDlpUpload'});
      if(next.length && owner !== identity.owner) throw new Error('AccountChanged');
      const result = folderPage(await client.call({op: 'files', parentId: next[next.length - 1]?.id || '', page: index}));
      if(destination() !== 'drive' || browseRevision !== revision) return;
      owner = identity.owner;
      setPath(next);
      setFolders(result.folders);
      setPage(index);
      setMore(result.next);
      setBrowsing(true);
    } catch(error) {
      setActionError(transferError((error as Error).message));
    } finally {
      setBusy(false);
    }
  }

  async function chooseTarget(button: HTMLButtonElement) {
    if(busy() || !active()) return;
    pickerButton = button;
    if(browsing()) return closeFolders();
    if(destination() === 'drive') return browse([]);
    setBusy(true);
    setActionError('');
    try {
      const {pickExportTarget} = await import('@components/driveToTelegram');
      const video = mode() !== 'audio' && await preferUploadMedia(user);
      if(!active()) return;
      const picked = await pickExportTarget(rootEl.ownerDocument, video);
      if(picked && active() && destination() === 'telegram') setTarget({kind: 'telegram', ...picked});
    } catch(error) {
      setActionError(transferError((error as Error).message));
    } finally {
      setBusy(false);
      button.focus();
    }
  }

  const activeCount = createMemo(() => tasks().filter((t) => isActiveStatus(t.status)).length);
  const filterCounts = createMemo(() => {
    const all = tasks();
    return {
      all: all.length,
      active: all.filter((t) => matchesFilter(t, 'active')).length,
      completed: all.filter((t) => matchesFilter(t, 'completed')).length,
      failed: all.filter((t) => matchesFilter(t, 'failed')).length
    } as Record<TaskFilter, number>;
  });

  const detailTask = createMemo(() => {
    const id = detailTaskId();
    if(!id) return undefined;
    return tasks().find((t) => t.id === id);
  });

  const loggedInSitesCount = createMemo(() => sites().filter((s) => s.loggedIn).length);
  const primarySites = createMemo(() => sites().filter((s) => s.tier === 'primary'));
  const moreSites = createMemo(() => sites().filter((s) => s.tier === 'more'));
  const customSites = createMemo(() => sites().filter((s) => s.custom || s.tier === 'custom'));

  const filteredTasks = createMemo(() => {
    const f = filter();
    return tasks().filter((t) => matchesFilter(t, f));
  });

  const urlCount = createMemo(() => extractUrls(urlInput()).length);
  const cookieLoginCount = createMemo(() => countCookiesPreview(cookieLoginInput()));

  const envReady = createMemo(() => {
    const s = env();
    return !!(s && s.available && s.ytdlp?.ready && s.ffmpeg?.ready && s.jsRuntime?.ready);
  });

  const hasCustomSettings = createMemo(() => {
    const c = config();
    return c.subtitles !== 'none' || c.embedThumbnail || !c.embedMetadata ||
      !!c.filenameTemplate.trim() || c.proxyMode === 'custom' || !!c.downloadDir;
  });

  const cookieSourceLabel = createMemo(() => {
    const current = config().cookieSource;
    return cookieSourceOptions().find((opt) => opt.value === current)?.label || current;
  });

  const effectiveDownloadDir = () => downloadDir() || config().downloadDir || env()?.defaultDownloadDir || '';

  const applyConfigToForm = (cfg: YtDlpConfig) => {
    setMode(cfg.mode);
    setQuality(cfg.quality);
    setVideoContainer(cfg.videoContainer);
    setAudioFormat(cfg.audioFormat);
    setSubtitles(cfg.subtitles);
    setEmbedSubtitles(cfg.embedSubtitles);
    setEmbedThumbnail(cfg.embedThumbnail);
    setEmbedMetadata(cfg.embedMetadata);
    setDownloadDir(cfg.downloadDir);
    setOverrideFilename(cfg.filenameTemplate);
  };

  const refreshStatus = async() => {
    try {
      setEnvError('');
      const s = await ytdlpClient.status();
      setEnv(s);
    } catch(err: any) {
      setEnv(undefined);
      setEnvError(err?.message || I18n.format('Tools.YtDlpUnsupported', true));
    }
  };

  const refreshTasks = async() => {
    try {
      const res = await ytdlpClient.list();
      if(Array.isArray(res?.tasks)) {
        setTasks(res.tasks.filter(task => !task.request?.transfer || task.request.transfer.account === account));
      }
    } catch{}
  };

  const refreshSites = async() => {
    try {
      const res = await ytdlpClient.listSites?.();
      if(res && Array.isArray(res.sites)) {
        setSites(res.sites);
        setSupportsInAppLogin(!!res.supportsInAppLogin);
        if(res.paths) setStoragePaths(res.paths);
      }
    } catch{}
  };

  let pollTimer: number | undefined;
  let configNoticeTimer: number | undefined;
  let configSaveSeq = 0;
  let rootEl: HTMLDivElement | undefined;

  const showConfigNotice = (kind: 'saved' | 'reset') => {
    setSavedNotice(kind);
    if(configNoticeTimer !== undefined) window.clearTimeout(configNoticeTimer);
    configNoticeTimer = window.setTimeout(() => {
      setSavedNotice('');
      configNoticeTimer = undefined;
    }, 2000);
  };

  const switchTab = (next: NavId) => {
    setTab(next);
    if(next === 'settings' || next === 'workbench') {
      setTransferMethods(methods.read());
    }
  };

  onMount(() => {
    void (async() => {
      await refreshStatus();
      try {
        const cfg = await ytdlpClient.getConfig();
        if(cfg) {
          const merged = {...DEFAULT_YTDLP_CONFIG, ...cfg};
          setConfig(merged);
          applyConfigToForm(merged);
        }
      } catch{}
      await Promise.all([refreshTasks(), refreshSites()]);
    })();

    pollTimer = window.setInterval(() => {
      void refreshTasks();
    }, 900);

    const targetWin = rootEl?.ownerDocument?.defaultView || window;
    const onKeyDown = (e: KeyboardEvent) => {
      if(e.key === 'Escape' && !e.defaultPrevented && closeOverlay()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onStorage = () => {
      setTransferMethods(methods.read());
    };
    targetWin.addEventListener('keydown', onKeyDown);
    window.addEventListener('storage', onStorage);
    onCleanup(() => {
      targetWin.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('storage', onStorage);
    });
  });

  onCleanup(() => {
    if(pollTimer !== undefined) window.clearInterval(pollTimer);
    if(configNoticeTimer !== undefined) window.clearTimeout(configNoticeTimer);
  });

  const handlePaste = async() => {
    try {
      const text = await navigator.clipboard.readText();
      if(text?.trim()) {
        setUrlInput((prev) => prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim());
      }
    } catch{}
  };

  const handleCopyUrl = async(url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch{}
  };

  const activeProxy = () => config().proxyMode === 'custom' ? config().proxyUrl.trim() : '';

  const handleInspect = async(playlist = true) => {
    const urls = extractUrls(urlInput());
    if(!urls.length) {
      setInspectError(I18n.format('Tools.YtDlpInvalidUrl', true));
      return;
    }
    setInspecting(true);
    setInspectError('');
    setActionError('');
    setPlaylistFilter('');
    try {
      const res = await ytdlpClient.inspect({
        url: urls[0],
        proxy: activeProxy() || undefined,
        playlist
      });
      if(res?.error) {
        setInspectError(res.error);
        setInspectResult(undefined);
        setInspectModalOpen(false);
        return;
      }
      setInspectResult(res);
      if(res.isPlaylist && res.entries?.length) {
        setSelectedEntries(new Set(res.entries.filter((e) => !e.unavailable).map((e) => e.index)));
        if(mode() === 'custom') setMode('video');
      } else {
        setSelectedEntries(new Set<number>());
      }
      if(res.formats?.length) {
        const preferred = res.formats.find((f) => f.hasVideo && f.height && f.height <= 1080) || res.formats[0];
        setFormatId(preferred?.formatId || '');
      } else {
        setFormatId('');
      }
      setInspectOptTab('basic');
      setInspectModalOpen(true);
    } catch(err: any) {
      setInspectError(err?.message || 'Inspect failed');
      setInspectResult(undefined);
      setInspectModalOpen(false);
    } finally {
      setInspecting(false);
    }
  };

  const buildDownloadPayload = (url: string, meta?: {title?: string, thumbnailDataUrl?: string, extractor?: string, playlistItems?: string}): YtDlpDownloadRequest => ({
    url,
    title: meta?.title,
    thumbnailDataUrl: meta?.thumbnailDataUrl,
    extractor: meta?.extractor,
    mode: mode(),
    quality: quality(),
    videoContainer: videoContainer(),
    audioFormat: audioFormat(),
    formatId: mode() === 'custom' ? formatId() : undefined,
    subtitles: subtitles(),
    embedSubtitles: embedSubtitles(),
    embedThumbnail: embedThumbnail(),
    embedMetadata: !skipMetadata() && embedMetadata(),
    downloadDir: downloadDir() || config().downloadDir || undefined,
    filenameTemplate: overrideFilename().trim() || config().filenameTemplate || undefined,
    proxy: activeProxy() || undefined,
    playlistItems: meta?.playlistItems
  });

  const submit = async(files: YtDlpDownloadRequest[], retry?: YtDlpTask) => {
    if(!active() || busy() || !retry && !canSubmit()) return false;
    setBusy(true);
    setActionError('');
    const transfer = retry?.request.transfer;
    try {
      if(transfer || !retry && !local()) {
        await startYtDlpTransfers(files, transfer?.target || target(), transfer?.stream ?? stream(), retry);
      } else {
        for(const file of files) {
          const result = retry ? await ytdlpClient.retry(retry.id) : await ytdlpClient.download(file);
          if(result.error) throw new Error(result.error);
        }
      }
      return true;
    } catch(error) {
      setActionError(transferError((error as Error).message));
      return false;
    } finally {
      setBusy(false);
      await refreshTasks();
    }
  };

  const retryTask = (task: YtDlpTask) => {
    if(task.error === 'Unconfirmed' && !rootEl.ownerDocument.defaultView.confirm(transferError(task.error))) return;
    void submit([task.request], task);
  };

  const handleQuickDownload = async() => {
    const urls = extractUrls(urlInput());
    if(!urls.length) {
      setInspectError(I18n.format('Tools.YtDlpInvalidUrl', true));
      return;
    }
    setInspectError('');
    setActionError('');
    await submit(urls.map(u => buildDownloadPayload(u)));
  };

  const handleStartFromPreview = async() => {
    const info = inspectResult();
    if(!info) return;
    setActionError('');
    let files: YtDlpDownloadRequest[];
    if(info.isPlaylist && info.entries?.length) {
      const picked = info.entries.filter((e) => selectedEntries().has(e.index));
      if(!picked.length) return;
      files = picked.map(item => {
        const hasOwnUrl = item.url && /^https?:\/\//i.test(item.url) && item.url !== info.webpageUrl;
        return buildDownloadPayload(hasOwnUrl ? item.url : info.webpageUrl, {
          title: item.title,
          extractor: info.extractor,
          playlistItems: hasOwnUrl ? undefined : String(item.index)
        });
      });
    } else {
      files = [buildDownloadPayload(info.webpageUrl || extractUrls(urlInput())[0], {
        title: info.title,
        thumbnailDataUrl: info.thumbnailDataUrl,
        extractor: info.extractor
      })];
    }
    if(await submit(files)) {
      setInspectModalOpen(false);
    }
  };

  const updateConfig = async(patch: Partial<YtDlpConfig>, notice: 'saved' | 'reset' = 'saved') => {
    const optimistic: YtDlpConfig = {...config(), ...patch};
    setConfig(optimistic);
    applyConfigToForm(optimistic);
    const seq = ++configSaveSeq;
    try {
      const next = await ytdlpClient.setConfig(patch);
      if(seq !== configSaveSeq) return;
      const merged: YtDlpConfig = {...DEFAULT_YTDLP_CONFIG, ...optimistic, ...(next || {})};
      setConfig(merged);
      applyConfigToForm(merged);
      showConfigNotice(notice);
    } catch(err: any) {
      if(seq !== configSaveSeq) return;
      setActionError(err?.message || 'Save failed');
    }
  };

  const updateTransferMethods = (patch: Partial<YtDlpTransferMethods>) => {
    const next = methods.update(patch);
    setTransferMethods(next);
    const dest = destination();
    if(dest === 'telegram' || dest === 'drive') {
      setStream(next[dest]);
    }
    showConfigNotice('saved');
  };

  const handleResetSettings = async() => {
    setSettingsResetToken((n) => n + 1);
    if(nativeTransfers) {
      const resetTransfer = methods.update(ytDlpDefaults);
      setTransferMethods(resetTransfer);
      const dest = destination();
      if(dest === 'telegram' || dest === 'drive') {
        setStream(resetTransfer[dest]);
      }
    }
    const {cookiesText} = config();
    await updateConfig({...DEFAULT_YTDLP_CONFIG, cookiesText}, 'reset');
  };

  const handlePickDownloadDir = async(target: 'form' | 'settings') => {
    try {
      const chosen = await ytdlpClient.pickDir(effectiveDownloadDir());
      if(chosen) {
        if(target === 'form') {
          setDownloadDir(chosen);
        } else {
          await updateConfig({downloadDir: chosen});
        }
      }
    } catch{}
  };

  const handleOpenFile = async(id: string, showInFolder: boolean) => {
    setActionError('');
    try {
      const ok = await ytdlpClient.openFile(id, showInFolder);
      if(!ok) setActionError(I18n.format('Tools.YtDlpOpenFailed', true));
    } catch{
      setActionError(I18n.format('Tools.YtDlpOpenFailed', true));
    }
  };

  const handleSaveManualCookies = async() => {
    try {
      setSiteError('');
      const cookiesText = config().cookiesText;
      const next = await ytdlpClient.setConfig({cookiesText});
      const merged = {...DEFAULT_YTDLP_CONFIG, ...config(), ...(next || {}), cookiesText};
      setConfig(merged);
      setCookiesSavedNotice(true);
      window.setTimeout(() => setCookiesSavedNotice(false), 2200);
    } catch(err: any) {
      setSiteError(err?.message || 'Save failed');
    }
  };

  const handleLoginSite = async(siteId: string) => {
    if(loggingInSiteId()) return;
    setSiteError('');
    setLoggingInSiteId(siteId);
    try {
      const res = await ytdlpClient.loginSite?.(siteId);
      if(res?.error) {
        setSiteError(res.error);
      } else if(Array.isArray(res?.sites)) {
        setSites(res.sites);
      } else {
        await refreshSites();
      }
    } catch(err: any) {
      setSiteError(err?.message || 'Login failed');
    } finally {
      setLoggingInSiteId('');
    }
  };

  const openCookieLoginModal = (site: YtDlpSiteAccount) => {
    setCookieLoginSite(site);
    setCookieLoginInput('');
    setCookieLoginError('');
  };

  const handlePasteSiteCookie = async() => {
    try {
      const text = await navigator.clipboard.readText();
      if(text?.trim()) {
        setCookieLoginInput(text.trim());
        setCookieLoginError('');
      }
    } catch{}
  };

  const handleImportSiteCookieFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,.json,text/plain,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if(!file) return;
      void file.text().then((text) => {
        setCookieLoginInput(text.slice(0, 512 * 1024));
        setCookieLoginError('');
      });
    };
    input.click();
  };

  const handleSubmitSiteCookie = async() => {
    const site = cookieLoginSite();
    if(!site || cookieLoginSaving()) return;
    const raw = cookieLoginInput().trim();
    if(!raw) {
      setCookieLoginError(I18n.format('Tools.YtDlpSiteCookieInvalid', true));
      return;
    }
    setCookieLoginSaving(true);
    setCookieLoginError('');
    setSiteError('');
    try {
      const res = await ytdlpClient.importSiteCookies?.(site.id, raw);
      if(res?.error) {
        setCookieLoginError(
          res.error === 'No valid cookies found' ?
            I18n.format('Tools.YtDlpSiteCookieInvalid', true) :
            res.error
        );
        return;
      }
      if(Array.isArray(res?.sites)) setSites(res.sites);
      else await refreshSites();
      setCookieLoginSite(undefined);
      setCookieLoginInput('');
    } catch(err: any) {
      setCookieLoginError(err?.message || 'Import failed');
    } finally {
      setCookieLoginSaving(false);
    }
  };

  const handleLogoutSite = async(siteId: string) => {
    setSiteError('');
    try {
      const res = await ytdlpClient.logoutSite?.(siteId);
      if(res?.error) setSiteError(res.error);
      else if(Array.isArray(res?.sites)) setSites(res.sites);
      else await refreshSites();
    } catch(err: any) {
      setSiteError(err?.message || 'Logout failed');
    }
  };

  const handleToggleSiteEnabled = async(siteId: string, enabled: boolean) => {
    setSiteError('');
    try {
      const res = await ytdlpClient.setSiteEnabled?.(siteId, enabled);
      if(res?.error) setSiteError(res.error);
      else if(Array.isArray(res?.sites)) setSites(res.sites);
    } catch(err: any) {
      setSiteError(err?.message || 'Update failed');
    }
  };

  const handleAddCustomSite = async() => {
    const url = customSiteUrl().trim();
    if(!url) {
      setSiteError(I18n.format('Tools.YtDlpInvalidUrl', true));
      return;
    }
    setSiteError('');
    try {
      const res = await ytdlpClient.addCustomSite?.({url, name: customSiteName().trim() || undefined});
      if(res?.error) {
        setSiteError(res.error);
        return;
      }
      if(Array.isArray(res?.sites)) setSites(res.sites);
      else await refreshSites();
      setCustomSiteUrl('');
      setCustomSiteName('');
    } catch(err: any) {
      setSiteError(err?.message || 'Add failed');
    }
  };

  const handleRemoveCustomSite = async(siteId: string) => {
    setSiteError('');
    try {
      const res = await ytdlpClient.removeCustomSite?.(siteId);
      if(res?.error) setSiteError(res.error);
      else if(Array.isArray(res?.sites)) setSites(res.sites);
      else await refreshSites();
    } catch(err: any) {
      setSiteError(err?.message || 'Remove failed');
    }
  };

  const handleClearCache = async() => {
    setActionError('');
    try {
      const res = await ytdlpClient.clearCache?.();
      if(res?.error) {
        setActionError(res.error);
        return;
      }
      const freed = res?.clearedBytes ? ` (${formatByteCount(res.clearedBytes)})` : '';
      setCacheClearedNotice(`${I18n.format('Tools.YtDlpCacheCleared', true)}${freed}`);
      window.setTimeout(() => setCacheClearedNotice(''), 3200);
    } catch(err: any) {
      setActionError(err?.message || 'Clear cache failed');
    }
  };

  const handleImportCookies = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,text/plain';
    input.onchange = () => {
      const file = input.files?.[0];
      if(!file) return;
      void file.text().then((text) => {
        setConfig((prev) => ({...prev, cookiesText: text.slice(0, 512 * 1024)}));
      });
    };
    input.click();
  };

  const togglePlaylistEntry = (index: number) => {
    setSelectedEntries((prev) => {
      const next = new Set(prev);
      if(next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  /* ---------------------------------------------------------------------- */
  /* Extensible Navigation Registry                                          */
  /* Add future modules (Subscriptions, Library, FFmpeg Toolkit, Presets)    */
  /* here and they automatically appear in Desktop sidebar & Android nav.    */
  /* ---------------------------------------------------------------------- */

  const NAV_ITEMS: NavItemDef[] = [
    {id: 'workbench', group: 'main', icon: 'download', label: 'Tools.YtDlpWorkbench', badge: activeCount},
    {id: 'accounts', group: 'main', icon: 'user', label: 'Tools.YtDlpAccountsTab', badge: loggedInSitesCount},
    {id: 'environment', group: 'system', icon: 'chip', label: 'Tools.YtDlpEnvironmentTab', warn: () => !!env() && !envReady()},
    {id: 'settings', group: 'system', icon: 'settings', label: 'Tools.YtDlpSettings'}
  ];

  const mainNavItems = NAV_ITEMS.filter((item) => item.group === 'main');
  const systemNavItems = NAV_ITEMS.filter((item) => item.group === 'system');
  const activeNav = createMemo(() => NAV_ITEMS.find((item) => item.id === tab()) || NAV_ITEMS[0]);

  /* ---------------------------------------------------------------------- */
  /* Render helpers                                                          */
  /* ---------------------------------------------------------------------- */

  const renderAuthFix = (url: string) => {
    const matched = url ? matchSiteForUrl(url, sites()) : undefined;
    return matched && supportsInAppLogin() ? (
      <button
        type="button"
        class={`${styles.btn} ${styles.small} ${styles.tonal}`}
        disabled={!!loggingInSiteId()}
        onClick={() => void handleLoginSite(matched.id)}
      >
        <Glyph name="user" />
        <span>{i18n('Tools.YtDlpLoginToFix', [getSiteDisplayName(matched)])}</span>
      </button>
    ) : (
      <button
        type="button"
        class={`${styles.btn} ${styles.small} ${styles.plain}`}
        onClick={() => {
          setDetailTaskId('');
          setInspectModalOpen(false);
          switchTab('accounts');
        }}
      >
        <span>{i18n('Tools.YtDlpManageCookies')}</span>
      </button>
    );
  };

  const renderSiteCard = (site: YtDlpSiteAccount) => {
    const busy = () => loggingInSiteId() === site.id;
    return (
      <div class={styles.siteCard} classList={{[styles.loggedIn]: site.loggedIn}}>
        <div class={styles.siteTop}>
          <SiteAvatar site={site} showCheck />
          <div class={styles.siteMeta}>
            <span class={styles.siteName} title={getSiteDisplayName(site)}>{getSiteDisplayName(site)}</span>
            <span class={styles.siteDomain}>{site.domains?.[0] || site.homeUrl}</span>
          </div>
          <Show when={site.custom}>
            <IconButton
              icon="trash"
              label="Tools.YtDlpRemove"
              tone="danger"
              disabled={!!loggingInSiteId()}
              onClick={() => void handleRemoveCustomSite(site.id)}
            />
          </Show>
        </div>

        <div class={styles.siteStatus} classList={{[styles.ok]: site.loggedIn}}>
          <span class={styles.statusDot} />
          <span>
            {site.loggedIn ?
              i18n('Tools.YtDlpSiteLoggedIn', [String(site.cookieCount || 0)]) :
              i18n('Tools.YtDlpSiteNotLoggedIn')}
          </span>
        </div>

        <Show when={site.loggedIn}>
          <Toggle checked={site.enabled} onChange={(v) => void handleToggleSiteEnabled(site.id, v)}>
            {i18n('Tools.YtDlpSiteEnabled')}
          </Toggle>
        </Show>

        <div class={styles.siteActions}>
          <button
            type="button"
            class={`${styles.btn} ${styles.small} ${site.loggedIn ? styles.plain : styles.tonal}`}
            classList={{[styles.grow]: true}}
            disabled={!supportsInAppLogin() || !!loggingInSiteId()}
            onClick={() => void handleLoginSite(site.id)}
          >
            {busy() ?
              i18n('Tools.YtDlpSiteLoggingIn') :
              (site.loggedIn ? i18n('Tools.YtDlpSiteManage') : i18n('Tools.YtDlpSiteLogin'))}
          </button>
          <button
            type="button"
            class={`${styles.btn} ${styles.small} ${styles.plain}`}
            disabled={!!loggingInSiteId()}
            onClick={() => openCookieLoginModal(site)}
          >
            <Glyph name="cookie" />
            <span>{site.loggedIn ? i18n('Tools.YtDlpSiteCookieShort') : i18n('Tools.YtDlpSiteCookieLogin')}</span>
          </button>
          <Show when={site.loggedIn}>
            <button
              type="button"
              class={`${styles.btn} ${styles.small} ${styles.dangerPlain}`}
              disabled={!!loggingInSiteId()}
              onClick={() => void handleLogoutSite(site.id)}
            >
              {i18n('Tools.YtDlpSiteLogout')}
            </button>
          </Show>
        </div>
      </div>
    );
  };

  const TransferOptions = () => (
    <Show when={nativeTransfers}>
      <div class={styles.transferFields}>
        <SelectField
          name="destination"
          label={i18n('Tools.YtDlpDestination')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpDestination')}
          value={destination()}
          options={destinationOptions()}
          onChange={v => changeDestination(v)}
        />
        <Show when={!local()}>
          <SelectField
            name="transferMode"
            label={i18n('Drive.TelegramMode')}
            ariaLabel={I18n.formatReactive('Drive.TelegramMode')}
            value={stream() ? 'stream' : 'after'}
            options={transferModeOptions()}
            onChange={v => setStream(v === 'stream')}
          />
          <button type="button" class={`${styles.btn} ${styles.tonal}`} disabled={busy()}
            aria-expanded={destination() === 'drive' ? browsing() : undefined}
            title={target()?.title} onClick={event => void chooseTarget(event.currentTarget)}>
            <Glyph name={destination() === 'drive' ? 'folder' : 'user'} />
            <bdi class={styles.quickPillText}>{target()?.title || i18n(destination() === 'drive' ? 'Tools.YtDlpPickFolder' : 'Tools.YtDlpPickChat')}</bdi>
          </button>
          <Show when={browsing()}>
            <div class={styles.transferBrowser}>
              <DriveFolders root={I18n.format('Drive.Files', true)} path={path()} folders={folders()} busy={busy()} browse={next => void browse(next)} />
              <div class={styles.composerActions}>
                <Show when={page()}>
                  <button type="button" class={styles.btn} disabled={busy()} onClick={() => void browse(path(), page() - 1)}>{i18n('Downloads.Previous')}</button>
                </Show>
                <Show when={more()}>
                  <button type="button" class={styles.btn} disabled={busy()} onClick={() => void browse(path(), page() + 1)}>{i18n('Next')}</button>
                </Show>
                <span class={styles.spacer} />
                <button type="button" class={styles.btn} onClick={closeFolders}>{i18n('Tools.YtDlpCancel')}</button>
                <button type="button" class={`${styles.btn} ${styles.primary}`} disabled={busy()} onClick={() => {
                  setTarget({kind: 'drive', owner, parentId: path()[path().length - 1]?.id || '',
                    title: [I18n.format('Drive.Files', true), ...path().map(f => f.name)].join(' / ')});
                  closeFolders();
                }}>{i18n('Drive.Confirm')}</button>
              </div>
            </div>
          </Show>
          <div class={styles.mutedNote}>
            {i18n(destination() === 'telegram' ? 'Tools.YtDlpTelegramHint' : 'Tools.YtDlpDriveHint')}
            <Show when={stream()}> {i18n('Tools.YtDlpTransferHint')}</Show>
          </div>
        </Show>
      </div>
    </Show>
  );

  const transferSummary = (task: YtDlpTask) => {
    const transfer = task.request?.transfer;
    if(!transfer) return;
    const name = transfer.target.kind === 'telegram' ? 'Telegram' : I18n.format('Drive.Guangya', true);
    const deferred = transfer.stream && !task.streamed && ['uploading', 'sending', 'completed'].includes(task.status);
    return [name + ' · ' + transfer.target.title,
      I18n.format(deferred ? 'Tools.YtDlpDeferred' : transfer.stream ? 'Drive.TelegramStream' : 'Drive.TelegramNormal', true),
      task.uploaded && task.status === 'downloading' ? '↑ ' + formatByteCount(task.uploaded) : ''
    ].filter(Boolean).join(' · ');
  };

  const renderTask = (task: YtDlpTask) => {
    const isActive = () => isActiveStatus(task.status);
    const summary = transferSummary(task);
    const indeterminate = () => task.status === 'queued' || task.status === 'fetching' || task.status === 'processing' || !task.progress;
    const details = () => {
      const parts: string[] = [];
      if(task.status === 'downloading' && task.speed && task.speed > 0) parts.push(`${formatByteCount(task.speed)}/s`);
      if(task.status === 'uploading' || task.status === 'sending') {
        parts.push(`↑ ${formatByteCount(task.uploaded) || '0'} / ${formatByteCount(task.fileSize)}`);
      } else if(task.totalBytes && task.totalBytes > 0) {
        parts.push(task.status === 'completed' ?
          formatByteCount(task.fileSize || task.totalBytes) :
          `${formatByteCount(task.downloadedBytes || 0)} / ${formatByteCount(task.totalBytes)}`);
      } else if(task.status === 'completed' && task.fileSize) {
        parts.push(formatByteCount(task.fileSize));
      }
      if(task.status === 'downloading' && task.eta && task.eta > 0) parts.push(`ETA ${toHHMMSS(Math.round(task.eta))}`);
      if(isActive() && task.progress) parts.push(`${Math.round(task.progress)}%`);
      if(task.extractor) parts.push(task.extractor);
      return parts;
    };

    return (
      <div class={styles.task} data-status={task.status}>
        <div class={styles.taskMain}>
          <div class={styles.taskThumb}>
            <Show
              when={task.thumbnailDataUrl}
              fallback={<Glyph name={task.request?.mode === 'audio' ? 'audio' : 'video'} class={styles.taskThumbGlyph} />}
            >
              <img src={task.thumbnailDataUrl} alt="" />
            </Show>
            <Show when={isActive()}>
              <span class={styles.taskThumbOverlay}>
                <ProgressRing progress={task.progress || 0} indeterminate={indeterminate()} />
              </span>
            </Show>
            <Show when={task.status === 'completed'}>
              <span class={`${styles.taskBadge} ${styles.ok}`}><Glyph name="check" /></span>
            </Show>
            <Show when={task.status === 'failed' || task.status === 'cancelled'}>
              <span class={`${styles.taskBadge} ${styles.bad}`}><Glyph name="close" /></span>
            </Show>
          </div>

          <div class={styles.taskBody}>
            <div class={styles.taskTitle} title={task.outputName || task.title}>
              {task.outputName || task.title || task.url}
            </div>
            <Show when={task.request?.transfer}>
              <div class={styles.taskDestination} title={summary}><bdi>{summary}</bdi></div>
            </Show>
            <div class={styles.taskSub}>
              <span class={styles.statusTag} data-status={task.status}>{i18n(STATUS_KEYS[task.status])}</span>
              <Show when={task.stage}>
                <span class={styles.taskStage}>{task.stage}</span>
              </Show>
              <For each={details()}>
                {(part) => <span class={styles.taskDetail}>{part}</span>}
              </For>
            </div>
            <Show when={isActive()}>
              <div class={styles.progressTrack} classList={{[styles.indeterminate]: indeterminate()}}>
                <div
                  class={styles.progressFill}
                  style={{width: `${Math.max(0, Math.min(100, task.progress || 0))}%`}}
                />
              </div>
            </Show>
          </div>

          <div class={styles.taskActions}>
            <Show when={isActive() && task.status !== 'sending'}>
              <IconButton
                icon="close"
                label="Tools.YtDlpCancel"
                tone="danger"
                onClick={() => void cancelYtDlpTask(task.id).then(refreshTasks)}
              />
            </Show>
            <Show when={task.status === 'completed' && !task.request?.transfer}>
              <IconButton icon="play" label="Tools.YtDlpOpenFile" tone="primary" onClick={() => void handleOpenFile(task.id, false)} />
              <Show when={!android}>
                <IconButton icon="folder" label="Tools.YtDlpShowFolder" onClick={() => void handleOpenFile(task.id, true)} />
              </Show>
            </Show>
            <Show when={task.status === 'failed' || task.status === 'cancelled'}>
              <IconButton
                icon="retry"
                label="Tools.YtDlpRetry"
                tone="primary"
                onClick={() => retryTask(task)}
              />
            </Show>
            <IconButton
              icon={task.logs?.length ? 'terminal' : 'info'}
              label="Tools.YtDlpTaskDetails"
              onClick={() => {
                setCopiedUrl(false);
                setDetailTaskId(task.id);
              }}
            />
            <Show when={!isActive()}>
              <IconButton
                icon="trash"
                label="Tools.YtDlpRemove"
                onClick={() => void ytdlpClient.remove(task.id).then(refreshTasks)}
              />
            </Show>
          </div>
        </div>

        <Show when={task.error}>
          <div class={styles.taskError}>
            <Glyph name="alert" class={styles.taskErrorIcon} />
            <span class={styles.errorText}>{transferError(task.error)}</span>
            <Show when={isAuthLikeYtDlpError(task.error)}>
              {renderAuthFix(task.url)}
            </Show>
          </div>
        </Show>
      </div>
    );
  };

  const statusLine = () => {
    if(envError()) return <span class={styles.subtitleWarn}>{i18n('Tools.YtDlpEnvMissing')}</span>;
    const s = env();
    if(!s) return <span>…</span>;
    if(activeCount() > 0) {
      return <span class={styles.subtitleActive}>{i18n('Tools.YtDlpStatusDownloading')} · {activeCount()}</span>;
    }
    if(envReady()) {
      return <span class={styles.subtitleOk}>{i18n('Tools.YtDlpEnvReady')} · yt-dlp {formatCleanVersion(s.ytdlp?.version)}</span>;
    }
    return <span class={styles.subtitleWarn}>{i18n('Tools.YtDlpEnvMissing')}</span>;
  };

  const renderSidebarNavItem = (item: NavItemDef) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab() === item.id}
      class={styles.navItem}
      classList={{[styles.active]: tab() === item.id}}
      onClick={() => switchTab(item.id)}
    >
      <Glyph name={item.icon} class={styles.navItemIcon} />
      <span class={styles.navItemLabel}>{i18n(item.label)}</span>
      <Show when={item.badge && item.badge() > 0}>
        <span class={styles.badge}>{item.badge()}</span>
      </Show>
      <Show when={item.warn?.()}>
        <span class={styles.warnDot} />
      </Show>
    </button>
  );

  const inspectSummaryText = createMemo(() => {
    if(mode() === 'audio') {
      return `${I18n.format('Tools.YtDlpModeAudio', true)} · ${audioFormat().toUpperCase()}`;
    }
    if(mode() === 'custom') {
      return `${I18n.format('Tools.YtDlpModeCustom', true)} · ${formatId() || '-'}`;
    }
    return `${I18n.format('Tools.YtDlpModeVideo', true)} · ${formatQualityShort(quality())} · ${videoContainer().toUpperCase()}`;
  });

  return (
    <DropdownHostContext.Provider value={dropdownHost}>
    <div ref={rootEl} class={styles.root} classList={{[styles.android]: android}}>
      <div class={styles.shell}>
        {/* ================================================================ */}
        {/* Desktop Left Navigation Sidebar (auto-hides on narrow / Android)  */}
        {/* ================================================================ */}
        <aside class={styles.sidebar} aria-label="Navigation">
          <div class={styles.sidebarBrand}>
            <Show when={props.onClose}>
              <button type="button" class={styles.backBtn} data-mobile-back onClick={() => props.onClose?.()} aria-label="Back">
                <IconTsx icon="left" />
              </button>
            </Show>
            <span class={styles.brandAvatar}><YtDlpIcon /></span>
            <div class={styles.brandText}>
              <span class={styles.brandTitle}>{i18n('Tools.YtDlp')}</span>
              <span class={styles.brandSubtitle}>{statusLine()}</span>
            </div>
          </div>

          <nav class={styles.sidebarNav} role="tablist" data-no-drag>
            <div class={styles.navGroup}>
              <span class={styles.navGroupLabel}>{i18n('Tools.YtDlpNavMain')}</span>
              <For each={mainNavItems}>
                {(item) => renderSidebarNavItem(item)}
              </For>
            </div>
            <div class={styles.navGroup}>
              <span class={styles.navGroupLabel}>{i18n('Tools.YtDlpNavSystem')}</span>
              <For each={systemNavItems}>
                {(item) => renderSidebarNavItem(item)}
              </For>
            </div>
          </nav>

          <div class={styles.sidebarFooter}>
            <button
              type="button"
              class={styles.sidebarFootBtn}
              title={effectiveDownloadDir() || 'Downloads'}
              onClick={() => switchTab('settings')}
            >
              <Glyph name="folder" class={styles.sidebarFootIcon} />
              <span class={styles.sidebarFootText}>{formatPathShort(effectiveDownloadDir())}</span>
            </button>
            <button
              type="button"
              class={styles.sidebarHealth}
              onClick={() => switchTab('environment')}
            >
              <span class={styles.healthDot} classList={{[styles.ok]: envReady(), [styles.bad]: !!env() && !envReady()}} />
              <span class={styles.sidebarFootText}>
                yt-dlp {env()?.ytdlp?.ready ? '✓' : '·'} FFmpeg {env()?.ffmpeg?.ready ? '✓' : '·'} {formatRuntimeLabel(env()?.jsRuntime?.name, android)} {env()?.jsRuntime?.ready ? '✓' : '·'}
              </span>
            </button>
          </div>
        </aside>

        {/* ================================================================ */}
        {/* Main Workspace Column (Desktop right pane & Android full body)    */}
        {/* ================================================================ */}
        <div class={styles.mainPane}>
          {/* Single-row top bar: desktop shows current section title; mobile shows brand + back */}
          <header class={styles.topBar}>
            <div class={styles.topBarDesktop}>
              <span class={styles.topBarIcon}><Glyph name={activeNav().icon} /></span>
              <span class={styles.topBarTitle}>{i18n(activeNav().label)}</span>
              <Show when={tab() === 'workbench' && activeCount() > 0}>
                <span class={styles.badge}>{activeCount()}</span>
              </Show>
              <Show when={tab() === 'accounts' && loggedInSitesCount() > 0}>
                <span class={styles.countBadge}>{loggedInSitesCount()}</span>
              </Show>
              <Show when={tab() === 'settings' && savedNotice()}>
                <span class={styles.savedPill}>
                  <Glyph name="check" />
                  {i18n(savedNotice() === 'reset' ? 'Tools.YtDlpSettingsReset' : 'Tools.YtDlpSettingsSaved')}
                </span>
              </Show>
            </div>

            <div class={styles.topBarMobile}>
              <Show when={props.onClose}>
                <button type="button" class={styles.backBtn} data-mobile-back onClick={() => {if(!closeOverlay()) props.onClose?.();}} aria-label="Back">
                  <IconTsx icon="left" />
                </button>
              </Show>
              <span class={styles.brandAvatar}><YtDlpIcon /></span>
              <div class={styles.brandText}>
                <span class={styles.brandTitle}>{i18n('Tools.YtDlp')}</span>
                <span class={styles.brandSubtitle}>{statusLine()}</span>
              </div>
              <Show when={tab() === 'settings' && savedNotice()}>
                <span class={styles.savedPill}>
                  <Glyph name="check" />
                  {i18n(savedNotice() === 'reset' ? 'Tools.YtDlpSettingsReset' : 'Tools.YtDlpSettingsSaved')}
                </span>
              </Show>
            </div>
          </header>

          <div class={styles.scroll}>
            <div class={styles.content}>
              <Show when={envError()}>
                <Banner tone="error">{envError()}</Banner>
              </Show>

              <Show when={actionError()}>
                <Banner tone="error">
                  <span class={styles.errorText}>{actionError()}</span>
                  <button type="button" class={styles.bannerClose} aria-label="Close" onClick={() => setActionError('')}>
                    <Glyph name="close" />
                  </button>
                </Banner>
              </Show>

              {/* ============================================================ */}
              {/* Workbench: Hero Composer + Quick Parameter Bar + Full Queue   */}
              {/* ============================================================ */}
              <Show when={tab() === 'workbench'}>
                <section class={`${styles.card} ${styles.composerCard}`}>
                  <div class={styles.composer}>
                    <Glyph name="link" class={styles.composerIcon} />
                    <textarea
                      class={styles.urlTextarea}
                      value={urlInput()}
                      onInput={(e) => setUrlInput(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                          e.preventDefault();
                          void handleInspect();
                        }
                      }}
                      placeholder={I18n.format('Tools.YtDlpUrlPlaceholder', true)}
                      spellcheck={false}
                    />
                    <Show when={urlInput()}>
                      <button
                        type="button"
                        class={styles.composerClear}
                        aria-label="Clear"
                        onClick={() => {
                          setUrlInput('');
                          setInspectError('');
                        }}
                      >
                        <Glyph name="close" />
                      </button>
                    </Show>
                  </div>

                  <Show when={inspectError()}>
                    <Banner tone="error">
                      <div class={styles.errorRow}>
                        <span class={styles.errorText}>{inspectError()}</span>
                        <Show when={isAuthLikeYtDlpError(inspectError())}>
                          {renderAuthFix(extractUrls(urlInput())[0])}
                        </Show>
                      </div>
                    </Banner>
                  </Show>

                  <div class={styles.composerActions}>
                    <button type="button" class={`${styles.btn} ${styles.plain}`} onClick={() => void handlePaste()}>
                      <Glyph name="clipboard" />
                      <span>{i18n('Tools.YtDlpPaste')}</span>
                    </button>
                    <Show when={urlCount() > 1}>
                      <span class={styles.countChip}>
                        <Glyph name="stack" />
                        {i18n('Tools.YtDlpLinksCount', [String(urlCount())])}
                      </span>
                    </Show>
                    <Show when={inspectResult() && !inspectModalOpen()}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.tonal} ${styles.reopenBtn}`}
                        onClick={() => setInspectModalOpen(true)}
                        title={inspectResult()?.title}
                      >
                        <Glyph name="film" />
                        <span class={styles.reopenText}>{i18n('Tools.YtDlpReopenInspect')}</span>
                      </button>
                    </Show>
                    <span class={styles.spacer} />
                    <button
                      type="button"
                      class={`${styles.btn} ${styles.tonal}`}
                      disabled={inspecting() || !urlInput().trim()}
                      onClick={() => void handleInspect()}
                    >
                      <Show when={inspecting()} fallback={<Glyph name="search" />}>
                        <span class={styles.spinner} />
                      </Show>
                      <span>{inspecting() ? i18n('Tools.YtDlpInspecting') : i18n('Tools.YtDlpInspect')}</span>
                    </button>
                    <button
                      type="button"
                      class={`${styles.btn} ${styles.primary}`}
                      disabled={inspecting() || !canSubmit() || !urlInput().trim()}
                      onClick={() => void handleQuickDownload()}
                    >
                      <Glyph name="bolt" />
                      <span>{i18n(local() ? 'Tools.YtDlpQuickDownload' : 'Tools.YtDlpStartTransfer')}</span>
                    </button>
                  </div>

                  {/* Quick parameter pill strip: adjust mode/quality/format/dir before quick download */}
                  <div class={styles.quickBar}>
                    <QuickSelectPill
                      name="quickMode"
                      icon={mode() === 'audio' ? 'audio' : 'video'}
                      value={mode() === 'audio' ? 'audio' : 'video'}
                      title={I18n.formatReactive('Tools.YtDlpDownloadOptions')}
                      options={modeQuickOptions()}
                      onChange={(v) => setMode(v)}
                    />

                    <Show when={mode() !== 'audio'}>
                      <QuickSelectPill
                        name="quickQuality"
                        value={quality()}
                        title={I18n.formatReactive('Tools.YtDlpQuality')}
                        options={qualityOptions()}
                        onChange={(v) => setQuality(v)}
                      />
                      <QuickSelectPill
                        name="quickContainer"
                        value={videoContainer()}
                        title={I18n.formatReactive('Tools.YtDlpContainer')}
                        options={containerOptions()}
                        onChange={(v) => setVideoContainer(v)}
                      />
                    </Show>

                    <Show when={mode() === 'audio'}>
                      <QuickSelectPill
                        name="quickAudioFormat"
                        value={audioFormat()}
                        title={I18n.formatReactive('Tools.YtDlpAudioFormat')}
                        options={audioOptions()}
                        onChange={(v) => setAudioFormat(v)}
                      />
                    </Show>

                    <button
                      type="button"
                      class={styles.quickPillBtn}
                      classList={{[styles.active]: hasCustomSettings()}}
                      data-open-settings="1"
                      onClick={() => switchTab('settings')}
                    >
                      <Glyph name="settings" class={styles.quickPillIcon} />
                      <span>{i18n('Tools.YtDlpSettings')}</span>
                      <Show when={hasCustomSettings()}>
                        <span class={styles.quickDot} />
                      </Show>
                    </button>

                    <span class={styles.kbd}>Ctrl ↵</span>
                  </div>

                  <TransferOptions />

                  <div class={styles.composerHint}>
                    <Glyph name="globe" />
                    <span>{i18n('Tools.YtDlpHeroHint')}</span>
                  </div>
                </section>

                {/* Full-width Download Queue */}
                <section class={`${styles.card} ${styles.queueCard}`}>
                  <CardHeader
                    icon="download"
                    title={i18n('Tools.YtDlpQueue')}
                    extra={<Show when={tasks().length}><span class={styles.countBadge}>{tasks().length}</span></Show>}
                  >
                    <Show when={tasks().some((t) => t.status === 'completed')}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.plain}`}
                        onClick={() => void ytdlpClient.clear('completed', account).then(refreshTasks)}
                      >
                        {i18n('Tools.YtDlpClearCompleted')}
                      </button>
                    </Show>
                  </CardHeader>

                  <div class={styles.filterRow}>
                    <For each={['all', 'active', 'completed', 'failed'] as TaskFilter[]}>
                      {(key) => (
                        <button
                          type="button"
                          class={styles.filterChip}
                          classList={{[styles.active]: filter() === key}}
                          onClick={() => setFilter(key)}
                        >
                          <span>{i18n(FILTER_KEYS[key])}</span>
                          <Show when={filterCounts()[key] > 0}>
                            <span class={styles.filterCount}>{filterCounts()[key]}</span>
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>

                  <Show
                    when={filteredTasks().length > 0}
                    fallback={
                      <div class={styles.empty}>
                        <span class={styles.emptyArt}>
                          <YtDlpIcon />
                        </span>
                        <span class={styles.emptyText}>{i18n('Tools.YtDlpEmptyQueue')}</span>
                      </div>
                    }
                  >
                    <div class={styles.taskList}>
                      <For each={filteredTasks()}>
                        {(task) => renderTask(task)}
                      </For>
                    </div>
                  </Show>
                </section>
              </Show>

              {/* ============================================================ */}
              {/* Accounts & cookies                                            */}
              {/* ============================================================ */}
              <Show when={tab() === 'accounts'}>
                <section class={styles.card}>
                  <CardHeader icon="globe" title={i18n('Tools.YtDlpSitesTitle')}>
                    <IconButton icon="refresh" label="Tools.YtDlpEnvRefresh" onClick={() => void refreshSites()} />
                  </CardHeader>

                  <Banner icon="shield">
                    {supportsInAppLogin() ? i18n('Tools.YtDlpSitesHint') : i18n('Tools.YtDlpSitesUnsupported')}
                  </Banner>

                  <Show when={siteError()}>
                    <Banner tone="error">{siteError()}</Banner>
                  </Show>

                  <button
                    type="button"
                    class={styles.cookiePolicyRow}
                    onClick={() => switchTab('settings')}
                  >
                    <span class={styles.pathTile}><Glyph name="settings" /></span>
                    <span class={styles.cookiePolicyText}>
                      {i18n('Tools.YtDlpCookiePolicyCurrent', [cookieSourceLabel()])}
                    </span>
                    <Glyph name="chevronRight" class={styles.linkRowChevron} />
                  </button>

                  <div class={styles.siteGrid}>
                    <For each={primarySites()}>
                      {(site) => renderSiteCard(site)}
                    </For>
                  </div>

                  <Show when={moreSites().length > 0}>
                    <button
                      type="button"
                      class={styles.disclosure}
                      classList={{[styles.open]: showMoreSites()}}
                      aria-expanded={showMoreSites()}
                      onClick={() => setShowMoreSites((v) => !v)}
                    >
                      <Glyph name="plus" />
                      <span>
                        {showMoreSites() ?
                          i18n('Tools.YtDlpHideMoreSites') :
                          i18n('Tools.YtDlpMoreSites', [String(moreSites().length)])}
                      </span>
                      <Glyph name="chevronDown" class={styles.disclosureChevron} />
                    </button>
                    <Show when={showMoreSites() || moreSites().some((s) => s.loggedIn)}>
                      <div class={styles.siteGrid}>
                        <For each={showMoreSites() ? moreSites() : moreSites().filter((s) => s.loggedIn)}>
                          {(site) => renderSiteCard(site)}
                        </For>
                      </div>
                    </Show>
                  </Show>

                  <div class={styles.sectionLabel}>{i18n('Tools.YtDlpCustomSitesTitle')}</div>
                  <Show when={customSites().length > 0}>
                    <div class={styles.siteGrid}>
                      <For each={customSites()}>
                        {(site) => renderSiteCard(site)}
                      </For>
                    </div>
                  </Show>
                  <div class={styles.customForm}>
                    <TextField
                      value={customSiteUrl()}
                      onInput={setCustomSiteUrl}
                      onEnter={() => void handleAddCustomSite()}
                      placeholder={I18n.format('Tools.YtDlpCustomSiteUrlPlaceholder', true)}
                      icon="link"
                    />
                    <TextField
                      value={customSiteName()}
                      onInput={setCustomSiteName}
                      placeholder={I18n.format('Tools.YtDlpCustomSiteNamePlaceholder', true)}
                    />
                    <button
                      type="button"
                      class={`${styles.btn} ${styles.tonal}`}
                      disabled={!customSiteUrl().trim()}
                      onClick={() => void handleAddCustomSite()}
                    >
                      <Glyph name="plus" />
                      <span>{i18n('Tools.YtDlpCustomSiteAdd')}</span>
                    </button>
                  </div>
                </section>

                <section class={styles.card}>
                  <CardHeader icon="cookie" title={i18n('Tools.YtDlpManualCookiesTitle')}>
                    <button type="button" class={`${styles.btn} ${styles.small} ${styles.plain}`} onClick={handleImportCookies}>
                      {i18n('Tools.YtDlpImportCookies')}
                    </button>
                    <Show when={config().cookiesText}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.dangerPlain}`}
                        onClick={() => setConfig((prev) => ({...prev, cookiesText: ''}))}
                      >
                        {i18n('Tools.YtDlpClearCookies')}
                      </button>
                    </Show>
                  </CardHeader>
                  <div class={styles.mutedNote}>{i18n('Tools.YtDlpManualCookiesHint')}</div>
                  <textarea
                    class={styles.codeArea}
                    value={config().cookiesText}
                    onInput={(e) => setConfig((prev) => ({...prev, cookiesText: e.currentTarget.value}))}
                    placeholder={I18n.format('Tools.YtDlpCookiesPlaceholder', true)}
                    spellcheck={false}
                  />
                  <div class={styles.cardFooter}>
                    <Show when={cookiesSavedNotice()} fallback={<span />}>
                      <span class={styles.savedNote}><Glyph name="check" />{i18n('Tools.YtDlpCookiesSaved')}</span>
                    </Show>
                    <button type="button" class={`${styles.btn} ${styles.primary}`} onClick={() => void handleSaveManualCookies()}>
                      <Glyph name="save" />
                      <span>{i18n('Tools.YtDlpSaveCookies')}</span>
                    </button>
                  </div>
                </section>
              </Show>

              {/* ============================================================ */}
              {/* Environment & storage (independent section)                   */}
              {/* ============================================================ */}
              <Show when={tab() === 'environment'}>
                <section class={styles.card}>
                  <CardHeader icon="chip" title={i18n('Tools.YtDlpEnvTitle')}>
                    <IconButton icon="refresh" label="Tools.YtDlpEnvRefresh" onClick={() => void refreshStatus()} />
                  </CardHeader>
                  <Banner tone="success" icon="shield">{i18n('Tools.YtDlpEnvIsolated')}</Banner>
                  <div class={styles.envList}>
                    {([
                      {key: 'ytdlp', name: () => 'yt-dlp', icon: 'download', tint: 'var(--primary-color)', logo: () => YTDLP_TOOL_ICON, bleed: true},
                      {key: 'ffmpeg', name: () => 'FFmpeg', icon: 'film', tint: '#4fae4e', logo: () => FFMPEG_TOOL_ICON, bleed: false},
                      {
                        key: 'jsRuntime',
                        name: () => `JS Runtime · ${formatRuntimeLabel(env()?.jsRuntime?.name, android)}`,
                        icon: 'code',
                        tint: '#e5a13a',
                        logo: () => (env()?.jsRuntime?.name || '').toLowerCase() === 'quickjs' || (android && !env()?.jsRuntime?.name) ? undefined : DENO_TOOL_ICON,
                        bleed: false
                      }
                    ] as {key: 'ytdlp' | 'ffmpeg' | 'jsRuntime', name: () => string, icon: GlyphName, tint: string, logo: () => string | undefined, bleed?: boolean}[]).map((item) => {
                      const dep = () => env()?.[item.key];
                      return (
                        <div class={styles.envItem}>
                          <Show
                            when={item.logo()}
                            fallback={<span class={styles.envTile} style={{'--tile-color': item.tint}}><Glyph name={item.icon} /></span>}
                          >
                            {(src) => (
                              <span class={`${styles.envTile} ${styles.envTileLogo}`} classList={{[styles.bleed]: !!item.bleed}}>
                                <img src={src()} alt="" draggable={false} />
                              </span>
                            )}
                          </Show>
                          <div class={styles.envText}>
                            <span class={styles.envName}>{item.name()}</span>
                            <span class={styles.envVersion}>
                              {dep()?.ready ? formatCleanVersion(dep()?.version) : (dep()?.error || '-')}
                            </span>
                          </div>
                          <span class={styles.envState} classList={{[styles.missing]: !dep()?.ready}}>
                            <Glyph name={dep()?.ready ? 'check' : 'alert'} />
                            {dep()?.ready ? i18n('Tools.YtDlpEnvReady') : i18n('Tools.YtDlpEnvMissing')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section class={styles.card}>
                  <CardHeader icon="folder" title={i18n('Tools.YtDlpStorageTitle')}>
                    <button type="button" class={`${styles.btn} ${styles.small} ${styles.dangerPlain}`} onClick={() => void handleClearCache()}>
                      <Glyph name="trash" />
                      <span>{i18n('Tools.YtDlpClearCache')}</span>
                    </button>
                  </CardHeader>
                  <div class={styles.pathList}>
                    <PathRow icon="stack" label={i18n('Tools.YtDlpCacheDirLabel')} path={storagePaths()?.cacheDir || 'Cache/YtDlp'} />
                    <PathRow icon="cookie" label={i18n('Tools.YtDlpLoginDirLabel')} path={storagePaths()?.loginDir || 'Login/YtDlp'} />
                  </div>
                  <Show when={cacheClearedNotice()}>
                    <span class={styles.savedNote}><Glyph name="check" />{cacheClearedNotice()}</span>
                  </Show>
                </section>
              </Show>

              {/* ============================================================ */}
              {/* Settings (Telegram Web K native style)                        */}
              {/* ============================================================ */}
              <Show when={tab() === 'settings'}>
                <YtDlpSettingsView
                  config={config()}
                  defaultDownloadDir={env()?.defaultDownloadDir}
                  loggedInSitesCount={loggedInSitesCount()}
                  supportsTransfer={nativeTransfers}
                  transferMethods={transferMethods()}
                  resetToken={settingsResetToken()}
                  onUpdateConfig={(patch) => void updateConfig(patch)}
                  onPickDir={() => void handlePickDownloadDir('settings')}
                  onUpdateTransfer={updateTransferMethods}
                  onOpenAccounts={() => switchTab('accounts')}
                  onReset={() => void handleResetSettings()}
                />
              </Show>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================== */}
      {/* Mobile / Android Bottom Navigation Bar (auto-hides on desktop)      */}
      {/* ================================================================== */}
      <nav class={styles.bottomNav} role="tablist" aria-label="Navigation">
        <For each={NAV_ITEMS}>
          {(item) => (
            <button
              type="button"
              role="tab"
              aria-selected={tab() === item.id}
              class={styles.bottomNavItem}
              classList={{[styles.active]: tab() === item.id}}
              onClick={() => switchTab(item.id)}
            >
              <span class={styles.bottomNavIconWrap}>
                <Glyph name={item.icon} class={styles.bottomNavIcon} />
                <Show when={item.badge && item.badge() > 0}>
                  <span class={styles.bottomBadge}>{item.badge()}</span>
                </Show>
                <Show when={item.warn?.()}>
                  <span class={styles.bottomWarnDot} />
                </Show>
              </span>
              <span class={styles.bottomNavLabel}>{i18n(item.label)}</span>
            </button>
          )}
        </For>
      </nav>

      {/* ================================================================== */}
      {/* Inspect & Configure Centered Large Modal (Bottom Sheet on Android)  */}
      {/* ================================================================== */}
      <Show when={inspectResult()}>
        {(info) => (
          <AdaptiveDialog
            open={inspectModalOpen()}
            onClose={() => setInspectModalOpen(false)}
            icon={info().isPlaylist ? 'stack' : 'film'}
            title={i18n('Tools.YtDlpInspectResult')}
            headerExtra={
              <Show when={info().extractor}>
                <span class={`${styles.pill} ${styles.pillAccent}`}>{info().extractor}</span>
              </Show>
            }
            footer={
              <>
                <div class={styles.modalFooterMeta}>
                  <span class={styles.pill}>{inspectSummaryText()}</span>
                  <Show when={info().isPlaylist && info().entries?.length}>
                    <span class={styles.pill}>
                      {selectedEntries().size} / {info().entries.length}
                    </span>
                  </Show>
                </div>
                <div class={styles.modalFooterActions}>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.plain}`}
                    onClick={() => setInspectModalOpen(false)}
                  >
                    {i18n('Tools.YtDlpCancel')}
                  </button>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.primary}`}
                    disabled={!canSubmit() || info().isPlaylist && selectedEntries().size === 0}
                    onClick={() => void handleStartFromPreview()}
                  >
                    <Glyph name="download" />
                    <span>
                      {!local() ? i18n('Tools.YtDlpStartTransfer') : info().isPlaylist ?
                        i18n('Tools.YtDlpDownloadSelected', [String(selectedEntries().size)]) :
                        i18n('Tools.YtDlpStartDownload')}
                    </span>
                  </button>
                </div>
              </>
            }
          >
            <div class={styles.inspectLayout}>
              {/* Left pane: Media preview & Playlist selector */}
              <div class={styles.inspectMediaPane}>
                <div class={styles.preview}>
                  <div class={styles.previewThumb}>
                    <Show
                      when={info().thumbnailDataUrl}
                      fallback={<Glyph name={info().isPlaylist ? 'stack' : 'video'} class={styles.previewThumbGlyph} />}
                    >
                      <img src={info().thumbnailDataUrl} alt="" />
                    </Show>
                    <Show when={info().duration && info().duration > 0}>
                      <span class={styles.durationBadge}>{toHHMMSS(Math.round(info().duration))}</span>
                    </Show>
                    <Show when={info().isPlaylist && info().entries?.length}>
                      <span class={styles.durationBadge}>
                        <Glyph name="stack" />
                        {info().playlistCount || info().entries.length}
                      </span>
                    </Show>
                  </div>
                  <div class={styles.previewMeta}>
                    <div class={styles.previewTitle} title={info().title}>{info().title}</div>
                    <Show when={info().uploader}>
                      <div class={styles.previewUploader}>
                        <Glyph name="user" />
                        <span>{info().uploader}</span>
                      </div>
                    </Show>
                    <div class={styles.metaPills}>
                      <Show when={info().extractor}>
                        <span class={`${styles.pill} ${styles.pillAccent}`}>{info().extractor}</span>
                      </Show>
                      <Show when={info().formats?.length}>
                        <span class={styles.pill}>
                          <Glyph name="film" />
                          {info().formats.length}
                        </span>
                      </Show>
                    </div>
                  </div>
                </div>

                {/* Playlist item selection */}
                <Show when={info().isPlaylist && info().entries?.length}>
                  {(() => {
                    const entries = () => info().entries || [];
                    const visibleEntries = createMemo(() => {
                      const q = playlistFilter().trim().toLowerCase();
                      if(!q) return entries();
                      return entries().filter((e) =>
                        e.title.toLowerCase().includes(q) ||
                        (e.uploader || '').toLowerCase().includes(q) ||
                        String(e.index) === q
                      );
                    });
                    const isWatchWithList = () => /[?&]v=[^&]+|bilibili\.com\/video\/(BV|av)/i.test(extractUrls(urlInput())[0] || '');
                    return (
                      <div class={styles.playlist}>
                        <div class={styles.playlistHead}>
                          <span class={styles.sectionLabel}>
                            {info().playlistCount && info().playlistCount > entries().length ?
                              i18n('Tools.YtDlpPlaylistItemsTotal', [String(entries().length), String(info().playlistCount)]) :
                              i18n('Tools.YtDlpPlaylistItems', [String(entries().length)])}
                          </span>
                          <span class={styles.selectionCount}>{selectedEntries().size} / {entries().length}</span>
                        </div>
                        <div class={styles.playlistTools}>
                          <TextField
                            value={playlistFilter()}
                            onInput={setPlaylistFilter}
                            placeholder={I18n.format('Tools.YtDlpPlaylistFilter', true)}
                            icon="search"
                          />
                          <div class={styles.chipGroup}>
                            <Show when={isWatchWithList()}>
                              <button type="button" class={styles.chip} onClick={() => void handleInspect(false)}>
                                {i18n('Tools.YtDlpSingleVideoOnly')}
                              </button>
                            </Show>
                            <button
                              type="button"
                              class={styles.chip}
                              onClick={() => setSelectedEntries(new Set(visibleEntries().filter((e) => !e.unavailable).map((e) => e.index)))}
                            >
                              {i18n('Tools.YtDlpSelectAll')}
                            </button>
                            <button
                              type="button"
                              class={styles.chip}
                              onClick={() => {
                                const next = new Set(selectedEntries());
                                for(const e of visibleEntries()) {
                                  if(e.unavailable) continue;
                                  if(next.has(e.index)) next.delete(e.index);
                                  else next.add(e.index);
                                }
                                setSelectedEntries(next);
                              }}
                            >
                              {i18n('Tools.YtDlpSelectInvert')}
                            </button>
                            <button type="button" class={styles.chip} onClick={() => setSelectedEntries(new Set<number>())}>
                              {i18n('Tools.YtDlpSelectNone')}
                            </button>
                          </div>
                        </div>
                        <div class={styles.playlistBox}>
                          <For each={visibleEntries()}>
                            {(entry) => (
                              <div
                                class={styles.playlistRow}
                                classList={{
                                  [styles.dimmed]: !!entry.unavailable,
                                  [styles.selected]: selectedEntries().has(entry.index)
                                }}
                              >
                                <label class={styles.playlistItem}>
                                  <input
                                    type="checkbox"
                                    disabled={!!entry.unavailable}
                                    checked={selectedEntries().has(entry.index)}
                                    onChange={() => togglePlaylistEntry(entry.index)}
                                  />
                                  <CheckBox checked={selectedEntries().has(entry.index)} />
                                  <span class={styles.playlistIndex}>{entry.index}</span>
                                  <span class={styles.playlistText}>
                                    <span class={styles.playlistTitle} title={entry.title}>{entry.title}</span>
                                    <Show when={entry.uploader || (entry.duration && entry.duration > 0)}>
                                      <span class={styles.playlistSub}>
                                        {[
                                          entry.uploader,
                                          entry.duration && entry.duration > 0 ? toHHMMSS(Math.round(entry.duration)) : ''
                                        ].filter(Boolean).join(' · ')}
                                      </span>
                                    </Show>
                                  </span>
                                </label>
                                <Show when={!entry.unavailable}>
                                  <IconButton
                                    icon="download"
                                    label={local() ? 'Tools.YtDlpDownloadOne' : 'Tools.YtDlpStartTransfer'}
                                    disabled={!canSubmit()}
                                    tone="primary"
                                    onClick={() => {
                                      const hasOwnUrl = entry.url && /^https?:\/\//i.test(entry.url) && entry.url !== info().webpageUrl;
                                      void submit([buildDownloadPayload(hasOwnUrl ? entry.url : info().webpageUrl, {
                                        title: entry.title,
                                        extractor: info().extractor,
                                        playlistItems: hasOwnUrl ? undefined : String(entry.index)
                                      })]);
                                    }}
                                  />
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    );
                  })()}
                </Show>
              </div>

              {/* Right pane: Extensible Download Options with Sub-Tabs */}
              <div class={styles.inspectOptionsPane}>
                <div class={styles.subTabs} role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inspectOptTab() === 'basic'}
                    class={styles.subTab}
                    classList={{[styles.active]: inspectOptTab() === 'basic'}}
                    onClick={() => setInspectOptTab('basic')}
                  >
                    {i18n('Tools.YtDlpBasicOptions')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inspectOptTab() === 'advanced'}
                    class={styles.subTab}
                    classList={{[styles.active]: inspectOptTab() === 'advanced'}}
                    onClick={() => setInspectOptTab('advanced')}
                  >
                    {i18n('Tools.YtDlpAdvanced')}
                  </button>
                </div>

                <Show when={inspectOptTab() === 'basic'}>
                  <div class={styles.segmented} role="tablist">
                    <button
                      type="button"
                      class={styles.segBtn}
                      classList={{[styles.active]: mode() === 'video'}}
                      onClick={() => setMode('video')}
                    >
                      <Glyph name="video" />
                      <span>{i18n('Tools.YtDlpModeVideo')}</span>
                    </button>
                    <button
                      type="button"
                      class={styles.segBtn}
                      classList={{[styles.active]: mode() === 'audio'}}
                      onClick={() => setMode('audio')}
                    >
                      <Glyph name="audio" />
                      <span>{i18n('Tools.YtDlpModeAudio')}</span>
                    </button>
                    <Show when={!info().isPlaylist}>
                      <button
                        type="button"
                        class={styles.segBtn}
                        classList={{[styles.active]: mode() === 'custom'}}
                        onClick={() => setMode('custom')}
                      >
                        <Glyph name="sliders" />
                        <span>{i18n('Tools.YtDlpModeCustom')}</span>
                      </button>
                    </Show>
                  </div>

                  <div class={styles.formGrid}>
                    <Show when={mode() === 'video'}>
                      <SelectField
                        name="inspectQuality"
                        label={i18n('Tools.YtDlpQuality')}
                        ariaLabel={I18n.formatReactive('Tools.YtDlpQuality')}
                        value={quality()}
                        options={qualityOptions()}
                        onChange={(v) => setQuality(v)}
                      />
                      <SelectField
                        name="inspectContainer"
                        label={i18n('Tools.YtDlpContainer')}
                        ariaLabel={I18n.formatReactive('Tools.YtDlpContainer')}
                        value={videoContainer()}
                        options={containerOptions()}
                        onChange={(v) => setVideoContainer(v)}
                      />
                    </Show>

                    <Show when={mode() === 'audio'}>
                      <SelectField
                        name="inspectAudioFormat"
                        label={i18n('Tools.YtDlpAudioFormat')}
                        ariaLabel={I18n.formatReactive('Tools.YtDlpAudioFormat')}
                        value={audioFormat()}
                        options={audioOptions()}
                        onChange={(v) => setAudioFormat(v)}
                        class={styles.spanAll}
                      />
                    </Show>

                    <Show when={mode() === 'custom'}>
                      <Show
                        when={info().formats?.length}
                        fallback={<div class={styles.mutedNote}>{i18n('Tools.YtDlpNoFormats')}</div>}
                      >
                        <SelectField
                          name="inspectFormat"
                          label={i18n('Tools.YtDlpFormat')}
                          ariaLabel={I18n.formatReactive('Tools.YtDlpFormat')}
                          value={formatId()}
                          options={(info().formats || []).map((f) => ({
                            value: f.formatId,
                            label: formatFormatOption(f)
                          }))}
                          onChange={setFormatId}
                          class={styles.spanAll}
                        />
                      </Show>
                    </Show>

                    <SelectField
                      name="inspectSubtitles"
                      label={i18n('Tools.YtDlpSubtitles')}
                      ariaLabel={I18n.formatReactive('Tools.YtDlpSubtitles')}
                      value={subtitles()}
                      options={subtitleOptions()}
                      onChange={(v) => setSubtitles(v)}
                      class={styles.spanAll}
                    />
                  </div>

                  <TransferOptions />
                  <Show when={local()}>
                    <PathRow icon="folder" label={i18n('Tools.YtDlpSaveTo')} path={effectiveDownloadDir() || 'Downloads'}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.plain}`}
                        onClick={() => void handlePickDownloadDir('form')}
                      >
                        {i18n('Tools.YtDlpChangeDir')}
                      </button>
                    </PathRow>
                  </Show>
                </Show>

                <Show when={inspectOptTab() === 'advanced'}>
                  <div class={styles.toggleGroup}>
                    <Toggle checked={!skipMetadata() && embedMetadata()} disabled={skipMetadata()} onChange={setEmbedMetadata}>
                      {i18n('Tools.YtDlpEmbedMetadata')}
                    </Toggle>
                    <Toggle checked={embedThumbnail()} onChange={setEmbedThumbnail}>
                      {i18n('Tools.YtDlpEmbedThumbnail')}
                    </Toggle>
                    <Show when={subtitles() !== 'none'}>
                      <Toggle checked={embedSubtitles()} onChange={setEmbedSubtitles}>
                        {i18n('Tools.YtDlpEmbedSubtitles')}
                      </Toggle>
                    </Show>
                  </div>

                  <TextField
                    label={i18n('Tools.YtDlpFilenameTemplate')}
                    value={overrideFilename()}
                    onInput={setOverrideFilename}
                    placeholder="%(title)s [%(id)s].%(ext)s"
                    mono
                  />
                </Show>
                <Show when={actionError()}><Banner tone="error">{actionError()}</Banner></Show>
              </div>
            </div>
          </AdaptiveDialog>
        )}
      </Show>

      {/* ================================================================== */}
      {/* Task Details & Logs Modal (Bottom Sheet on Android)                 */}
      {/* ================================================================== */}
      <Show when={detailTask()}>
        {(task) => {
          const isActive = () => isActiveStatus(task().status);
          return (
            <AdaptiveDialog
              open={!!detailTask()}
              onClose={() => setDetailTaskId('')}
              icon="terminal"
              size="medium"
              title={i18n('Tools.YtDlpTaskDetails')}
              headerExtra={
                <span class={styles.statusTag} data-status={task().status}>
                  {i18n(STATUS_KEYS[task().status])}
                </span>
              }
              footer={
                <>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.small} ${styles.plain}`}
                    onClick={() => void handleCopyUrl(task().url)}
                  >
                    <Glyph name={copiedUrl() ? 'check' : 'clipboard'} />
                    <span>{copiedUrl() ? i18n('Tools.YtDlpCopied') : i18n('Tools.YtDlpCopyUrl')}</span>
                  </button>
                  <div class={styles.modalFooterActions}>
                    <Show when={isActive() && task().status !== 'sending'}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.dangerPlain}`}
                        onClick={() => void cancelYtDlpTask(task().id).then(refreshTasks)}
                      >
                        <Glyph name="close" />
                        <span>{i18n('Tools.YtDlpCancel')}</span>
                      </button>
                    </Show>
                    <Show when={task().status === 'completed' && !task().request?.transfer}>
                      <Show when={!android}>
                        <button
                          type="button"
                          class={`${styles.btn} ${styles.small} ${styles.tonal}`}
                          onClick={() => void handleOpenFile(task().id, true)}
                        >
                          <Glyph name="folder" />
                          <span>{i18n('Tools.YtDlpShowFolder')}</span>
                        </button>
                      </Show>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.primary}`}
                        onClick={() => void handleOpenFile(task().id, false)}
                      >
                        <Glyph name="play" />
                        <span>{i18n('Tools.YtDlpOpenFile')}</span>
                      </button>
                    </Show>
                    <Show when={task().status === 'failed' || task().status === 'cancelled'}>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.small} ${styles.primary}`}
                        onClick={() => retryTask(task())}
                      >
                        <Glyph name="retry" />
                        <span>{i18n('Tools.YtDlpRetry')}</span>
                      </button>
                    </Show>
                  </div>
                </>
              }
            >
              <div class={styles.detailContent}>
                <div class={styles.detailTitle}>{task().outputName || task().title || task().url}</div>
                <div class={styles.detailUrl} title={task().url}>{task().url}</div>

                <PathRow
                  icon="folder"
                  label={i18n(task().request?.transfer ? 'Tools.YtDlpDestination' : 'Tools.YtDlpSaveTo')}
                  path={transferSummary(task()) || task().outputPath || task().downloadDir || 'Downloads'}
                />

                <Show when={task().error}>
                  <Banner tone="error">
                    <div class={styles.errorRow}>
                      <span class={styles.errorText}>{transferError(task().error)}</span>
                      <Show when={isAuthLikeYtDlpError(task().error)}>
                        {renderAuthFix(task().url)}
                      </Show>
                    </div>
                  </Banner>
                </Show>

                <Show when={task().logs?.length}>
                  <div class={styles.sectionLabel}>{i18n('Tools.YtDlpLogs')}</div>
                  <pre class={`${styles.logBox} ${styles.logBoxTall}`}>{task().logs.join('\n')}</pre>
                </Show>
              </div>
            </AdaptiveDialog>
          );
        }}
      </Show>

      {/* ================================================================== */}
      {/* Site Cookie Login Modal (Desktop Centered / Android Bottom Sheet)   */}
      {/* ================================================================== */}
      <Show when={cookieLoginSite()}>
        {(site) => (
          <AdaptiveDialog
            open={!!cookieLoginSite()}
            onClose={() => {
              if(!cookieLoginSaving()) setCookieLoginSite(undefined);
            }}
            icon="cookie"
            size="medium"
            title={i18n('Tools.YtDlpSiteCookieTitle', [getSiteDisplayName(site())])}
            footer={
              <>
                <div class={styles.modalFooterMeta}>
                  <Show when={cookieLoginCount() > 0}>
                    <span class={`${styles.pill} ${styles.pillAccent}`}>
                      <Glyph name="check" />
                      {i18n('Tools.YtDlpSiteCookieDetected', [String(cookieLoginCount())])}
                    </span>
                  </Show>
                </div>
                <div class={styles.modalFooterActions}>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.plain}`}
                    disabled={cookieLoginSaving()}
                    onClick={() => setCookieLoginSite(undefined)}
                  >
                    {i18n('Tools.YtDlpCancel')}
                  </button>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.primary}`}
                    disabled={cookieLoginSaving() || !cookieLoginInput().trim()}
                    onClick={() => void handleSubmitSiteCookie()}
                  >
                    <Show when={cookieLoginSaving()} fallback={<Glyph name="check" />}>
                      <span class={styles.spinner} />
                    </Show>
                    <span>{i18n('Tools.YtDlpSiteCookieSave')}</span>
                  </button>
                </div>
              </>
            }
          >
            <div class={styles.cookieModalBody}>
              <div class={styles.siteTop}>
                <SiteAvatar site={site()} />
                <div class={styles.siteMeta}>
                  <span class={styles.siteName}>{getSiteDisplayName(site())}</span>
                  <span class={styles.siteDomain}>{site().domains?.[0] || site().homeUrl}</span>
                </div>
              </div>

              <div class={styles.mutedNote}>{i18n('Tools.YtDlpSiteCookieHint')}</div>

              <Show when={site().authCookies?.length}>
                <div class={styles.cookieKeyRow}>
                  <span class={styles.cookieKeyLabel}>{i18n('Tools.YtDlpSiteCookieKeyHint')}:</span>
                  <For each={site().authCookies}>
                    {(name) => <span class={styles.cookieKeyPill}>{name}</span>}
                  </For>
                </div>
              </Show>

              <div class={styles.cookieToolsRow}>
                <button type="button" class={`${styles.btn} ${styles.small} ${styles.tonal}`} onClick={() => void handlePasteSiteCookie()}>
                  <Glyph name="clipboard" />
                  <span>{i18n('Tools.YtDlpPaste')}</span>
                </button>
                <button type="button" class={`${styles.btn} ${styles.small} ${styles.plain}`} onClick={handleImportSiteCookieFile}>
                  <Glyph name="folder" />
                  <span>{i18n('Tools.YtDlpSiteCookieImportFile')}</span>
                </button>
                <Show when={cookieLoginInput()}>
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.small} ${styles.dangerPlain}`}
                    onClick={() => {
                      setCookieLoginInput('');
                      setCookieLoginError('');
                    }}
                  >
                    {i18n('Tools.YtDlpClearCookies')}
                  </button>
                </Show>
              </div>

              <textarea
                class={`${styles.codeArea} ${styles.cookieModalArea}`}
                value={cookieLoginInput()}
                onInput={(e) => {
                  setCookieLoginInput(e.currentTarget.value);
                  setCookieLoginError('');
                }}
                placeholder={I18n.format('Tools.YtDlpSiteCookiePlaceholder', true)}
                spellcheck={false}
              />

              <Show when={cookieLoginError()}>
                <Banner tone="error">{cookieLoginError()}</Banner>
              </Show>
            </div>
          </AdaptiveDialog>
        )}
      </Show>
    </div>
    </DropdownHostContext.Provider>
  );
}
