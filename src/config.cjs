const { randomUUID } = require('node:crypto');
const { normalizeProxy, proxyUrl } = require('./proxy-config.cjs');
const { identitySummary } = require('./native-engine.cjs');
const { cleanNativeNoise, validateNoiseRuntime, cleanChromiumDevice, cleanChromiumScreen,
  cleanChromiumFonts, cleanChromiumMedia, cleanChromiumWebglLimits } = require('./native-identity.cjs');
const { cleanChromiumUserAgent } = require('./chromium-user-agent.cjs');
const { cleanChromiumArgs } = require('./chromium-args.cjs');
const { cleanChromiumExtensions } = require('./chromium-extensions.cjs');
const { cleanStoragePolicy } = require('./storage-policy.cjs');
const { cleanMedia } = require('./media-devices.cjs');
function cleanProfile(input, previous, chromiumManifest) {
  if (!input || typeof input !== 'object') throw new Error('Некорректный профиль');
  const { name: rawName = previous?.name, locale: rawLocale = previous?.locale,
    timezone: rawTimezone = previous?.timezone, tags = previous?.tags, notes = previous?.notes } = input;
  const name = String(rawName || '').trim().slice(0, 100);
  if (!name) throw new Error('Укажите название профиля');
  let locale;
  try { [locale] = Intl.getCanonicalLocales(String(rawLocale || 'ru-RU').trim()); }
  catch { throw new Error('Неверный язык'); }
  const timezone = String(rawTimezone || 'Europe/Moscow');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new Error('Неверный часовой пояс'); }
  const extra = input.extraStartUrls ?? previous?.extraStartUrls ?? [];
  if (!Array.isArray(extra) || extra.some(url => typeof url !== 'string')) throw new Error('Стартовые адреса должны быть строками');
  const fromEditor = typeof input.startPageText === 'string';
  const lines = fromEditor ? input.startPageText.split(/\r?\n/) : [input.startUrl ?? previous?.startUrl ?? '', ...extra];
  const pages = [];
  for (const [index, line] of lines.entries()) {
    if ((fromEditor || index > 0) && !String(line).trim()) continue;
    try {
      pages.push(normalizeUrl(line));
    } catch {
      const error = new Error(`Строка ${index + 1}: укажите HTTP/HTTPS-адрес без логина и пароля или about:blank.`);
      error.startPageLine = index + 1;
      throw error;
    }
  }
  const [startUrl = 'about:blank', ...extraStartUrls] = pages;
  const engine = String(input.engine || previous?.engine || (previous ? 'chrome' : 'native'));
  if (!['native', 'chrome', 'chromium'].includes(engine)) throw new Error('Неизвестный движок');
  if (previous && engine !== (previous.engine || 'chrome')) throw new Error('Создайте отдельный профиль для другого движка: форматы сессий несовместимы');
  const webrtc = String(input.webrtc ?? previous?.webrtc ?? 'proxy');
  if (!['proxy', 'real'].includes(webrtc)) throw new Error('Неверный режим WebRTC');
  if (webrtc === 'real' && engine === 'native') throw new Error('Режим WebRTC «как в обычном браузере» доступен в Chrome и Orbit Chromium; Orbit Engine отключает WebRTC');
  // The stable Orbit canvas operation is the default: the Camoufox random
  // placeholder regenerates pixels on every read and is detectable that way.
  const canvas = engine === 'chromium' ? 'native' : String(input.canvas || previous?.canvas || 'native');
  if (!['protected', 'native'].includes(canvas)) throw new Error('Неверная политика Canvas');
  const nativeRuntime = input.nativeRuntime || previous?.nativeRuntime || 'official';
  if (previous && nativeRuntime !== (previous.nativeRuntime || 'official')) throw new Error('Создайте отдельный профиль для собственной сборки движка');
  // One-time acknowledgement for profiles created with the detectable canvas mode.
  const canvasNoticeDismissed = input.canvasNoticeDismissed === undefined
    ? Boolean(previous?.canvasNoticeDismissed) : Boolean(input.canvasNoticeDismissed);
  const nativeNoise = cleanNativeNoise(input.nativeNoise, previous?.nativeNoise);
  validateNoiseRuntime(nativeRuntime, engine, canvas, nativeNoise);
  const media = cleanMedia(input.media, previous?.media);
  if (engine !== 'native' && media.mode !== 'generated') throw new Error('Настройки медиаустройств доступны в Orbit Engine');
  let proxy = input.proxy === undefined ? previous?.proxy ?? null : null;
  if (input.proxy !== undefined && input.proxy !== null) proxy = normalizeProxy(input.proxy, previous?.proxy);
  let chromium = {};
  if (engine === 'chromium') {
    const chromiumRuntime = previous?.chromiumRuntime || chromiumManifest?.id;
    if (!chromiumRuntime || chromiumRuntime !== chromiumManifest?.id) throw new Error('Проверенная сборка Chromium недоступна');
    const chromiumDevice = cleanChromiumDevice(input.chromiumDevice === undefined ? previous?.chromiumDevice : input.chromiumDevice);
    if (chromiumDevice && !chromiumManifest.devicePatchSha256) throw new Error('Эта сборка Chromium не поддерживает настройки CPU и памяти');
    const chromiumScreen = cleanChromiumScreen(input.chromiumScreen === undefined ? previous?.chromiumScreen : input.chromiumScreen);
    if (chromiumScreen && !chromiumManifest.screenPatchSha256) throw new Error('Эта сборка Chromium не поддерживает настройки экрана');
    // The UA major version must match the pinned engine so userAgentData agrees.
    const chromiumUserAgent = cleanChromiumUserAgent(
      input.chromiumUserAgent === undefined ? previous?.chromiumUserAgent : input.chromiumUserAgent,
      Number(String(chromiumManifest.version).split('.')[0]));
    const chromiumFonts = cleanChromiumFonts(
      input.chromiumFonts === undefined ? previous?.chromiumFonts : input.chromiumFonts);
    if (chromiumFonts && !chromiumManifest.fontsPatchSha256) {
      throw new Error('Эта сборка Chromium не поддерживает набор шрифтов');
    }
    const chromiumMedia = cleanChromiumMedia(
      input.chromiumMedia === undefined ? previous?.chromiumMedia : input.chromiumMedia);
    if (chromiumMedia && !chromiumManifest.mediaPatchSha256) {
      throw new Error('Эта сборка Chromium не поддерживает ограничение медиаустройств');
    }
    const chromiumArgs = cleanChromiumArgs(
      input.chromiumArgs === undefined ? previous?.chromiumArgs : input.chromiumArgs);
    const chromiumWebglLimits = cleanChromiumWebglLimits(
      input.chromiumWebglLimits === undefined ? previous?.chromiumWebglLimits : input.chromiumWebglLimits);
    if (chromiumWebglLimits && !chromiumManifest.webglLimitsPatchSha256) {
      throw new Error('Эта сборка Chromium не поддерживает переопределение лимитов WebGL');
    }
    const chromiumExtensions = cleanChromiumExtensions(
      input.chromiumExtensions === undefined ? previous?.chromiumExtensions : input.chromiumExtensions);
    chromium = { chromiumRuntime, chromiumDevice, chromiumScreen, chromiumUserAgent, chromiumFonts, chromiumMedia,
      chromiumArgs, chromiumExtensions, chromiumWebglLimits };
  }
  const storagePolicy = cleanStoragePolicy(
    input.storagePolicy === undefined ? previous?.storagePolicy : input.storagePolicy);
  return { id: previous?.id || randomUUID(), name, locale, timezone, startUrl, extraStartUrls, proxy, engine, canvas,
    canvasNoticeDismissed,
    nativeRuntime, nativeNoise, media, webrtc, storagePolicy, ...chromium,
    autoGeo: input.autoGeo === undefined ? previous?.autoGeo !== false : input.autoGeo === true,
    ...(previous?.identity ? { identity: previous.identity } : {}),
    ...(previous?.tasks ? { tasks: previous.tasks } : {}),
    tags: String(tags || '').slice(0, 300), notes: String(notes || '').slice(0, 4000),
    ...(previous?.lastStartedAt ? {lastStartedAt: previous.lastStartedAt} : {}),
    ...(previous?.launchHistory ? {launchHistory: previous.launchHistory} : {}),
    ...(previous?.closeHistory ? {closeHistory: previous.closeHistory} : {}),
    createdAt: previous?.createdAt || new Date().toISOString() };
}
function cloneProfile(profile) {
  const suffix = ' (копия)';
  const copy = structuredClone(profile);
  delete copy.lastStartedAt;
  delete copy.launchHistory;
  delete copy.closeHistory;
  return {
    ...copy,
    id: randomUUID(),
    name: profile.name.slice(0, 100 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + suffix,
    notes: '',
    tasks: [],
    createdAt: new Date().toISOString(),
  };
}
function normalizeUrl(value) {
  value = String(value).trim();
  if (!value || value === 'about:blank') return 'about:blank';
  const url = new URL(String(value).includes('://') ? value : `https://${value}`);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Разрешены HTTP/HTTPS ссылки без пароля');
  return url.href;
}
function recentTimes(history, now = Date.now()) {
  const oldest = now - 30 * 86400000;
  return history.filter(at => Date.parse(at) >= oldest);
}
function recentLaunches(profile, now) {
  return recentTimes(profile.launchHistory ?? [profile.lastStartedAt], now);
}
function publicProfile(p) {
  const { launchHistory, closeHistory, ...fields } = p;
  return { ...fields, identity: undefined, fingerprint: identitySummary(p.identity), engine: p.engine || 'chrome',
    proxy: p.proxy ? { ...p.proxy, password: undefined, hasPassword: Boolean(p.proxy.password) } : null };
}
module.exports = { cleanProfile, cloneProfile, normalizeUrl, proxyUrl, publicProfile, recentLaunches, recentTimes };
