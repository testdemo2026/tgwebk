const VALID_MODES = new Set(['direct', 'system', 'custom']);
const VALID_PROTOCOLS = new Set(['http', 'https', 'socks5']);

function sanitizeHost(raw) {
  if(typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if(!trimmed || /[\s/@?#\\;,]/.test(trimmed)) return '';
  return trimmed;
}

function normalizeProxyConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = VALID_MODES.has(src.proxyMode) ? src.proxyMode :
    VALID_MODES.has(src.mode) ? src.mode : 'direct';
  const protocol = VALID_PROTOCOLS.has(src.proxyProtocol) ? src.proxyProtocol :
    VALID_PROTOCOLS.has(src.protocol) ? src.protocol : 'http';
  const host = sanitizeHost(src.proxyHost ?? src.host);
  const portNum = Number(src.proxyPort ?? src.port);
  const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 0;
  const username = typeof (src.proxyUsername ?? src.username) === 'string' ?
    String(src.proxyUsername ?? src.username).trim() : '';
  const password = typeof (src.proxyPassword ?? src.password) === 'string' ?
    String(src.proxyPassword ?? src.password) : '';
  return {mode, protocol, host, port, username, password};
}

function toElectronProxyConfig(raw) {
  const cfg = normalizeProxyConfig(raw);
  if(cfg.mode === 'system') return {mode: 'system'};
  if(cfg.mode === 'custom' && cfg.host && cfg.port > 0) {
    const scheme = cfg.protocol === 'socks5' ? 'socks5' : cfg.protocol === 'https' ? 'https' : 'http';
    return {
      mode: 'fixed_servers',
      proxyRules: `${scheme}://${cfg.host}:${cfg.port}`
    };
  }
  return {mode: 'direct'};
}

module.exports = {normalizeProxyConfig, toElectronProxyConfig};
