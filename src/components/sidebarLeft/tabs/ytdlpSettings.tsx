import {createContext, createEffect, createMemo, createSignal, For, JSX, onCleanup, Show, useContext} from 'solid-js';
import {Portal} from 'solid-js/web';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import {IconTsx} from '@components/iconTsx';
import RippleElement from '@components/rippleElement';
import Row from '@components/rowTsx';
import Section from '@components/section';
import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import type {
  YtDlpAudioFormat,
  YtDlpConfig,
  YtDlpCookieSource,
  YtDlpDestination,
  YtDlpQuality,
  YtDlpSubtitlesMode,
  YtDlpVideoContainer
} from '@lib/tools/ytdlp';
import styles from '@components/sidebarLeft/tabs/ytdlp.module.scss';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface DropdownHostContextValue {
  getHost: () => HTMLElement | undefined;
  registerOpen: (close: () => void) => () => void;
}

export const DropdownHostContext = createContext<DropdownHostContextValue>();

type DropdownLayout = {
  sheet: boolean;
  top?: string;
  bottom?: string;
  left?: string;
  minWidth?: string;
  maxWidth?: string;
  maxHeight?: string;
  placement: 'down' | 'up' | 'sheet';
};

export function WebkSelect<T extends string>(props: {
  variant: 'field' | 'pill' | 'row';
  label?: JSX.Element;
  subtitle?: JSX.Element;
  ariaLabel?: string;
  icon?: JSX.Element;
  rowIcon?: Icon;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  class?: string;
  name?: string;
}) {
  const hostCtx = useContext(DropdownHostContext);
  const [open, setOpen] = createSignal(false);
  const [layout, setLayout] = createSignal<DropdownLayout>({sheet: false, placement: 'down'});
  let rowEl: HTMLElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;
  let menuEl: HTMLDivElement | undefined;

  const selectedOption = createMemo(() =>
    props.options.find((opt) => opt.value === props.value) || props.options[0]
  );
  const selectedLabel = createMemo(() => selectedOption()?.label ?? String(props.value ?? ''));
  const getPortalHost = () =>
    hostCtx?.getHost() ||
    (triggerEl?.closest(`.${styles.root}`) as HTMLElement | null) ||
    triggerEl?.ownerDocument?.body ||
    document.body;

  const close = (restoreFocus = false) => {
    if(!open()) return;
    setOpen(false);
    if(restoreFocus) triggerEl?.focus({preventScroll: true});
  };

  const updateLayout = (): boolean => {
    const trigger = triggerEl;
    if(!trigger || !trigger.isConnected) return false;
    const host = getPortalHost();
    const hostRect = host.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const hostW = hostRect.width;
    const hostH = hostRect.height;

    if(hostW > 0 && hostH > 0) {
      if(triggerRect.bottom < hostRect.top || triggerRect.top > hostRect.bottom) {
        return false;
      }
    }

    if(hostW > 0 && hostW <= 600) {
      setLayout({sheet: true, placement: 'sheet'});
      return true;
    }

    const edge = 8;
    const gap = 6;
    const relLeft = triggerRect.left - hostRect.left;
    const relRight = triggerRect.right - hostRect.left;
    const relTop = triggerRect.top - hostRect.top;
    const relBottom = triggerRect.bottom - hostRect.top;
    const maxW = hostW > 0 ? Math.max(168, Math.min(440, Math.floor(hostW - edge * 2))) : 360;
    const baseMinW = Math.max(triggerRect.width, props.variant === 'pill' ? 168 : 196);
    const minW = Math.min(maxW, Math.ceil(baseMinW));
    const estH = Math.min(300, Math.max(48, props.options.length * 38 + 14));
    const spaceBelow = hostH > 0 ? hostH - relBottom - gap - edge : 300;
    const spaceAbove = hostH > 0 ? relTop - gap - edge : 0;
    const flipUp = hostH > 0 && spaceBelow < Math.min(estH, 180) && spaceAbove > spaceBelow;
    const availH = hostH > 0 ? (flipUp ? spaceAbove : spaceBelow) : 300;
    const maxH = Math.max(112, Math.min(320, Math.floor(availH)));
    const measuredW = menuEl?.offsetWidth || minW;
    const desiredLeft = props.variant === 'row' ? Math.round(relRight - measuredW) : Math.round(relLeft);
    const clampedLeft = hostW > 0 ?
      Math.max(edge, Math.min(desiredLeft, Math.round(hostW - measuredW - edge))) :
      Math.max(0, desiredLeft);

    setLayout({
      sheet: false,
      placement: flipUp ? 'up' : 'down',
      top: flipUp ? undefined : `${Math.max(edge, Math.round(relBottom + gap))}px`,
      bottom: flipUp ? `${Math.max(edge, Math.round(hostH - relTop + gap))}px` : undefined,
      left: `${clampedLeft}px`,
      minWidth: `${minW}px`,
      maxWidth: `${maxW}px`,
      maxHeight: `${maxH}px`
    });
    return true;
  };

  const toggleOpen = () => {
    if(props.disabled || !props.options.length) return;
    if(open()) {
      setOpen(false);
    } else {
      updateLayout();
      setOpen(true);
    }
  };

  const selectValue = (value: T) => {
    setOpen(false);
    if(value !== props.value) props.onChange(value);
    triggerEl?.focus({preventScroll: true});
  };

  const focusOptionByOffset = (delta: number | 'first' | 'last') => {
    const items = Array.from(menuEl?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') || []);
    if(!items.length) return;
    const doc = triggerEl?.ownerDocument || document;
    const currentIdx = items.indexOf(doc.activeElement as HTMLButtonElement);
    let nextIdx: number;
    if(delta === 'first') nextIdx = 0;
    else if(delta === 'last') nextIdx = items.length - 1;
    else if(currentIdx < 0) {
      const selectedIdx = items.findIndex((el) => el.getAttribute('aria-selected') === 'true');
      nextIdx = selectedIdx >= 0 ? (selectedIdx + delta + items.length) % items.length : (delta > 0 ? 0 : items.length - 1);
    } else {
      nextIdx = (currentIdx + delta + items.length) % items.length;
    }
    items[nextIdx]?.focus({preventScroll: true});
    items[nextIdx]?.scrollIntoView?.({block: 'nearest'});
  };

  createEffect(() => {
    if(!open()) return;
    const unregister = hostCtx?.registerOpen(() => setOpen(false));
    const doc = triggerEl?.ownerDocument || document;
    const win = doc.defaultView || window;

    const rafId = win.requestAnimationFrame(() => {
      if(!open()) return;
      if(!updateLayout()) {
        setOpen(false);
        return;
      }
      const selectedEl = menuEl?.querySelector<HTMLElement>('[aria-selected="true"]');
      selectedEl?.scrollIntoView?.({block: 'nearest'});
    });

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if(!target) return;
      if(triggerEl?.contains(target) || rowEl?.contains(target) || menuEl?.contains(target)) return;
      setOpen(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if(event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if(event.key === 'ArrowDown') {
        event.preventDefault();
        focusOptionByOffset(1);
      } else if(event.key === 'ArrowUp') {
        event.preventDefault();
        focusOptionByOffset(-1);
      } else if(event.key === 'Home') {
        event.preventDefault();
        focusOptionByOffset('first');
      } else if(event.key === 'End') {
        event.preventDefault();
        focusOptionByOffset('last');
      } else if(event.key === 'Tab') {
        setOpen(false);
      }
    };

    const onResize = () => {
      if(!updateLayout()) setOpen(false);
    };

    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if(target && menuEl?.contains(target)) return;
      if(!layout().sheet && !updateLayout()) setOpen(false);
    };

    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('scroll', onScroll, true);
    win.addEventListener('resize', onResize);

    onCleanup(() => {
      win.cancelAnimationFrame(rafId);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('scroll', onScroll, true);
      win.removeEventListener('resize', onResize);
      unregister?.();
    });
  });

  const handleTriggerKeyDown = (event: KeyboardEvent) => {
    if(open()) return;
    if(event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if(!props.disabled && props.options.length) {
        updateLayout();
        setOpen(true);
      }
    }
  };

  const renderOptions = () => (
    <For each={props.options}>
      {(opt) => {
        const active = () => opt.value === props.value;
        return (
          <RippleElement
            component="button"
            type="button"
            role="option"
            disabled={opt.disabled}
            aria-selected={active()}
            data-option-value={opt.value}
            class={styles.dropdownOption}
            classList={{[styles.dropdownOptionActive]: active()}}
            title={opt.label}
            on:click={() => selectValue(opt.value)}
          >
            <span class={styles.dropdownOptionLabel}>{opt.label}</span>
            <Show when={active()}>
              <IconTsx icon="check" class={styles.dropdownOptionCheck} />
            </Show>
          </RippleElement>
        );
      }}
    </For>
  );

  const renderMenuPortal = () => (
    <Show when={open()}>
      <Portal mount={getPortalHost()}>
        <Show
          when={layout().sheet}
          fallback={
            <div
              ref={menuEl}
              class={styles.dropdownMenu}
              classList={{
                [styles.dropdownMenuUp]: layout().placement === 'up',
                [styles.dropdownMenuRight]: props.variant === 'row'
              }}
              role="listbox"
              aria-label={props.ariaLabel}
              data-select-menu={props.name}
              style={{
                top: layout().top,
                bottom: layout().bottom,
                left: layout().left,
                'min-width': layout().minWidth,
                'max-width': layout().maxWidth,
                'max-height': layout().maxHeight
              }}
            >
              {renderOptions()}
            </div>
          }
        >
          <div
            class={styles.dropdownBackdrop}
            on:click={(e) => {
              if(e.target === e.currentTarget) close(true);
            }}
          >
            <div ref={menuEl} class={styles.dropdownSheet} data-select-menu={props.name}>
              <div class={styles.sheetHandle} aria-hidden="true"><span /></div>
              <Show when={props.ariaLabel || props.label}>
                <div class={styles.dropdownSheetHeader}>
                  <span class={styles.dropdownSheetTitle}>{props.ariaLabel || props.label}</span>
                  <button
                    type="button"
                    class={styles.iconBtn}
                    aria-label="Close"
                    on:click={() => close(true)}
                  >
                    <IconTsx icon="close" />
                  </button>
                </div>
              </Show>
              <div class={styles.dropdownSheetList} role="listbox" aria-label={props.ariaLabel}>
                {renderOptions()}
              </div>
            </div>
          </div>
        </Show>
      </Portal>
    </Show>
  );

  if(props.variant === 'row') {
    return (
      <>
        <Row
          ref={(el) => { rowEl = el; }}
          class={props.class ? `${styles.settingsSelectRow} ${props.class}` : styles.settingsSelectRow}
          classList={{[styles.settingsSelectRowOpen]: open()}}
          disabled={props.disabled || !props.options.length}
          clickable={(e) => {
            if(triggerEl?.contains(e.target as Node)) return;
            toggleOpen();
          }}
        >
          <Show when={props.rowIcon}>
            <Row.Icon icon={props.rowIcon} />
          </Show>
          <Row.Title>{props.label}</Row.Title>
          <Show when={props.subtitle}>
            <Row.Subtitle>{props.subtitle}</Row.Subtitle>
          </Show>
          <Row.RightContent>
            <button
              type="button"
              ref={triggerEl}
              class={styles.settingsSelectTrigger}
              classList={{[styles.settingsSelectTriggerOpen]: open()}}
              disabled={props.disabled || !props.options.length}
              title={selectedLabel()}
              aria-label={props.ariaLabel}
              aria-haspopup="listbox"
              aria-expanded={open()}
              data-select-name={props.name}
              on:click={(e) => {
                e.stopPropagation();
                toggleOpen();
              }}
              on:keydown={handleTriggerKeyDown}
            >
              <span class={styles.settingsSelectValue}>{selectedLabel()}</span>
              <IconTsx icon="down" class={styles.settingsSelectChevron} />
            </button>
          </Row.RightContent>
        </Row>
        {renderMenuPortal()}
      </>
    );
  }

  if(props.variant === 'pill') {
    return (
      <>
        <RippleElement
          component="button"
          type="button"
          ref={triggerEl}
          class={props.class ? `${styles.quickPill} ${props.class}` : styles.quickPill}
          classList={{[styles.quickPillOpen]: open()}}
          disabled={props.disabled || !props.options.length}
          title={props.ariaLabel ? `${props.ariaLabel}: ${selectedLabel()}` : selectedLabel()}
          aria-label={props.ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open()}
          data-select-name={props.name}
          on:click={toggleOpen}
          on:keydown={handleTriggerKeyDown}
        >
          {props.icon}
          <span class={styles.quickPillValue}>{selectedLabel()}</span>
          <IconTsx icon="down" class={styles.quickPillChevron} />
        </RippleElement>
        {renderMenuPortal()}
      </>
    );
  }

  return (
    <div
      class={props.class ? `${styles.field} ${props.class}` : styles.field}
      classList={{[styles.fieldOpen]: open()}}
    >
      <Show when={props.label}>
        <span class={styles.fieldLabel}>{props.label}</span>
      </Show>
      <RippleElement
        component="button"
        type="button"
        ref={triggerEl}
        class={styles.selectTrigger}
        classList={{[styles.selectTriggerOpen]: open()}}
        disabled={props.disabled || !props.options.length}
        title={selectedLabel()}
        aria-label={props.ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open()}
        data-select-name={props.name}
        on:click={toggleOpen}
        on:keydown={handleTriggerKeyDown}
      >
        <span class={styles.selectValue}>{selectedLabel()}</span>
        <IconTsx icon="down" class={styles.selectChevron} />
      </RippleElement>
      {renderMenuPortal()}
    </div>
  );
}

export const qualityOptions = (): SelectOption<YtDlpQuality>[] => [
  {value: 'best', label: I18n.formatReactive('Tools.YtDlpQualityBest')},
  {value: '2160', label: '4K (2160p)'},
  {value: '1440', label: '2K (1440p)'},
  {value: '1080', label: '1080p'},
  {value: '720', label: '720p'},
  {value: '480', label: '480p'},
  {value: '360', label: '360p'}
];

export const containerOptions = (): SelectOption<YtDlpVideoContainer>[] => [
  {value: 'mp4', label: 'MP4'},
  {value: 'mkv', label: 'MKV'},
  {value: 'webm', label: 'WebM'},
  {value: 'auto', label: I18n.formatReactive('Tools.YtDlpContainerAuto')}
];

export const audioOptions = (): SelectOption<YtDlpAudioFormat>[] => [
  {value: 'mp3', label: 'MP3'},
  {value: 'm4a', label: 'M4A'},
  {value: 'opus', label: 'Opus'},
  {value: 'flac', label: 'FLAC'},
  {value: 'wav', label: 'WAV'},
  {value: 'best', label: I18n.formatReactive('Tools.YtDlpAudioOriginal')}
];

export const modeQuickOptions = (): SelectOption<'video' | 'audio'>[] => [
  {value: 'video', label: I18n.formatReactive('Tools.YtDlpModeVideo')},
  {value: 'audio', label: I18n.formatReactive('Tools.YtDlpModeAudio')}
];

export const subtitleOptions = (): SelectOption<YtDlpSubtitlesMode>[] => [
  {value: 'none', label: I18n.formatReactive('Tools.YtDlpSubtitlesNone')},
  {value: 'zh-en', label: I18n.formatReactive('Tools.YtDlpSubtitlesZhEn')},
  {value: 'all', label: I18n.formatReactive('Tools.YtDlpSubtitlesAll')}
];

export const destinationOptions = (): SelectOption<'local' | YtDlpDestination['kind']>[] => [
  {value: 'local', label: I18n.formatReactive('Tools.YtDlpLocal')},
  {value: 'telegram', label: 'Telegram'},
  {value: 'drive', label: I18n.formatReactive('Drive.Guangya')}
];

export const transferModeOptions = (): SelectOption<'after' | 'stream'>[] => [
  {value: 'after', label: I18n.formatReactive('Drive.TelegramNormal')},
  {value: 'stream', label: I18n.formatReactive('Drive.TelegramStream')}
];

export const cookieSourceOptions = (): SelectOption<YtDlpCookieSource>[] => [
  {value: 'auto', label: I18n.formatReactive('Tools.YtDlpCookieSourceAuto')},
  {value: 'sites', label: I18n.formatReactive('Tools.YtDlpCookieSourceSites')},
  {value: 'manual', label: I18n.formatReactive('Tools.YtDlpCookieSourceManual')},
  {value: 'none', label: I18n.formatReactive('Tools.YtDlpCookieSourceNone')}
];

export const proxyModeOptions = (): SelectOption<'none' | 'custom'>[] => [
  {value: 'none', label: I18n.formatReactive('Tools.YtDlpProxyNone')},
  {value: 'custom', label: I18n.formatReactive('Tools.YtDlpProxyCustom')}
];

export const MAX_CONCURRENT_OPTIONS: readonly SelectOption<string>[] = ['1', '2', '3', '4', '5'].map((v) => ({value: v, label: v}));

function SettingsToggleRow(props: {
  title: LangPackKey;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Row disabled={props.disabled}>
      <Row.CheckboxFieldToggle>
        <CheckboxFieldTsx toggle checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
      </Row.CheckboxFieldToggle>
      <Row.Title>{i18n(props.title)}</Row.Title>
    </Row>
  );
}

function SettingsInputRow(props: {
  label: LangPackKey;
  value: string;
  placeholder: string;
  name: string;
  resetToken: number;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = createSignal(props.value);
  let debounceTimer: number | undefined;
  let lastCommitted = props.value;
  let seenReset = props.resetToken;

  const cancelTimer = () => {
    if(debounceTimer !== undefined) {
      window.clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  };

  const commit = (nextValue: string) => {
    cancelTimer();
    const trimmed = nextValue.trim();
    if(trimmed === lastCommitted) return;
    lastCommitted = trimmed;
    props.onCommit(trimmed);
  };

  createEffect(() => {
    const token = props.resetToken;
    const external = props.value;
    if(token !== seenReset) {
      seenReset = token;
      cancelTimer();
      lastCommitted = external;
      setDraft(external);
      return;
    }
    if(external !== lastCommitted) {
      cancelTimer();
      lastCommitted = external;
      setDraft(external);
    }
  });

  onCleanup(() => {
    if(debounceTimer !== undefined && props.resetToken === seenReset) {
      commit(draft());
    }
    cancelTimer();
  });

  return (
    <div class={styles.settingsInputRow}>
      <label class={styles.settingsInputLabel} for={props.name}>{i18n(props.label)}</label>
      <div class={styles.settingsInputWrap}>
        <input
          id={props.name}
          name={props.name}
          type="text"
          class={styles.settingsInput}
          value={draft()}
          placeholder={props.placeholder}
          spellcheck={false}
          onInput={(e) => {
            const val = e.currentTarget.value;
            setDraft(val);
            cancelTimer();
            debounceTimer = window.setTimeout(() => commit(val), 450);
          }}
          onBlur={() => {
            const trimmed = draft().trim();
            if(trimmed !== draft()) setDraft(trimmed);
            commit(trimmed);
          }}
          onKeyDown={(e) => {
            if(e.key === 'Enter') {
              e.preventDefault();
              commit(draft());
              e.currentTarget.blur();
            }
          }}
        />
        <Show when={draft()}>
          <button
            type="button"
            class={styles.settingsInputClear}
            aria-label="Clear"
            on:click={() => {
              setDraft('');
              commit('');
            }}
          >
            <IconTsx icon="close" />
          </button>
        </Show>
      </div>
    </div>
  );
}

export interface YtDlpTransferMethods {
  telegram: boolean;
  drive: boolean;
}

export default function YtDlpSettingsView(props: {
  config: YtDlpConfig;
  defaultDownloadDir?: string;
  loggedInSitesCount: number;
  supportsTransfer: boolean;
  transferMethods: YtDlpTransferMethods;
  resetToken: number;
  onUpdateConfig: (patch: Partial<YtDlpConfig>) => void;
  onPickDir: () => void;
  onUpdateTransfer: (patch: Partial<YtDlpTransferMethods>) => void;
  onOpenAccounts: () => void;
  onReset: () => void;
}) {
  const displayDownloadDir = () => props.config.downloadDir || props.defaultDownloadDir || 'Downloads';

  return (
    <div class={styles.settingsPage}>
      <Section
        name="Tools.YtDlpDefaultsTitle"
        caption="Tools.YtDlpDefaultsCaption"
        class={styles.settingsSection}
      >
        <WebkSelect
          variant="row"
          name="settingsMode"
          label={i18n('Tools.YtDlpDefaultMode')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpDefaultMode')}
          value={props.config.mode}
          options={modeQuickOptions()}
          onChange={(mode) => props.onUpdateConfig({mode})}
        />
        <WebkSelect
          variant="row"
          name="settingsQuality"
          label={i18n('Tools.YtDlpQuality')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpQuality')}
          value={props.config.quality}
          options={qualityOptions()}
          onChange={(quality) => props.onUpdateConfig({quality})}
        />
        <WebkSelect
          variant="row"
          name="settingsContainer"
          label={i18n('Tools.YtDlpContainer')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpContainer')}
          value={props.config.videoContainer}
          options={containerOptions()}
          onChange={(videoContainer) => props.onUpdateConfig({videoContainer})}
        />
        <WebkSelect
          variant="row"
          name="settingsAudioFormat"
          label={i18n('Tools.YtDlpAudioFormat')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpAudioFormat')}
          value={props.config.audioFormat}
          options={audioOptions()}
          onChange={(audioFormat) => props.onUpdateConfig({audioFormat})}
        />
        <WebkSelect
          variant="row"
          name="settingsMaxConcurrent"
          label={i18n('Tools.YtDlpMaxConcurrent')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpMaxConcurrent')}
          value={String(props.config.maxConcurrent)}
          options={MAX_CONCURRENT_OPTIONS}
          onChange={(v) => props.onUpdateConfig({maxConcurrent: Number(v) || 2})}
        />
      </Section>

      <Section
        name="Tools.YtDlpMediaSection"
        caption="Tools.YtDlpMediaCaption"
        class={styles.settingsSection}
      >
        <WebkSelect
          variant="row"
          name="settingsSubtitles"
          label={i18n('Tools.YtDlpSubtitles')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpSubtitles')}
          value={props.config.subtitles}
          options={subtitleOptions()}
          onChange={(subtitles) => props.onUpdateConfig({subtitles})}
        />
        <Show when={props.config.subtitles !== 'none'}>
          <SettingsToggleRow
            title="Tools.YtDlpEmbedSubtitles"
            checked={props.config.embedSubtitles}
            onChange={(embedSubtitles) => props.onUpdateConfig({embedSubtitles})}
          />
        </Show>
        <SettingsToggleRow
          title="Tools.YtDlpEmbedMetadata"
          checked={props.config.embedMetadata}
          onChange={(embedMetadata) => props.onUpdateConfig({embedMetadata})}
        />
        <SettingsToggleRow
          title="Tools.YtDlpEmbedThumbnail"
          checked={props.config.embedThumbnail}
          onChange={(embedThumbnail) => props.onUpdateConfig({embedThumbnail})}
        />
      </Section>

      <Section
        name="Tools.YtDlpOutputSection"
        caption="Tools.YtDlpFilenameTemplateHint"
        class={styles.settingsSection}
      >
        <Row clickable={props.onPickDir} class={styles.settingsDirRow}>
          <Row.Title>{i18n('Tools.YtDlpSaveTo')}</Row.Title>
          <Row.Subtitle>
            <bdi dir="auto" class={styles.settingsPathValue} title={displayDownloadDir()}>
              {displayDownloadDir()}
            </bdi>
          </Row.Subtitle>
          <Row.RightContent>
            <span class={styles.settingsActionText}>{i18n('Tools.YtDlpChangeDir')}</span>
          </Row.RightContent>
        </Row>
        <Show when={props.config.downloadDir}>
          <Row clickable={() => props.onUpdateConfig({downloadDir: ''})} color="primary">
            <Row.Title>{i18n('Tools.YtDlpResetDir')}</Row.Title>
          </Row>
        </Show>
        <SettingsInputRow
          name="settingsFilenameTemplate"
          label="Tools.YtDlpFilenameTemplate"
          value={props.config.filenameTemplate}
          placeholder="%(title)s [%(id)s].%(ext)s"
          resetToken={props.resetToken}
          onCommit={(filenameTemplate) => props.onUpdateConfig({filenameTemplate})}
        />
      </Section>

      <Show when={props.supportsTransfer}>
        <Section
          name="Tools.YtDlpTransferSection"
          caption="Tools.YtDlpTransferHint"
          class={styles.settingsSection}
        >
          <WebkSelect
            variant="row"
            name="settingsTransferTelegram"
            label={i18n('Tools.YtDlpToTelegram')}
            ariaLabel={I18n.formatReactive('Tools.YtDlpToTelegram')}
            value={props.transferMethods.telegram ? 'stream' : 'after'}
            options={transferModeOptions()}
            onChange={(v) => props.onUpdateTransfer({telegram: v === 'stream'})}
          />
          <WebkSelect
            variant="row"
            name="settingsTransferDrive"
            label={i18n('Tools.YtDlpToDrive')}
            ariaLabel={I18n.formatReactive('Tools.YtDlpToDrive')}
            value={props.transferMethods.drive ? 'stream' : 'after'}
            options={transferModeOptions()}
            onChange={(v) => props.onUpdateTransfer({drive: v === 'stream'})}
          />
        </Section>
      </Show>

      <Section
        name="Tools.YtDlpNetworkSection"
        caption="Tools.YtDlpNetworkCaption"
        class={styles.settingsSection}
      >
        <WebkSelect
          variant="row"
          name="settingsProxyMode"
          label={i18n('Tools.YtDlpProxyMode')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpProxyMode')}
          value={props.config.proxyMode}
          options={proxyModeOptions()}
          onChange={(proxyMode) => props.onUpdateConfig({proxyMode})}
        />
        <Show when={props.config.proxyMode === 'custom'}>
          <SettingsInputRow
            name="settingsProxyUrl"
            label="Tools.YtDlpProxyUrl"
            value={props.config.proxyUrl}
            placeholder={I18n.format('Tools.YtDlpProxyUrlPlaceholder', true)}
            resetToken={props.resetToken}
            onCommit={(proxyUrl) => props.onUpdateConfig({proxyUrl})}
          />
        </Show>
        <WebkSelect
          variant="row"
          name="settingsCookieSource"
          label={i18n('Tools.YtDlpCookieSource')}
          ariaLabel={I18n.formatReactive('Tools.YtDlpCookieSource')}
          value={props.config.cookieSource}
          options={cookieSourceOptions()}
          onChange={(cookieSource) => props.onUpdateConfig({cookieSource})}
        />
        <Row clickable={props.onOpenAccounts}>
          <Row.Title>{i18n('Tools.YtDlpManageCookies')}</Row.Title>
          <Row.Subtitle>
            {props.loggedInSitesCount > 0 ?
              i18n('Tools.YtDlpManageCookiesSubtitle', [String(props.loggedInSitesCount)]) :
              i18n('Tools.YtDlpManageCookiesEmpty')}
          </Row.Subtitle>
          <Row.RightContent>
            <IconTsx icon="next" class={styles.settingsNavChevron} />
          </Row.RightContent>
        </Row>
      </Section>

      <Section
        caption="Tools.YtDlpResetSettingsCaption"
        class={styles.settingsSection}
      >
        <Row clickable={props.onReset} color="danger">
          <Row.Icon icon="delete" />
          <Row.Title>{i18n('Tools.YtDlpResetSettings')}</Row.Title>
        </Row>
      </Section>
    </div>
  );
}
