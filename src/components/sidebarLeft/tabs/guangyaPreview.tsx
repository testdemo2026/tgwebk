import {createSignal, JSX, Match, onCleanup, onMount, Show, Switch} from 'solid-js';
import {type DriveItem, type DriveResult, type driveClient, previewKind} from '@lib/files/guangya';
import formatBytes from '@helpers/formatBytes';
import {requestFullScreen} from '@helpers/dom/fullScreen';
import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import {DownloadButton} from '@components/downloadControls';
import {DOCUMENT_VIEWER_PDF_LIMIT, DOCUMENT_VIEWER_TEXT_LIMIT} from '@components/documentViewer';
import styles from '@components/sidebarLeft/tabs/guangya.module.scss';

function desktopMediaSrc(url: string, kind: ReturnType<typeof previewKind>) {
  if((kind === 'video' || kind === 'audio') && globalThis.location?.protocol === 'tweb:' && url.startsWith('/_guangya/media/')) {
    return 'https://tweb-media.invalid' + url;
  }
  return url;
}

function isLoopbackDriveMedia(url: string) {
  return url.startsWith('/_guangya/media/') || /^http:\/\/127\.0\.0\.1:\d+\/_guangya\/media\//.test(url);
}

async function detectHlsStream(url: string, signal: AbortSignal) {
  if(!isLoopbackDriveMedia(url)) return false;
  try {
    const response = await fetch(url, {signal, headers: {range: 'bytes=0-63'}});
    if(!response.ok) return false;
    const type = response.headers.get('content-type')?.toLowerCase() || '';
    if(type.includes('mpegurl')) {
      await response.body?.cancel();
      return true;
    }
    const reader = response.body?.getReader();
    if(!reader) return false;
    const {value} = await reader.read();
    await reader.cancel();
    if(!value?.byteLength) return false;
    const head = new TextDecoder('utf-8', {fatal: false}).decode(value.subarray(0, 32)).trimStart();
    return head.startsWith('#EXTM3U');
  } catch{
    return false;
  }
}

function canPlayHevc(video: HTMLVideoElement) {
  return !!(
    video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
    video.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"')
  );
}

