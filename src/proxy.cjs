const { Server } = require('proxy-chain');
const https = require('node:https');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { isIP } = require('node:net');
const { proxyUrl } = require('./config.cjs');
async function startProxy(proxy) {
  if (!proxy) return null;
  const upstreamProxyUrl = proxyUrl(proxy);
  const server = new Server({ host: '127.0.0.1', port: 0, prepareRequestFunction: () => ({ upstreamProxyUrl }) });
  // Never fall back to a direct connection when the upstream is unavailable.
  server.on('requestFailed', () => {});
  await server.listen();
  return { url: `http://127.0.0.1:${server.port}`, close: () => server.close(true) };
}
async function proxyExitIp(bridge) {
  const agent = new HttpsProxyAgent(bridge.url);
  try {
    const ip = await new Promise((resolve, reject) => {
      const req = https.get('https://api.ipify.org?format=json', { agent }, res => {
        let body = '';
        res.on('error', reject);
        res.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(new Error('Слишком большой ответ')); });
        res.on('end', () => { try { if (res.statusCode !== 200) throw new Error('Не удалось проверить IP'); resolve(JSON.parse(body).ip); } catch (e) { reject(e); } });
      });
      const timeout = setTimeout(() => req.destroy(new Error('Прокси не ответил за 15 секунд')), 15000);
      req.on('close', () => clearTimeout(timeout));
      req.on('error', reject);
    });
    if (typeof ip !== 'string' || !isIP(ip)) throw new Error('Некорректный ответ сервиса IP');
    return ip;
  } catch { throw new Error('Проверка прокси не прошла. Проверьте адрес, порт, авторизацию и доступ в интернет.'); }
  finally { agent.destroy(); }
}
async function checkProxy(proxy) {
  if (!proxy) throw new Error('Сначала настройте прокси');
  const bridge = await startProxy(proxy);
  const started = Date.now();
  try { return { ip: await proxyExitIp(bridge), latency: Date.now() - started }; }
  finally { await bridge.close(); }
}
async function resolveProxyLocation(bridge) {
  const ip = await proxyExitIp(bridge);
  try {
    const root = path.dirname(require.resolve('camoufox'));
    const { getGeolocation } = await import(pathToFileURL(path.join(root, 'geolocation.js')).href);
    let location;
    try { location = await getGeolocation(ip); }
    catch (primaryError) {
      try { location = await getGeolocation(ip, 'MaxMind GeoLite2'); }
      catch (fallbackError) { throw new AggregateError([primaryError, fallbackError], 'Оба источника GeoIP недоступны'); }
    }
    const { locale, timezone, latitude, longitude } = location;
    const [language] = Intl.getCanonicalLocales([locale.language, locale.script, locale.region].filter(Boolean).join('-'));
    if (!language || !timezone) throw new Error('GeoIP вернул неполные настройки');
    new Intl.DateTimeFormat(language, { timeZone: timezone });
    return { locale: language, timezone, latitude, longitude };
  } catch (cause) {
    throw new Error('Не удалось определить язык и часовой пояс по прокси. Проверьте GeoIP или выберите значения вручную.', { cause });
  }
}
module.exports = { startProxy, checkProxy, resolveProxyLocation };
