import {createSignal, Match, onCleanup, onMount, Show, Switch} from 'solid-js';
import {type DriveItem, type DriveResult, type driveClient, previewKind} from '@lib/files/guangya';
import formatBytes from '@helpers/formatBytes';
import {requestFullScreen} from '@helpers/dom/fullScreen';
import {i18n, type LangPackKey} from '@lib/langPack';
import {DownloadButton} from '@components/downloadControls';
import styles from '@components/sidebarLeft/tabs/guangya.module.scss';

function desktopMediaSrc(url: string, kind: ReturnType<typeof previewKind>) {
  if((kind === 'video' || kind === 'audio') && globalThis.location?.protocol === 'tweb:' && url.startsWith('/_guangya/media/')) {
    return 'https://tweb-media.invalid' + url;
  }
  return url;
}

async function detectHlsStream(url: string, signal: AbortSignal) {
  if(!url.startsWith('/_guangya/media/')) return false;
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

export function DrivePreview(props: {item: DriveItem, client: ReturnType<typeof driveClient>, share?: string, locked: () => void}) {
  const kind = previewKind(props.item);
  const [src, setSrc] = createSignal('');
  const [hlsUrl, setHlsUrl] = createSignal('');
  const [text, setText] = createSignal('');
  const [truncated, setTruncated] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const controller = new AbortController();
  let triedRaw = false;
  let viewer: HTMLDivElement;
  let player: HTMLMediaElement;
  let destroyHls: () => void;

  const cleanupPlayer = () => {
    destroyHls?.();
    destroyHls = undefined;
    if(player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
  };

  onCleanup(() => {
    controller.abort();
    cleanupPlayer();
  });

  async function bindHls(video: HTMLVideoElement, playlistUrl: string) {
    cleanupPlayer();
    player = video;
    const {default: Hls} = await import('hls.js');
    if(controller.signal.aborted) return;
    if(!Hls.isSupported()) {
      video.src = playlistUrl;
      return;
    }
    const hls = new Hls({
      startLevel: 0,
      testBandwidth: false,
      backBufferLength: 30,
      maxBufferLength: 60,
      maxMaxBufferLength: 60
    });
    destroyHls = () => hls.destroy();
    hls.on(Hls.Events.ERROR, (_, data) => {
      if(data.fatal) void fallbackToRaw();
    });
    hls.loadSource(playlistUrl);
    hls.attachMedia(video);
  }

  async function fallbackToRaw() {
    if(controller.signal.aborted) return;
    if(kind !== 'video' || props.share || triedRaw) {
      setFailed(true);
      return;
    }
    triedRaw = true;
    cleanupPlayer();
    setHlsUrl('');
    try {
      const {url} = await props.client.call({op: 'preview', id: props.item.id, kind: 'video', raw: true});
      if(controller.signal.aborted) return;
      setSrc(desktopMediaSrc(url, 'video'));
    } catch(error) {
      if(controller.signal.aborted) return;
      if(error instanceof Error && error.message === 'Locked') props.locked();
      setFailed(true);
    }
  }

  onMount(async() => {
    try {
      const {url} = await props.client.call({op: 'preview', id: props.item.id, ref: props.share, kind});
      if(controller.signal.aborted) return;
      if(kind === 'text') {
        const limit = 1024 * 1024;
        const response = await fetch(url, {signal: controller.signal, headers: {range: 'bytes=0-' + limit}});
        if(!response.ok) throw new Error();
        const reader = response.body.getReader();
        const bytes = new Uint8Array(limit);
        let offset = 0;
        while(offset <= limit) {
          const {done, value} = await reader.read();
          if(done) break;
          bytes.set(value.subarray(0, Math.max(0, limit - offset)), Math.min(offset, limit));
          offset += value.length;
        }
        await reader.cancel();
        const isTruncated = offset > limit;
        setText(new TextDecoder('utf-8', {fatal: false}).decode(bytes.subarray(0, Math.min(offset, limit)), {stream: isTruncated}));
        setTruncated(isTruncated);
        setSrc(url);
        return;
      }
      if(kind === 'video' && await detectHlsStream(url, controller.signal)) {
        if(controller.signal.aborted) return;
        setHlsUrl(url);
        setSrc(url);
        return;
      }
      setSrc(desktopMediaSrc(url, kind));
    } catch(error) {
      if(controller.signal.aborted) return;
      if(error instanceof Error && error.message === 'Locked') props.locked();
      setFailed(true);
    }
  });

  return (
    <Show when={!failed()} fallback={<div role="status">{i18n('Drive.PreviewError')}</div>}>
      <Show when={src()} fallback={<div role="status">{i18n('Loading')}</div>}>
        <div ref={viewer} class={styles.viewer}>
          <Switch>
            <Match when={kind === 'image'}><img src={src()} alt={props.item.name} onError={() => setFailed(true)} /></Match>
            <Match when={kind === 'video'}>
              <video
                ref={(el) => {
                  player = el;
                  if(el && hlsUrl()) void bindHls(el, hlsUrl());
                }}
                controls
                playsinline
                preload="metadata"
                poster={props.item.thumbnail}
                src={hlsUrl() ? undefined : src()}
                onError={() => void fallbackToRaw()}
              />
            </Match>
            <Match when={kind === 'audio'}>
              <audio ref={(el) => player = el} controls preload="metadata" src={src()} onError={() => setFailed(true)} />
            </Match>
            <Match when={kind === 'pdf'}><iframe title={props.item.name} src={src()} /></Match>
            <Match when={kind === 'text'}><pre dir="auto">{text()}</pre></Match>
          </Switch>
        </div>
        <Show when={truncated()}>{i18n('Drive.TextLimit')}</Show>
        <Show when={kind !== 'audio' && kind !== 'video'}>
          <DownloadButton onClick={() => requestFullScreen(viewer)}>{i18n('Drive.Expanded')}</DownloadButton>
        </Show>
      </Show>
    </Show>
  );
}

export function DriveInfo(props: {data: DriveResult}) {
  const info = props.data;
  const date = (value: number) => value && new Date(value * 1000).toLocaleString();
  const line = (key: LangPackKey, value: number | string | HTMLElement) =>
    value != null && value !== '' && (
      <div class={styles.infoLine}>
        <span class={styles.infoKey}>{i18n(key)}</span>
        <bdi class={styles.infoValue}>{value}</bdi>
      </div>
    );
  return (
    <div role="status" class={styles.info}>
      <Show when={info.name}><div class={styles.infoName}><bdi dir="auto">{info.name}</bdi></div></Show>
      {line('Drive.Size', Number.isFinite(info.size) ? formatBytes(info.size) : undefined)}
      {line('Drive.Count', info.count)}
      {line('Drive.Status', info.status)}
      {line('Drive.Created', date(info.created) || undefined)}
      {line('Drive.Updated', date(info.updated) || undefined)}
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
  );
}
