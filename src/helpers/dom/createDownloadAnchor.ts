export default function createDownloadAnchor(url: string, fileName: string, onRemove?: () => void) {
  const androidSave = (window as Window & {
    desktopDownloads?: {
      saveStream?: (url: string, fileName: string, directory?: string, key?: string) => Promise<{name: string, size: number}>
    }
  }).desktopDownloads?.saveStream;
  if(androidSave) {
    void androidSave(url, fileName, '', url).catch((e) => {
      console.error('Android saveStream error', e);
    }).finally(() => {
      onRemove && onRemove();
    });
    return;
  }

  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.target = '_blank';

  a.style.position = 'absolute';
  a.style.top = '1px';
  a.style.left = '1px';

  document.body.append(a);

  try {
    const clickEvent = document.createEvent('MouseEvents');
    clickEvent.initMouseEvent('click', true, false, window, 0, 0, 0, 0, 0, false, false, false, false, 0, null);
    a.dispatchEvent(clickEvent);
  } catch(e) {
    console.error('Download click error', e);
    try {
      a.click();
    } catch(e) {
      window.open(url as string, '_blank');
    }
  }

  setTimeout(() => {
    a.remove();
    onRemove && onRemove();
  }, 100);
}
