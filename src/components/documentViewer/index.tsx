/*
 * https://github.com/morethanwords/tweb
 * Copyright (C) 2019-2021 Eduard Kuzmenko
 * https://github.com/morethanwords/tweb/blob/master/LICENSE
 */

// * a reader for viewable documents (PDFs, .txt, .log, .json, source code…):
// * the layout is a cloud drive's document viewer - the file's name and its actions above, the pages and the
// * zoom below them, the pages rendered as sheets of paper - drawn with the app's own colours, icons and buttons.
// * The same viewer opens a chat's document and a file of the Guangya drive; what it can do with the file
// * (forward/share, delete…) is whatever its opener hands it

import {createEffect, createSignal, For, JSX, on, onCleanup, onMount, Show} from 'solid-js';
import {render} from 'solid-js/web';
import classNames from '@helpers/string/classNames';
import formatBytes from '@helpers/formatBytes';
import overlayCounter from '@helpers/overlayCounter';
import clamp from '@helpers/number/clamp';
import I18n, {i18n, LangPackKey} from '@lib/langPack';
import appNavigationController, {NavigationItem} from '@components/appNavigationController';
import {ButtonIconTsx} from '@components/buttonIconTsx';
import Icon from '@components/icon';
import ripple from '@components/ripple';
import decodeText from '@components/documentViewer/decodeText';
import {isPdfBytes, LoadedPdfDocument, loadPdfDocument, PdfPageHandle} from '@components/documentViewer/pdf';
import {
  DOCUMENT_VIEWER_PDF_LIMIT,
  DOCUMENT_VIEWER_TEXT_LIMIT,
  isPdfDocumentName,
  isTextDocumentName,
  isViewableDocumentName,
  TEXT_DOCUMENT_EXTENSIONS
} from '@components/documentViewer/types';
import styles from '@components/documentViewer/documentViewer.module.scss';

export {
  DOCUMENT_VIEWER_PDF_LIMIT,
  DOCUMENT_VIEWER_TEXT_LIMIT,
  isPdfDocumentName,
  isTextDocumentName,
  isViewableDocumentName,
  TEXT_DOCUMENT_EXTENSIONS
};

export type DocumentViewerContent = {
  bytes?: Uint8Array,
  url?: string,
  kind?: 'text' | 'pdf',
  // * only the beginning of the file was read
  truncated?: boolean
};

export type DocumentViewerOptions = {
  name: string,
  kind?: 'text' | 'pdf',
  size?: number,
  // * seconds
  date?: number,
  dateLabel?: LangPackKey,
  location?: JSX.Element,
  noCopy?: boolean,
  forwardTitle?: LangPackKey,
  load: (signal: AbortSignal) => Promise<DocumentViewerContent>,
  onDownload?: () => void,
  // * each is handed the viewer's close; one leaves the viewer open until the action is done
  onForward?: (close: () => void) => void,
  onDelete?: (close: () => void) => void,
  targetDocument?: Document
};

// * the sheet at 100 %: about an A4 page at 96 dpi, with as many lines as fit on one
const PAGE_WIDTH = 800;
const PAGE_LINES = 50;
const MIN_SCALE = .25;
const MAX_SCALE = 4;
const SCALE_STEP = 1.2;
// * the room kept on either side of a sheet that fits the width
const SIDE_GAP = 24;

function splitPages(text: string) {
  const lines = text.split(/\r\n|\r|\n/);
  const pages: string[] = [];
  for(let i = 0; i < lines.length; i += PAGE_LINES) {
    pages.push(lines.slice(i, i + PAGE_LINES).join('\n'));
  }

  return pages.length ? pages : [''];
}

function SpinnerRing() {
  return (
    <svg class={styles.loaderRing} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="18" cy="18" r="14" stroke="currentColor" stroke-opacity="0.18" stroke-width="3" />
      <path d="M32 18a14 14 0 0 0-14-14" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    </svg>
  );
}

