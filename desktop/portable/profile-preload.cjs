// Runs only in the blank, isolated profile view. No credentials are exposed
// through contextBridge. Chromium owns the stores in this origin.
const {ipcRenderer} = require('electron');

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const accountFields = ['userId', 'emojiVariants', 'recentEmoji', 'recentCustomEmoji', 'aiSendStyles'];
const commonFields = ['langPack', 'settings', 'passcode'];
const eligible = /^tweb-(common|downloads|account-[1-4])(_test)?$/;
function allowed(name, store, key) {
  if(name.startsWith('tweb-common')) {
    return store === 'session' ? commonFields.includes(key) : store === 'localStorage__encrypted' && key === 'data';
  }
  if(name.startsWith('tweb-downloads')) return store === 'preferences' && /^\d+$/.test(key);
  return store === 'session' && accountFields.includes(key);
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

async function snapshot() {
  const result = [];
  for(const {name, version} of await indexedDB.databases()) {
    if(!eligible.test(name)) continue;
    const db = await request(indexedDB.open(name, version));
    try {
      const stores = Array.from(db.objectStoreNames);
      const selected = stores.filter(store => ['session', 'localStorage__encrypted', 'preferences'].includes(store));
      if(!selected.length) throw Error('Unexpected database schema');
      const tx = db.transaction(selected);
      const rows = [];
      await Promise.all(selected.map(async store => {
        const table = tx.objectStore(store);
        const keys = store === 'preferences' ? await request(table.getAllKeys()) :
          store === 'localStorage__encrypted' ? ['data'] : name.startsWith('tweb-common') ? commonFields : accountFields;
        await Promise.all(keys.filter(key => allowed(name, store, key)).map(async key => {
          const value = await request(table.get(key));
          if(value === undefined) return;
          if(store === 'preferences') {
            delete value.cache;
            delete value.destination;
          }
          rows.push([store, key, value]);
        }));
      }));
      if(name.startsWith('tweb-common')) {
        const get = id => rows.find(([, key]) => key === id)?.[2];
        const locked = !!get('settings')?.passcode?.enabled;
        if(locked !== !!get('passcode') || (!locked && get('data'))) throw Error('Lock change incomplete');
        if(locked && !get('data') && Number(localStorage.getItem('number_of_accounts'))) throw Error('Locked session missing');
      }
      result.push({name, version, stores, rows});
    } finally {
      db.close();
    }
  }
  return result;
}

async function restore(databases) {
  for(const {name, version, stores, rows} of databases) {
    if(!eligible.test(name) || !Array.isArray(stores)) throw Error('Unexpected portable database');
    const open = indexedDB.open(name, version);
    open.onupgradeneeded = () => {
      for(const store of stores) open.result.createObjectStore(store);
    };
    const db = await request(open);
    try {
      if(!rows.length) continue;
      const tx = db.transaction([...new Set(rows.map(([store]) => store))], 'readwrite', {durability: 'strict'});
      const committed = done(tx);
      for(const [store, key, value] of rows) {
        if(!allowed(name, store, key)) throw Error('Unexpected profile field');
        tx.objectStore(store).put(value, key);
      }
      await committed;
    } finally {
      db.close();
    }
  }
}

async function start() {
  const initial = await ipcRenderer.invoke('profile-start');
  if(initial) await restore(initial);
  const channel = new BroadcastChannel('tweb-portable-change');
  let closing = false;
  let timer;
  let saving = Promise.resolve();
  function save(final) {
    if(closing) return;
    closing = final;
    clearTimeout(timer);
    saving = saving.catch(() => {}).then(async() => {
      const databases = await snapshot();
      await ipcRenderer.invoke('profile-save', databases, final);
    }).catch(() => ipcRenderer.send('profile-error', final));
  }
  channel.onmessage = () => {
    clearTimeout(timer);
    timer = setTimeout(() => save(false), 750);
  };
  ipcRenderer.on('profile-finish', () => save(true));
  ipcRenderer.send('profile-ready');
}

start().catch(() => ipcRenderer.send('profile-error', 'boot'));