export async function bindDriveMedia(
  item: DriveItem, client: ReturnType<typeof driveClient>, ref: string,
  element: HTMLImageElement | HTMLVideoElement, signal: AbortSignal, locked: () => void, fail: () => void
) {
  const isAudio = element.dataset.mediaKind === 'audio';
  const video = !isAudio && element.tagName === 'VIDEO';
  const isMedia = video || isAudio;
  // The desktop/Android stream is served with CORS for the app origin.
  // Request it anonymously so a video frame can be drawn to a readable canvas.
  if(video && (globalThis.location?.protocol === 'tweb:' || (globalThis as any).__twebPlatform === 'android')) {
    element.crossOrigin = 'anonymous';
  }
  const kind = isAudio ? 'audio' : video ? 'video' : 'image';
  const preferTranscode = video && !canPlayHevc(element as HTMLVideoElement);
  let destroyHls: () => void;
  let triedRaw = false;
  let hasAssignedSource = false;
  const failed = (error?: unknown) => {
    if(signal.aborted) return;
    if(error instanceof Error && error.message === 'Locked') locked();
    else fail();
  };
  const attachVideoSource = async(url: string, knownHls?: boolean) => {
    if(signal.aborted) return;
    const isHls = typeof knownHls === 'boolean' ? knownHls : await detectHlsStream(url, signal);
    if(signal.aborted) return;
    if(isHls) {
      const {default: Hls} = await import('hls.js');
      if(signal.aborted) return;
      if(Hls.isSupported()) {
        const hls = new Hls({startLevel: 0, testBandwidth: false, backBufferLength: 30, maxBufferLength: 60, maxMaxBufferLength: 60});
        destroyHls = () => hls.destroy();
        hasAssignedSource = true;
        hls.on(Hls.Events.ERROR, (_, data) => {
          if(data.fatal && !triedRaw) void fallback();
        });
        hls.loadSource(url);
        hls.attachMedia(element as HTMLVideoElement);
        return;
      }
    }
    hasAssignedSource = true;
    element.src = desktopMediaSrc(url, kind);
  };
  const fallback = async() => {
    // Ignore spurious error events fired by an empty <video> before a source is bound.
    if(signal.aborted || !hasAssignedSource) return;
    if(!video || ref || triedRaw) return failed();
    triedRaw = true;
    destroyHls?.();
    destroyHls = undefined;
    try {
      const {url, hls} = await client.call({op: 'preview', id: item.id, kind, raw: true}) as {url: string, hls?: boolean};
      if(signal.aborted) return;
      await attachVideoSource(url, hls);
    } catch(error) {
      failed(error);
    }
  };
  element.addEventListener('error', fallback, {signal});
  if(video) {
    const checkVideoTrack = () => {
      if(signal.aborted || !hasAssignedSource) return;
      const vid = element as HTMLVideoElement;
      if(vid.readyState >= 1 && vid.videoWidth === 0 && vid.videoHeight === 0) {
        if(!triedRaw && !ref) {
          void fallback();
        } else {
          failed();
        }
      }
    };
    element.addEventListener('loadeddata', checkVideoTrack, {signal});
  }
  signal.addEventListener('abort', () => {
    hasAssignedSource = false;
    destroyHls?.();
    if(isMedia) {
      const media = element as HTMLVideoElement;
      media.pause();
      media.removeAttribute('src');
      media.load();
    }
  }, {once: true});
  try {
    const req: Record<string, unknown> = {op: 'preview', id: item.id, ref, kind};
    if(preferTranscode) req.preferTranscode = true;
    const {url, hls} = await client.call(req as any) as {url: string, hls?: boolean};
    if(signal.aborted) return;
    if(video) {
      await attachVideoSource(url, hls);
      return;
    }
    hasAssignedSource = true;
    if(!signal.aborted) element.src = desktopMediaSrc(url, kind);
  } catch(error) {
    failed(error);
  }
}