function PdfSheet(props: {
  page: PdfPageHandle,
  scale: number,
  root: () => HTMLDivElement,
  onRef: (el: HTMLElement) => void
}) {
  const [size, setSize] = createSignal({width: props.page.width, height: props.page.height});
  const [visible, setVisible] = createSignal(false);
  const [drawn, setDrawn] = createSignal(false);
  let container: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let renderAbort: AbortController;
  let debounceTimer: number;

  const cancelRender = () => {
    window.clearTimeout(debounceTimer);
    renderAbort?.abort();
    renderAbort = undefined;
  };

  onMount(() => {
    props.onRef(container);
    if(typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      for(const entry of entries) {
        if(entry.target === container) {
          setVisible(entry.isIntersecting);
        }
      }
    }, {
      root: props.root() || null,
      rootMargin: '800px 0px'
    });
    observer.observe(container);
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    const active = visible();
    const currentScale = props.scale;
    cancelRender();
    if(!active) return;

    const runRender = () => {
      const controller = new AbortController();
      renderAbort = controller;
      props.page.render(canvas, currentScale, controller.signal, (width, height) => {
        setSize({width, height});
      }).then((ok) => {
        if(ok && !controller.signal.aborted) {
          setDrawn(true);
        }
      }).catch(() => {});
    };

    if(!drawn()) {
      runRender();
    } else {
      debounceTimer = window.setTimeout(runRender, 90);
    }
  });

  onCleanup(cancelRender);

  return (
    <div
      ref={container}
      class={styles.pdfSheet}
      style={{
        width: `${Math.max(1, Math.round(size().width * props.scale))}px`,
        height: `${Math.max(1, Math.round(size().height * props.scale))}px`
      }}
    >
      <canvas ref={canvas} class={styles.pdfCanvas} />
      <Show when={!drawn()}>
        <div class={styles.pdfPlaceholder}>
          <SpinnerRing />
        </div>
      </Show>
    </div>
  );
}

function ToolbarButton(props: {
  icon: Icon,
  label: LangPackKey,
  active?: boolean,
  disabled?: boolean,
  onClick: () => void
}) {
  const button = (
    <button
      type="button"
      class={classNames(styles.toolButton, 'rp', props.active && styles.active)}
      title={I18n.formatReactive(props.label)}
      aria-pressed={props.active !== undefined ? props.active : undefined}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      {Icon(props.icon, styles.toolIcon)}
      <span class={styles.toolLabel}>{i18n(props.label)}</span>
    </button>
  ) as HTMLElement;
  ripple(button);
  return button;
}

