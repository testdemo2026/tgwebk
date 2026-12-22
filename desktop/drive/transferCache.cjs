const {existsSync, mkdirSync, renameSync, rmSync, lstatSync} = require('node:fs');
const {join, basename} = require('node:path');
const {downloadPath} = require('../storage.cjs');

// Record the local action in the same transaction as the remote receipt.
// A locked file or a crash must never cause a second remote upload.
function transferCache(db, directory, legacy) {
  mkdirSync(directory, {recursive: true});
  db.exec('CREATE TABLE IF NOT EXISTS cache_actions(id TEXT PRIMARY KEY, name TEXT)');
  const record = db.prepare('INSERT OR REPLACE INTO cache_actions VALUES(?,?)');
  const forget = db.prepare('DELETE FROM cache_actions WHERE id=?');
  function path(id) {
    if(!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid transfer ID');
    const file = join(directory, id + '.part');
    if(directory !== legacy && !existsSync(file)) {
      const old = join(legacy, id + '.part');
      if(existsSync(old)) renameSync(old, file);
    }
    if(lstatSync(file, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error('Invalid transfer file');
    return file;
  }
  function flush(id, name) {
    try {
      const file = path(id);
      if(name && existsSync(file)) {
        const kept = join(basename(directory) === 'Parts' ? legacy : directory, 'Kept');
        if(lstatSync(kept, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error('Invalid directory');
        mkdirSync(kept, {recursive: true});
        renameSync(file, downloadPath(kept, name));
      } else rmSync(file, {force: true});
      forget.run(id);
    } catch{
      console.warn('Local transfer cache action deferred until restart');
    }
  }
  for(const {id, name} of db.prepare('SELECT * FROM cache_actions').all()) flush(id, name);
  return {path, schedule: (id, name) => record.run(id, name || null), flush};
}

module.exports = {transferCache};