export async function fetchDriveText(
  item: DriveItem,
  client: ReturnType<typeof driveClient>,
  ref: string,
  signal: AbortSignal,
  locked: () => void
) {
  try {
    const {url} = await client.call({op: 'preview', id: item.id, ref, kind: 'text'});
    if(signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const limit = DOCUMENT_VIEWER_TEXT_LIMIT;
    const response = await fetch(url, {signal, headers: {range: 'bytes=0-' + limit}});
    if(!response.ok) throw new Error();
    const reader = response.body?.getReader();
    if(!reader) {
      const buffer = new Uint8Array(await response.arrayBuffer());
      const truncated = buffer.byteLength > limit;
      return {bytes: truncated ? buffer.subarray(0, limit) : buffer, truncated};
    }
    const bytes = new Uint8Array(limit);
    let offset = 0;
    while(offset <= limit) {
      const {done, value} = await reader.read();
      if(done) break;
      bytes.set(value.subarray(0, Math.max(0, limit - offset)), Math.min(offset, limit));
      offset += value.length;
    }
    await reader.cancel();
    const truncated = offset > limit;
    return {bytes: bytes.subarray(0, Math.min(offset, limit)), truncated};
  } catch(error) {
    if(!signal.aborted && error instanceof Error && error.message === 'Locked') locked();
    throw error;
  }
}

export async function fetchDrivePdf(
  item: DriveItem,
  client: ReturnType<typeof driveClient>,
  ref: string,
  signal: AbortSignal,
  locked: () => void
) {
  try {
    const {url} = await client.call({op: 'preview', id: item.id, ref, kind: 'pdf'});
    if(signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const response = await fetch(url, {signal});
    if(!response.ok) throw new Error();
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if(declaredLength > DOCUMENT_VIEWER_PDF_LIMIT) throw new Error();
    const reader = response.body?.getReader();
    if(!reader) {
      const buffer = new Uint8Array(await response.arrayBuffer());
      if(buffer.byteLength > DOCUMENT_VIEWER_PDF_LIMIT) throw new Error();
      return {bytes: buffer, kind: 'pdf' as const};
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while(true) {
      const {done, value} = await reader.read();
      if(done) break;
      total += value.byteLength;
      if(total > DOCUMENT_VIEWER_PDF_LIMIT) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for(const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {bytes, kind: 'pdf' as const};
  } catch(error) {
    if(!signal.aborted && error instanceof Error && error.message === 'Locked') locked();
    throw error;
  }
}

export function DrivePreview(props: {item: DriveItem, client: ReturnType<typeof driveClient>, share?: string, locked: () => void}) {
  const kind = previewKind(props.item);
  const [src, setSrc] = createSignal('');
  const [failed, setFailed] = createSignal(false);
  const controller = new AbortController();
  let viewer: HTMLDivElement;
  let player: HTMLAudioElement;
  onCleanup(() => {
    controller.abort();
    if(player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
  });

  onMount(async() => {
    try {
      const {url} = await props.client.call({op: 'preview', id: props.item.id, ref: props.share, kind});
      if(controller.signal.aborted) return;
      setSrc(desktopMediaSrc(url, kind));
    } catch(error) {
      if(controller.signal.aborted) return;
      if(error instanceof Error && error.message === 'Locked') props.locked();
      setFailed(true);
    }
  });

  return (
    <Show when={!failed()} fallback={<div role="status" class={styles.previewStatus}>{i18n('Drive.PreviewError')}</div>}>
      <Show when={src()} fallback={<div role="status" class={styles.previewStatus}>{i18n('Loading')}</div>}>
        <div ref={viewer} class={styles.viewer}>
          <Switch>
            <Match when={kind === 'audio'}>
              <audio ref={(el) => player = el} controls preload="metadata" src={src()} onError={() => setFailed(true)} />
            </Match>
            <Match when={kind === 'pdf'}><iframe title={props.item.name} src={src()} /></Match>
          </Switch>
        </div>
        <Show when={kind !== 'audio'}>
          <DownloadButton onClick={() => requestFullScreen(viewer)}>{i18n('Drive.Expanded')}</DownloadButton>
        </Show>
      </Show>
    </Show>
  );
}

export function DriveInfo(props: {data: DriveResult, kind?: JSX.Element, location?: string}) {
  const info = props.data;
  const date = (value: number) => value ? I18n.formatDateTime(value * 1000, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }) : undefined;
  const line = (key: LangPackKey, value: number | string | JSX.Element) =>
    value != null && value !== '' && (
      <div class={styles.infoLine}>
        <span class={styles.infoKey}>{i18n(key)}</span>
        <bdi class={styles.infoValue}>{value}</bdi>
      </div>
    );
  return (
    <div role="status" class={styles.info}>
      <Show when={info.name}><div class={styles.infoName}><bdi dir="auto">{info.name}</bdi></div></Show>
      <div class={styles.infoTable}>
        {line('DocumentViewer.Type', props.kind)}
        {line('DocumentViewer.Location', props.location)}
        {line('Drive.Size', Number.isFinite(info.size) ? (info.size >= 1024 && info.size < 1024 * 1024 ? i18n('FileSize.KB', [(info.size / 1024).toFixed(1)]) : formatBytes(info.size)) : undefined)}
        {line('Drive.Count', info.count)}
        {line('Drive.Status', info.status)}
        {info.created ? line('Drive.Created', <span>{date(info.created)}</span>) : undefined}
        {info.updated ? line('Drive.Updated', <span>{date(info.updated)}</span>) : undefined}
        <Show when={info.progress != null}>
          <div class={styles.infoProgress}>
            <progress class={styles.bar} value={info.progress} max={100} />
            <span>{info.progress}%</span>
          </div>
        </Show>
        <Show when={info.width > 0 || info.duration > 0}>
          <div class={styles.infoExtra}>
            {info.width > 0 && `${info.width} × ${info.height}`}
            {info.width > 0 && info.duration > 0 && ' · '}
            {info.duration > 0 && `${info.duration}s`}
          </div>
        </Show>
        <Show when={info.hash}><bdi class={styles.infoHash}>{info.hash}</bdi></Show>
      </div>
    </div>
  );
}