function DocumentViewer(props: DocumentViewerOptions & {close: () => void, setInfoHandler: (handler: () => boolean) => void}) {
  const [pages, setPages] = createSignal<string[]>();
  const [pdfPages, setPdfPages] = createSignal<PdfPageHandle[]>();
  const [truncated, setTruncated] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [page, setPage] = createSignal(0);
  const [pageDraft, setPageDraft] = createSignal<string>();
  const [scale, setScale] = createSignal(1);
  // * 'auto' fits the width without growing past 100 %, 'fit' fills the width, 'manual' is what was chosen
  const [mode, setMode] = createSignal<'auto' | 'fit' | 'manual'>('auto');
  const [info, setInfo] = createSignal(false);
  const [width, setWidth] = createSignal(0);
  const controller = new AbortController();
  let pdfDoc: LoadedPdfDocument;
  let scroller: HTMLDivElement;
  const sheets: HTMLElement[] = [];

  props.setInfoHandler(() => {
    if(!info()) return false;
    setInfo(false);
    return true;
  });

  const ext = (props.name.includes('.') ? props.name.split('.').pop() : '').toLowerCase();
  const isPdf = () => !!pdfPages() || props.kind === 'pdf' || isPdfDocumentName(props.name);
  const loaded = () => !!(pages() || pdfPages());
  const count = () => pdfPages()?.length || pages()?.length || 1;
  const basePageWidth = () => pdfPages()?.[0]?.width || PAGE_WIDTH;
  const fitScale = () => width() ? Math.max(MIN_SCALE, (width() - SIDE_GAP * 2) / basePageWidth()) : 1;

  createEffect(() => {
    const current = mode();
    if(current === 'manual') return;
    const fit = fitScale();
    setScale(current === 'fit' ? clamp(fit, MIN_SCALE, MAX_SCALE) : Math.min(1, fit));
  });

  // * a new zoom keeps the sheet that was on screen there
  let anchor: number;
  createEffect(on(scale, () => {
    if(anchor === undefined) return;
    const ratio = anchor;
    anchor = undefined;
    requestAnimationFrame(() => {
      if(scroller) scroller.scrollTop = ratio * scroller.scrollHeight;
    });
  }, {defer: true}));

  const zoom = (next: number, nextMode: ReturnType<typeof mode> = 'manual') => {
    anchor = scroller?.scrollHeight ? scroller.scrollTop / scroller.scrollHeight : 0;
    setMode(nextMode);
    if(nextMode === 'manual') setScale(clamp(next, MIN_SCALE, MAX_SCALE));
  };

  const goTo = (index: number) => {
    index = clamp(index, 0, count() - 1);
    const sheet = sheets[index];
    if(!sheet || !scroller) return;
    scroller.scrollTo({top: Math.max(0, sheet.offsetTop - SIDE_GAP)});
    setPage(index);
  };

  const onScroll = () => {
    if(!sheets.length || !scroller) return;
    // * the page whose sheet holds the line a third of the way down
    const line = scroller.scrollTop + scroller.clientHeight / 3;
    let low = 0, high = sheets.length - 1;
    while(low < high) {
      const middle = (low + high + 1) >> 1;
      if(sheets[middle] && sheets[middle].offsetTop <= line) low = middle;
      else high = middle - 1;
    }

    setPage(low);
  };

  const onWheel = (event: WheelEvent) => {
    if(!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoom(scale() * (event.deltaY < 0 ? SCALE_STEP : 1 / SCALE_STEP));
  };

  const commitDraft = () => {
    const value = pageDraft();
    setPageDraft(undefined);
    const number = parseInt(value);
    if(Number.isFinite(number)) goTo(number - 1);
  };

  onMount(() => {
    if(typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => setWidth(scroller.clientWidth));
      observer.observe(scroller);
      onCleanup(() => observer.disconnect());
    }

    props.load(controller.signal).then(async(content) => {
      if(controller.signal.aborted) return;
      const openAsPdf = content.kind === 'pdf' ||
        props.kind === 'pdf' ||
        (content.url && !content.bytes && isPdfDocumentName(props.name)) ||
        isPdfBytes(content.bytes);

      if(openAsPdf) {
        const doc = await loadPdfDocument({bytes: content.bytes, url: content.url}, controller.signal);
        if(controller.signal.aborted) {
          await doc.destroy();
          return;
        }
        pdfDoc = doc;
        sheets.length = 0;
        setPdfPages(doc.pages);
        return;
      }

      if(!content.bytes) {
        throw new Error('Empty document');
      }
      setTruncated(!!content.truncated);
      sheets.length = 0;
      setPages(splitPages(decodeText(content.bytes, content.truncated)));
    }).catch(() => {
      if(!controller.signal.aborted) setFailed(true);
    });
  });

  onCleanup(() => {
    controller.abort();
    void pdfDoc?.destroy();
  });

  const targetDoc = props.targetDocument || document;
  const targetWin = targetDoc.defaultView || window;
  const detached = targetDoc !== document;

  const onKeyDown = (event: KeyboardEvent) => {
    if(detached && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if(info()) setInfo(false);
      else props.close();
      return;
    }
    if((!detached && overlayCounter.overlaysActive > depth) || info()) return;
    const target = event.target as HTMLElement;
    if(target?.tagName === 'INPUT') return;
    const ctrl = event.ctrlKey || event.metaKey;
    if(ctrl && (event.key === '=' || event.key === '+')) zoom(scale() * SCALE_STEP);
    else if(ctrl && event.key === '-') zoom(scale() / SCALE_STEP);
    else if(ctrl && event.key === '0') zoom(1);
    else if(event.key === 'PageDown' || (event.key === 'ArrowRight' && !ctrl)) goTo(page() + 1);
    else if(event.key === 'PageUp' || (event.key === 'ArrowLeft' && !ctrl)) goTo(page() - 1);
    else if(event.key === 'Home' && ctrl) goTo(0);
    else if(event.key === 'End' && ctrl) goTo(count() - 1);
    else return;
    event.preventDefault();
  };

  const depth = overlayCounter.overlaysActive;
  targetWin.addEventListener('keydown', onKeyDown, detached);
  onCleanup(() => targetWin.removeEventListener('keydown', onKeyDown, detached));

  const date = () => props.date ? I18n.formatDateTime(props.date * 1000, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }) : undefined;

  const InfoLine = (lineProps: {label: LangPackKey, children: JSX.Element}) => (
    <div class={styles.infoLine}>
      <span class={styles.infoKey}>{i18n(lineProps.label)}</span>
      <span class={styles.infoValue}>{lineProps.children}</span>
    </div>
  );

  const isActualSize = () => mode() === 'manual' && Math.abs(scale() - 1) < 0.005;

  return (
    <div class={styles.viewer} role="dialog" aria-modal="true" aria-label={props.name}>
      <div class={styles.topbar}>
        {Icon('document', styles.fileIcon)}
        <div class={styles.title} dir="auto" title={props.name}>{props.name}</div>
        <div class={styles.actions}>
          <Show when={props.onDownload}>
            <ButtonIconTsx icon="download" title={I18n.formatReactive('MediaViewer.Context.Download')} onClick={() => props.onDownload()} />
          </Show>
          <Show when={props.onForward}>
            <ButtonIconTsx icon="forward" title={I18n.formatReactive(props.forwardTitle || 'Forward')} onClick={() => props.onForward(props.close)} />
          </Show>
          <Show when={props.onDelete}>
            <ButtonIconTsx icon="delete" class={styles.danger} title={I18n.formatReactive('Delete')} onClick={() => props.onDelete(props.close)} />
          </Show>
          <ButtonIconTsx
            icon="info"
            class={classNames(info() && styles.actionActive)}
            title={I18n.formatReactive('DocumentViewer.ShowDetails')}
            onClick={() => setInfo(!info())}
          />
          <span class={styles.separator} />
          <ButtonIconTsx icon="close" title={I18n.formatReactive('Close')} onClick={() => props.close()} />
        </div>
      </div>

      <div class={styles.toolbar}>
        <ToolbarButton icon="previous" label="DocumentViewer.Previous" disabled={!loaded() || page() <= 0} onClick={() => goTo(page() - 1)} />
        <label class={styles.pageBox}>
          <input
            class={styles.pageInput}
            inputmode="numeric"
            aria-label={I18n.formatReactive('DocumentViewer.Page')}
            disabled={!loaded()}
            value={pageDraft() ?? String(page() + 1)}
            style={{width: `${Math.max(1, String(count()).length) + 1}ch`}}
            onFocus={(event) => event.currentTarget.select()}
            onInput={(event) => setPageDraft(event.currentTarget.value.replace(/\D/g, ''))}
            onBlur={commitDraft}
            onKeyDown={(event) => {
              if(event.key === 'Enter') event.currentTarget.blur();
              else if(event.key === 'Escape') {
                setPageDraft(undefined);
                event.currentTarget.blur();
                event.stopPropagation();
              }
            }}
          />
          <span class={styles.pageCount}>/ {count()}</span>
        </label>
        <ToolbarButton icon="next" label="DocumentViewer.Next" disabled={!loaded() || page() >= count() - 1} onClick={() => goTo(page() + 1)} />
        <span class={styles.toolSeparator} />
        <ToolbarButton icon="fullscreen" label="DocumentViewer.FitWidth" active={mode() === 'fit'} onClick={() => zoom(fitScale(), 'fit')} />
        <ToolbarButton icon="document" label="DocumentViewer.ActualSize" active={isActualSize()} onClick={() => zoom(1)} />
        <ToolbarButton icon="zoomin" label="DocumentViewer.ZoomIn" disabled={scale() >= MAX_SCALE} onClick={() => zoom(scale() * SCALE_STEP)} />
        <ToolbarButton icon="zoomout" label="DocumentViewer.ZoomOut" disabled={scale() <= MIN_SCALE} onClick={() => zoom(scale() / SCALE_STEP)} />
        <span class={styles.zoomValue}>{Math.round(scale() * 100)}%</span>
      </div>

      <div ref={scroller} class={styles.scroller} onScroll={onScroll} onWheel={onWheel} tabIndex={-1}>
        <Show when={!failed()} fallback={<div class={styles.status}>{i18n('DocumentViewer.Error')}</div>}>
          <Show when={loaded()} fallback={
            <div class={styles.status} role="status">
              <SpinnerRing />
              <span>{i18n('Loading')}</span>
            </div>
          }>
            <div class={styles.sheets} style={{'--scale': scale()}}>
              <Show when={pdfPages()} fallback={
                <For each={pages()}>{(text, index) => (
                  <pre
                    ref={(el) => sheets[index()] = el}
                    class={classNames(styles.sheet, props.noCopy && styles.noCopy)}
                    dir="auto"
                  >{text}</pre>
                )}</For>
              }>
                <For each={pdfPages()}>{(pdfPage, index) => (
                  <PdfSheet
                    page={pdfPage}
                    scale={scale()}
                    root={() => scroller}
                    onRef={(el) => sheets[index()] = el}
                  />
                )}</For>
              </Show>
              <Show when={truncated()}>
                <div class={styles.truncated}>{i18n('DocumentViewer.Truncated', [formatBytes(DOCUMENT_VIEWER_TEXT_LIMIT)])}</div>
              </Show>
            </div>
          </Show>
        </Show>
      </div>

      <Show when={info()}>
        <div class={styles.shade} onClick={(event) => event.target === event.currentTarget && setInfo(false)}>
          <div class={styles.info} role="dialog" aria-modal="true" aria-label={I18n.formatReactive('DocumentViewer.Details')}>
            <div class={styles.infoHeader}>
              {Icon('info', styles.infoHeaderIcon)}
              <span class={styles.infoTitle}>{i18n('DocumentViewer.Details')}</span>
              <ButtonIconTsx icon="close" title={I18n.formatReactive('Close')} onClick={() => setInfo(false)} />
            </div>
            <div class={styles.infoPreview}>
              <div class={classNames(styles.infoGlyph, isPdf() && styles.infoGlyphPdf)}>
                {Icon('document', styles.infoGlyphIcon)}
                <Show when={ext}><span class={styles.infoExt}>{ext}</span></Show>
              </div>
            </div>
            <div class={styles.infoName} dir="auto">{props.name}</div>
            <div class={styles.infoTable}>
              <InfoLine label="DocumentViewer.Type">{i18n('DocumentViewer.TypeValue', [ext || '—'])}</InfoLine>
              <Show when={props.location}>
                <InfoLine label="DocumentViewer.Location">{props.location}</InfoLine>
              </Show>
              <Show when={Number.isFinite(props.size)}>
                <InfoLine label="DocumentViewer.Size">{props.size >= 1024 && props.size < 1024 * 1024 ? i18n('FileSize.KB', [(props.size / 1024).toFixed(1)]) : formatBytes(props.size)}</InfoLine>
              </Show>
              <Show when={date()}>
                <InfoLine label={props.dateLabel || 'DocumentViewer.Created'}>{date()}</InfoLine>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}

