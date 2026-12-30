const {mkdirSync, lstatSync, readlinkSync, symlinkSync, unlinkSync, copyFileSync, renameSync, constants, watchFile, unwatchFile} = require('node:fs');
const path = require('node:path');

function directory(folder) {
  const info = lstatSync(folder, {throwIfNoEntry: false});
  if(info && (info.isSymbolicLink() || !info.isDirectory())) throw new Error('Expected a local directory');
  if(!info) mkdirSync(folder);
}

// Chromium chooses the name "Local Storage" under sessionData. Keep the live
// database in Login, so logout and account changes don't leave stale copies.
// Only the disposable Data side contains a junction, never the portable side.
function connectTelegram(login, paths) {
  const telegram = path.join(login, 'Telegram');
  directory(login);
  directory(telegram);
  directory(path.join(login, 'Guangya'));
  directory(path.join(login, 'YtDlp'));
  const target = path.join(telegram, 'Local Storage');
  directory(target);
  const link = path.join(paths.sessionData, 'Local Storage');
  const info = lstatSync(link, {throwIfNoEntry: false});
  if(info) {
    if(!info.isSymbolicLink()) throw new Error('Existing browser storage');
    if(path.relative(readlinkSync(link), target) === '') return;
    // After moving the application only replace the link itself.
    unlinkSync(link);
  }
  symlinkSync(target, link, 'junction');
}

// Windows safeStorage needs Chromium's opaque Local State file as well as the
// encrypted drive records. Seed only a fresh profile, never replace an existing one.
function prepareLogin({login, paths}) {
  connectTelegram(login, paths);
  const active = path.join(paths.sessionData, 'Local State');
  const saved = path.join(login, 'Guangya', 'Local State');
  const stat = file => lstatSync(file, {throwIfNoEntry: false});
  for(const file of [active, saved]) {
    const info = stat(file);
    if(info && !info.isFile()) throw new Error('Expected a regular state file');
  }
  if(stat(saved) && !stat(active)) copyFileSync(saved, active, constants.COPYFILE_EXCL);

  function keepLocalState() {
    try {
      const info = stat(active);
      if(!info?.isFile() || !info.size || stat(saved)) return;
      const temp = saved + '.' + process.pid + '.tmp';
      copyFileSync(active, temp, constants.COPYFILE_EXCL);
      renameSync(temp, saved);
      unwatchFile(active, keepLocalState);
    } catch{
      console.warn('Portable drive state could not be saved');
    }
  }
  // On a new installation Chromium writes this file asynchronously after ready.
  if(!stat(saved)) {
    watchFile(active, {persistent: false, interval: 500}, keepLocalState);
    keepLocalState();
  }
  return keepLocalState;
}

module.exports = {prepareLogin};
