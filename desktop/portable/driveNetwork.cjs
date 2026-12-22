const {join} = require('node:path');
const {readFile} = require('node:fs/promises');
const {normalizeProxyConfig, toElectronProxyConfig} = require('../drive/proxy.cjs');
const {writeAtomic} = require('./profile.cjs');

module.exports = function driveNetwork(storage, onDownload) {
  const {app, session, safeStorage} = require('electron');
  const accounts = new Map();
  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if(!authInfo.isProxy || webContents) return;
    const matches = Array.from(accounts.values(), item => item.config).filter(config =>
      config?.mode === 'custom' && config.host === authInfo.host && config.port === authInfo.port && config.username);
    const first = matches[0];
    if(!first) return;
    event.preventDefault();
    // The Electron login event need not identify a session. Never guess between accounts.
    if(matches.some(item => item.username !== first.username || item.password !== first.password)) callback();
    else callback(first.username, first.password);
  });

  function forAccount(key) {
    if(typeof key !== 'string' || !/^[\da-f-]{36}$/i.test(key)) throw Error('Invalid account');
    if(accounts.has(key)) return accounts.get(key);
    if(accounts.size >= 32) throw Error('Too many accounts');
    const client = session.fromPartition('guangya-' + key, {cache: false});
    client.setDownloadPath(storage.paths.downloads);
    client.on('will-download', onDownload);
    client.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = {...details.requestHeaders};
      const origin = requestHeaders['x-drive-origin'] || requestHeaders['X-Drive-Origin'];
      if(origin) {
        requestHeaders.Origin = origin;
        delete requestHeaders['x-drive-origin'];
        delete requestHeaders['X-Drive-Origin'];
      }
      callback({requestHeaders});
    });
    const file = join(storage.login, 'Guangya', key + '.proxy');
    const network = {request, update, download, config: undefined};
    async function apply(config) {
      await client.setProxy(toElectronProxyConfig(config));
      network.config = config;
    }
    async function load() {
      let data;
      try {
        data = await readFile(file);
      } catch(error) {
        if(error.code !== 'ENOENT') throw error;
        return apply(normalizeProxyConfig());
      }
      const {result} = await safeStorage.decryptStringAsync(data);
      return apply(normalizeProxyConfig(JSON.parse(result)));
    }
    let ready = load();
    ready.catch(() => {});
    function update(input) {
      ready = ready.catch(() => {}).then(async() => {
        const next = normalizeProxyConfig(input);
        if(next.password === '••••••••') {
          const previous = network.config;
          const same = previous && ['host', 'port', 'protocol', 'username'].every(field => previous[field] === next[field]);
          if(!same) throw Error('Please re-enter the proxy password');
          next.password = previous.password;
        }
        if(network.config && JSON.stringify(network.config) === JSON.stringify(next)) return;
        const bytes = await safeStorage.encryptStringAsync(JSON.stringify(next));
        writeAtomic(file, bytes);
        await apply(next);
      });
      return ready;
    }
    async function request(url, init) {
      await ready;
      if(network.config.mode === 'direct') return fetch(url, init);
      const headers = new Headers(init?.headers);
      const origin = headers.get('origin');
      if(origin) {
        headers.delete('origin');
        headers.set('x-drive-origin', origin);
      }
      return client.fetch(typeof url === 'string' ? url : url.href, {...init, headers});
    }
    async function download(url) {
      await ready;
      client.downloadURL(url);
    }
    accounts.set(key, network);
    return network;
  }
  return {forAccount};
};