let opened: {close: () => void};

export default function openDocumentViewer(options: DocumentViewerOptions) {
  opened?.close();

  const targetDoc = options.targetDocument || document;
  const detached = targetDoc !== document;

  const container = targetDoc.createElement('div');
  container.classList.add(styles.root);
  targetDoc.body.append(container);
  if(!detached) overlayCounter.isOverlayActive = true;

  let closed = false;
  let infoHandler: () => boolean;
  const destroy = () => {
    if(closed) return;
    closed = true;
    if(opened === handle) opened = undefined;
    if(!detached) overlayCounter.isOverlayActive = false;
    container.classList.add(styles.closing);
    setTimeout(() => {
      dispose();
      container.remove();
    }, 150);
  };

  const navigationItem: NavigationItem = {
    type: 'media',
    onPop: () => {
      if(infoHandler?.()) return false;
      destroy();
    }
  };

  const close = () => {
    if(closed) return;
    if(!detached) appNavigationController.removeItem(navigationItem);
    destroy();
  };

  const handle = {close};
  opened = handle;

  const dispose = render(() => (
    <DocumentViewer
      {...options}
      close={close}
      setInfoHandler={(handler) => infoHandler = handler}
    />
  ), container);

  if(!detached) appNavigationController.pushItem(navigationItem);
  return handle;
}
