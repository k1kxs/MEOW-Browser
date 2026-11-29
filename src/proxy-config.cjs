const { isIP } = require('node:net');
const PROTOCOLS = new Set(['http', 'https', 'socks5']);
function normalizeProxy(input, previous) {
  if (!input || typeof input !== 'object') throw new Error('Некорректные настройки прокси');
  const protocol = String(input.protocol || '').toLowerCase();
  if (!PROTOCOLS.has(protocol)) throw new Error('Поддерживаются HTTP, HTTPS и SOCKS5');
  let host = String(input.host || '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1,-1);
  if (!host || host.length > 253 || (!isIP(host) && !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host))) {
    throw new Error('Укажите домен, IPv4 или IPv6 прокси без протокола и пути');
  }
  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Порт: от 1 до 65535');
  const username = String(input.username || '');
  const sameAccount = previous && previous.protocol === protocol && previous.port === port
    && previous.host.toLowerCase() === host.toLowerCase() && previous.username === username;
  const savedPassword = sameAccount ? previous.password : '';
  const password = input.password === undefined ? savedPassword || '' : String(input.password);
  if (username.length > 2048 || password.length > 2048 || /[\r\n\0]/.test(username + password)) throw new Error('Некорректные данные авторизации прокси');
  return { protocol, host, port, username, password };
}
function proxyUrl(proxy) {
  if (!proxy) return null;
  const host = isIP(proxy.host) === 6 ? `[${proxy.host}]` : proxy.host;
  const url = new URL(`${proxy.protocol}://${host}:${proxy.port}`);
  url.username = proxy.username; url.password = proxy.password;
  return url.href;
}
function parseProxy(value, defaultProtocol = 'http') {
  const text = String(value || '').trim();
  if (!text || text.length > 8192 || /[\r\n\0]/.test(text)) throw new Error('Вставьте одну строку прокси');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (!hasScheme && !text.includes('@')) {
    const match = text.match(/^(\[[^\]]+\]|[^:]+):(\d+)(?::([^:]*):(.*))?$/);
    if (!match) throw new Error('Формат: host:port, host:port:login:password или protocol://login:password@host:port');
    return normalizeProxy({ protocol: defaultProtocol, host: match[1], port: match[2], username: match[3] || '', password: match[4] || '' });
  }
  let url;
  try { url = new URL(hasScheme ? text : `${defaultProtocol}://${text}`); }
  catch { throw new Error('Не удалось распознать строку прокси'); }
  if (!['http:','https:','socks5:'].includes(url.protocol) || !['','/'].includes(url.pathname) || url.search || url.hash) throw new Error('Недопустимый протокол или путь в строке прокси');
  const authority = (hasScheme ? text.slice(text.indexOf('://')+3) : text).replace(/\/$/, '');
  const endpoint = authority.slice(authority.lastIndexOf('@')+1);
  const port = endpoint.match(/:(\d+)$/)?.[1];
  if (!port) throw new Error('Укажите порт прокси');
  let username, password;
  try { username = decodeURIComponent(url.username); password = decodeURIComponent(url.password); }
  catch { throw new Error('Некорректное кодирование логина или пароля'); }
  return normalizeProxy({ protocol: url.protocol.slice(0,-1), host: url.hostname, port, username, password });
}
module.exports = { normalizeProxy, parseProxy, proxyUrl };
