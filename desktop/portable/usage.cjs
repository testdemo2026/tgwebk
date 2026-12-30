const {join} = require('node:path');
const {readdir, lstat, mkdir, rm, writeFile} = require('node:fs/promises');
const {categories} = require('./media.cjs');

async function measure(path) {
  let disk = 0, count = 0;
  async function walk(folder) {
    const info = await lstat(folder).catch(() => undefined);
    if(!info || info.isSymbolicLink() || !info.isDirectory()) return;
    for(const file of await readdir(folder, {withFileTypes: true})) {
      if(file.isSymbolicLink()) continue;
      const child = join(folder, file.name);
      if(file.isDirectory()) await walk(child);
      else if(file.isFile()) {
        disk += (await lstat(child).catch(() => undefined))?.size || 0;
        ++count;
      }
    }
  }
  await walk(path);
  return {disk, count, path};
}

module.exports = async function usage(storage, media, action, category, window, ytdlpService) {
  const {dialog, shell} = require('electron');
  const ytdlpCacheDir = storage.ytdlpCache || join(storage.root, 'Cache', 'YtDlp');
  const fixed = new Map([
    ['Chromium', join(storage.root, 'Cache', 'Chromium')],
    ['YtDlp', ytdlpCacheDir],
    ['Transfers', join(storage.root, 'Transfers')],
    ['Downloads', storage.paths.downloads],
    ['Login', storage.login]
  ]);
  if(action === 'sessions') return media.call({op: 'sessions'});
  if(typeof category === 'string' && category.startsWith('peer:')) {
    const sessions = await media.call({op: 'sessions'});
    const peer = sessions.find(item => item.category === category);
    if(!peer) return sessions;
    if(action === 'open') {
      if((await lstat(peer.path).catch(() => null))?.isSymbolicLink()) throw Error('Cannot open link');
      if(await shell.openPath(peer.path)) await shell.openPath(storage.media);
    }
    if(action === 'purge') {
      const choice = await dialog.showMessageBox(window, {
        type: 'question', message: '清理此会话的缓存？其他会话共享的文件会保留。', detail: peer.label,
        buttons: ['取消', '清理'], defaultId: 0, cancelId: 0
      });
      if(choice.response === 1) await media.call({op: 'purgePeer', category});
    }
    return media.call({op: 'sessions'});
  }
  const folder = name => categories.includes(name) ? storage.media : fixed.get(name);
  if(action === 'open' && folder(category)) {
    const path = folder(category);
    await mkdir(path, {recursive: true});
    if((await lstat(path)).isSymbolicLink() || await shell.openPath(path)) throw Error('Cannot open folder');
  }
  if(action === 'purge' && category === 'Chromium') {
    const choice = await dialog.showMessageBox(window, {
      type: 'question', message: '下次启动时清理浏览器缓存？', detail: folder(category),
      buttons: ['取消', '下次启动时清理'], defaultId: 0, cancelId: 0
    });
    if(choice.response === 1) await writeFile(join(storage.paths.userData, 'Device', 'clear-browser'), '', {flag: 'a'});
  }
  if(action === 'purge' && category === 'YtDlp') {
    const choice = await dialog.showMessageBox(window, {
      type: 'question',
      message: '清理 yt-dlp 缓存？',
      detail: `${folder(category)}\n已登录的网站账号和保存的 Cookie（Login/YtDlp）会完整保留。`,
      buttons: ['取消', '清理'], defaultId: 0, cancelId: 0
    });
    if(choice.response === 1) {
      if(ytdlpService && typeof ytdlpService.clearCache === 'function') {
        await ytdlpService.clearCache();
      } else {
        for(const entry of await readdir(ytdlpCacheDir, {withFileTypes: true}).catch(() => [])) {
          if(entry.isSymbolicLink()) continue;
          await rm(join(ytdlpCacheDir, entry.name), {recursive: true, force: true}).catch(() => {});
        }
      }
    }
  }
  if(action === 'purge' && categories.includes(category)) {
    const choice = await dialog.showMessageBox(window, {
      type: 'question', message: '清理此分类的所有账号缓存？', detail: folder(category),
      buttons: ['取消', '清理'], defaultId: 0, cancelId: 0
    });
    if(choice.response === 1) await media.call({op: 'purge', category});
  }
  const rows = await media.call({op: 'stats'});
  return [
    ...rows.map(row => ({...row, path: folder(row.category)})),
    ...await Promise.all(Array.from(fixed, async([name, path]) => ({
      category: name,
      protected: !['Chromium', 'YtDlp'].includes(name),
      ...await measure(path)
    })))
  ];
};
