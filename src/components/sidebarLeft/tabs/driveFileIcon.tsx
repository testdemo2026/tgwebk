import {Show} from 'solid-js';
import {IconTsx} from '@components/iconTsx';
import {driveIcon, DriveItem} from '@lib/files/guangya';
import driveStyles from '@components/sidebarLeft/tabs/guangya.module.scss';

// * file tiles in the colours of a chat's documents (`.document.ext-*`), named by their extension
const tileColors: Partial<Record<Icon, string>> = {
  image: '#8E6BE6', videocamera: '#E3516B', note: '#F29A2E', archive_box: '#FB8C00', table: '#43A047',
  statistics_chart: '#F2763B', text: '#5B8FD6', stories_caption: '#78909C', fontframe: '#5C6BC0',
  devices: '#26A69A', clouddownload: '#26A69A', monospace: '#607D8B'
};
const extColors: Record<string, string> = {
  pdf: '#DF3F40', doc: '#3D8BEB', docx: '#3D8BEB', odt: '#3D8BEB', pages: '#3D8BEB', apk: '#43A047'
};
const folderBack = 'M4 2h13.2a4 4 0 0 1 2.9 1.2L23 6h21a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4Z';
const folderFront = 'M0 14a4 4 0 0 1 4-4h40a4 4 0 0 1 4 4v22a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4Z';

function folderVariant(item?: DriveItem) {
  if(!item?.folder) return 'default';
  if(item.directLink) return 'direct';
  switch(item.name) {
    case '来自：分享': return 'share';
    case '来自：云解压': return 'decompress';
    case '来自：云添加': return 'cloudAdd';
    case '来自：上传': return 'upload';
    case '来自：TOKEN订阅': return 'token';
    default: return 'default';
  }
}

export function TransferFileIcon(props: {item: DriveItem}) {
  const icon = driveIcon(props.item);
  if(icon !== 'videocamera') {
    return <FileIcon item={props.item} icon={icon === 'document' ? undefined : icon} />;
  }
  return (
    <svg class={driveStyles.transferVideo} viewBox="0 0 32 36" fill="currentColor" aria-hidden="true">
      <path d="M5 0h17l10 10v21a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5V5a5 5 0 0 1 5-5Z" />
      <path d="M22 0v7a3 3 0 0 0 3 3h7Z" fill="#fff" opacity=".36" />
      <path d="M5 12v16m22-16v16" stroke="#fff" opacity=".62" stroke-width="3" stroke-dasharray="3 2" />
      <path d="M12 15.5q0-1.8 1.6-.9l8 4.6q1.5.9 0 1.8l-8 4.6q-1.6.9-1.6-.9Z" fill="#fff" />
    </svg>
  );
}

export default function FileIcon(props: {item?: DriveItem, icon?: Icon, vault?: boolean}) {
  if(props.vault || (!props.icon && props.item?.folder)) {
    const variant = () => props.vault ? 'vault' : folderVariant(props.item);
    return (
      <span class={driveStyles.folder} data-folder-variant={variant()}>
        <svg viewBox="0 0 48 40" aria-hidden="true">
          <path class={driveStyles.folderBack} d={folderBack} />
          <path d={folderFront} />
          <Show when={variant() === 'share'}>
            <path class={driveStyles.folderEmblemFill}
              d="M25.5 17.5v3.1c-5.4.5-8.9 3.6-10 8.9 2.3-2.5 5.4-3.7 10-3.7v3.2l7.8-5.8-7.8-5.7Z" />
          </Show>
          <Show when={variant() === 'decompress'}>
            <g class={driveStyles.folderEmblemFill}>
              <rect x="29" y="10" width="5" height="2.4" rx="1" />
              <rect x="29" y="14.2" width="5" height="2.4" rx="1" />
              <rect x="29" y="18.4" width="5" height="2.4" rx="1" />
              <rect x="29" y="22.6" width="5" height="2.4" rx="1" />
              <rect x="29" y="26.8" width="5" height="2.4" rx="1" />
              <path d="M28.4 30.8h6.2a1.4 1.4 0 0 1 1.4 1.4v3.4a2.4 2.4 0 0 1-2.4 2.4h-4.2a2.4 2.4 0 0 1-2.4-2.4v-3.4a1.4 1.4 0 0 1 1.4-1.4Zm2.2 2.4a.9.9 0 1 0 1.8 0 .9.9 0 0 0-1.8 0Z" />
            </g>
          </Show>
          <Show when={variant() === 'cloudAdd'}>
            <path class={driveStyles.folderEmblemStroke}
              d="M19.8 31.2h-2a4.3 4.3 0 0 1-.6-8.5 5.8 5.8 0 0 1 11.2-.8 4 4 0 0 1 .4 9.3H27M24 32v-7.5m-2.7 2.7L24 24.5l2.7 2.7" />
          </Show>
          <Show when={variant() === 'upload'}>
            <path class={driveStyles.folderEmblemStroke}
              d="M24 29.5v-9.5m-3.6 3.6L24 20l3.6 3.6M17.5 31.5h13" />
          </Show>
          <Show when={variant() === 'token'}>
            <path class={driveStyles.folderEmblemStroke}
              d="M21 27.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm3.5-3.5h7m-2.5 0v2.5" />
          </Show>
        </svg>
        <Show when={variant() === 'vault'}><IconTsx icon="lock" /></Show>
        <Show when={variant() === 'direct'}><IconTsx icon="link" /></Show>
      </span>
    );
  }

  const icon = props.icon || driveIcon(props.item);
  const ext = !props.icon && /\.([a-z0-9]{1,4})$/i.exec(props.item?.name || '')?.[1].toLowerCase();
  const color = (ext && extColors[ext]) || tileColors[icon];
  return (
    <span class={driveStyles.tile} style={color ? {'--tile-color': color} : undefined}>
      <Show when={ext} fallback={<IconTsx icon={icon} />}>
        <span class={driveStyles.tileExt}>{ext}</span>
      </Show>
    </span>
  );
}
