const { randomUUID } = require('node:crypto');
const { parseProxy, proxyUrl } = require('./proxy-config.cjs');

function importProxies(store, input) {
  if (typeof input?.text !== 'string' || input.text.length > 65536) throw new Error('Список прокси слишком большой');
  const lines = input.text.split(/\r?\n/);
  if (lines.length > 200) throw new Error('За один раз можно импортировать до 200 строк');
  const known = new Set(store.profiles.map(entry => proxyUrl(entry.proxy)));
  const entries = [];
  let duplicates = 0;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let proxy;
    try { proxy = parseProxy(line, input.protocol); }
    catch (error) { throw new Error(`Строка ${index + 1}. ${error.message}`); }
    const key = proxyUrl(proxy);
    if (known.has(key)) { duplicates++; continue; }
    known.add(key);
    entries.push({ id: randomUUID(), proxy });
  }
  if (entries.length + store.profiles.length > 1000) throw new Error('В каталоге помещается до 1000 прокси');
  if (entries.length) store.putAll(entries);
  return { imported: entries.length, duplicates };
}

function publicProxies(store) {
  return store.profiles.map(({ id, proxy: { protocol, host, port, username, password } }) =>
    ({ id, protocol, host, port, authenticated: Boolean(username || password) }));
}

module.exports = { importProxies, publicProxies };
