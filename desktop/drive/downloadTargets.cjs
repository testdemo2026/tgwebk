const {readFileSync, writeFileSync, statSync} = require('node:fs');
const path = require('node:path');

// Only a native selection can grant a custom destination. A one-off choice
// lasts for this run and never replaces the remembered settings selection.
function downloadTargets(paths, pick) {
  const file = path.join(paths.device || paths.userData, 'download-directories.json');
  const approved = new Set([paths.downloads]);
  const routes = new Map();
  let defaults = new Map();
  try {
    defaults = new Map(JSON.parse(readFileSync(file, 'utf8')));
  } catch{}
  const valid = dir => {
    try {
      return typeof dir === 'string' && path.isAbsolute(dir) && statSync(dir).isDirectory();
    } catch{
      return false;
    }
  };
  const allows = dir => approved.has(dir) && valid(dir);

  async function folder(account, configured, mode) {
    if(typeof account !== 'string' || !['change', 'once', 'default'].includes(mode)) throw Error('Invalid selection');
    const dir = configured || paths.downloads;
    const trusted = dir === paths.downloads || defaults.get(account) === dir;
    if(mode === 'default' && trusted && valid(dir)) {
      approved.add(dir);
      return dir;
    }
    const selected = await pick(valid(dir) ? dir : paths.downloads);
    if(!selected) return;
    if(!valid(selected)) throw Error('Invalid folder');
    if(mode === 'change' || (mode === 'default' && selected === dir)) {
      defaults.set(account, selected);
      writeFileSync(file, JSON.stringify([...defaults]));
    }
    approved.add(selected);
    return selected;
  }

  function target(key, dir) {
    if(typeof key !== 'string' || !/^(?:\d+|blob:)/.test(key) || !allows(dir)) throw Error('Invalid download target');
    const route = {dir};
    routes.set(key, route);
    setTimeout(() => {
      if(routes.get(key) === route) routes.delete(key);
    }, 60000).unref();
  }

  function take(key) {
    const route = routes.get(key);
    routes.delete(key);
    return route?.dir;
  }

  return {folder, target, take, allows};
}

module.exports = {downloadTargets};
