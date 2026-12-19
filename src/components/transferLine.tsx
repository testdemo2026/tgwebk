import {JSX, Show} from 'solid-js';
import FileIcon from '@components/sidebarLeft/tabs/driveFileIcon';
import formatBytes from '@helpers/formatBytes';
import styles from '@components/telegramTransfers.module.scss';

function remaining(seconds: number) {
  if(seconds < 60) return Math.ceil(seconds) + ' 秒';
  if(seconds < 3600) return Math.ceil(seconds / 60) + ' 分钟';
  return (seconds / 3600).toFixed(1) + ' 小时';
}

export function TransferLine(props: {
  name: string, size: number, position?: number, speed?: number, state: JSX.Element, detail?: string,
  compact?: boolean, metadata?: JSX.Element, tone?: string, children?: JSX.Element
}) {
  const bytes = () => Math.min(props.size || Infinity, props.position || 0);
  const percent = () => Math.min(100, Math.floor(bytes() * 100 / props.size));
  return <div class={styles.line} data-tone={props.tone} data-compact={props.compact}>
    <FileIcon item={{name: props.name}} />
    <div class={styles.body}>
      <div class={styles.title}><bdi title={props.name}>{props.name}</bdi><strong>{props.state}</strong></div>
      <Show when={props.position != null && props.size > 0}>
        <progress aria-label={props.name} max={props.size} value={bytes()} />
      </Show>
      <small title={props.detail}>
        {props.metadata ?? <>
          <Show when={props.position != null && props.size > 0}>{percent()}% · {formatBytes(bytes())} / </Show>
          {props.size ? formatBytes(props.size) : '大小未知'}
          <Show when={props.speed > 0}> · {formatBytes(props.speed)}/s
            <Show when={props.size > bytes()}> · 约 {remaining((props.size - bytes()) / props.speed)}</Show>
          </Show>
          <Show when={props.detail}> · {props.detail}</Show>
        </>}
      </small>
    </div>
    <div class={styles.actions}>{props.children}</div>
  </div>;
}
