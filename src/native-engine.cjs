const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { readCapabilities } = require('./engine-capabilities.cjs');
const { ManagedEngine } = require('./managed-engine.cjs');
const { ORBIT_BUILD, cleanNativeNoise, nativeNoiseConfig, validateNativeConfig, validateNoiseRuntime } = require('./native-identity.cjs');
const { cleanMedia, mediaBase, applyMedia } = require('./media-devices.cjs');

const NETWORK_PREFS = Object.freeze({
  'media.peerconnection.enabled': false,
  'network.proxy.no_proxies_on': '',
  'network.proxy.allow_hijacking_localhost': true,
  'network.proxy.failover_direct': false,
  'network.proxy.socks_remote_dns': true,
  'network.trr.mode': 5,
  'network.dns.disablePrefetch': true,
  'network.prefetch-next': false,
  'network.http.speculative-parallel-limit': 0,
  'network.http.http3.enable': false,
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
  'browser.sessionstore.resume_from_crash': false,
  'browser.startup.page': 0,
});
let loading;
function startupProxyPrefs(proxy) {
  if (!proxy) return { 'network.proxy.type': 0, 'network.proxy.http': '', 'network.proxy.http_port': 0,
    'network.proxy.ssl': '', 'network.proxy.ssl_port': 0, 'network.proxy.socks': '' };
  const url = new URL(proxy.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('Неверный адрес локального шлюза');
  }
  return { 'network.proxy.type': 1, 'network.proxy.http': url.hostname, 'network.proxy.http_port': Number(url.port),
    'network.proxy.ssl': url.hostname, 'network.proxy.ssl_port': Number(url.port),
    'network.proxy.share_proxy_settings': true, 'network.proxy.socks': '',
    'network.proxy.no_proxies_on': '', 'network.proxy.allow_hijacking_localhost': true,
    'network.proxy.failover_direct': false };
}
function modules() {
  loading ||= (async () => {
    const root = path.dirname(require.resolve('camoufox'));
    const [api, pkg, utils] = await Promise.all([
      import('camoufox'), import(pathToFileURL(path.join(root, 'pkgman.js')).href),
      import(pathToFileURL(path.join(root, 'utils.js')).href),
    ]);
    return { api, pkg, utils };
  })();
  return loading;
}
function unpackConfig(env) {
  const chunks = Object.keys(env).filter(k => /^CAMOU_CONFIG_\d+$/.test(k)).sort((a, b) => +a.split('_').at(-1) - +b.split('_').at(-1));
  if (!chunks.length) throw new Error('Движок не сформировал отпечаток');
  return JSON.parse(chunks.map(k => env[k]).join(''));
}
function identitySummary(identity) {
  if (!identity) return null;
  const c = identity.config;
  return { hash: createHash('sha256').update(JSON.stringify(c)).digest('hex').slice(0, 12),
    engineVersion: identity.engineVersion, userAgent: c['navigator.userAgent'],
    width: c['screen.width'], height: c['screen.height'], cores: c['navigator.hardwareConcurrency'],
    gpu: c['webGl:renderer'], platform: c['navigator.platform'],
    canvas: identity.settings.canvas, nativeRuntime: identity.nativeRuntime || 'official',
    nativeNoise: identity.settings.nativeNoise || null, media: identity.settings.media || null,
    mediaCounts: { microphones: c['mediaDevices:micros'], cameras: c['mediaDevices:webcams'], speakers: c['mediaDevices:speakers'] },
    createdAt: identity.createdAt };
}
class NativeEngine {
  constructor(saveIdentity, managedDirectory) {
    this.saveIdentity = saveIdentity; this.installing = null;
    this.managed = new ManagedEngine(managedDirectory || path.join(process.cwd(), 'engines'));
  }
  async status() {
    const managed = await this.managed.status();
    try {
      const { pkg, api } = await modules();
      const executable = pkg.launchPath();
      const capabilities = readCapabilities(executable);
      return { installed: true, ready: capabilities.missing.length === 0, capabilities,
        version: api.installedVerStr(), executable, installing: Boolean(this.installing), managed, family: 'Gecko / Camoufox' };
    } catch { return { installed: false, installing: Boolean(this.installing), managed, family: 'Gecko / Camoufox' }; }
  }
  async install() {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      const { pkg } = await modules();
      await pkg.ensureCamoufoxInstalled();
      return this.status();
    })();
    try { return await this.installing; } finally { this.installing = null; }
  }
  async launch(profile, dataDir, proxy) {
    validateNoiseRuntime(profile.nativeRuntime || 'official', profile.engine,
      profile.canvas || 'protected', cleanNativeNoise(profile.nativeNoise));
    const { api, pkg, utils } = await modules();
    const managed = profile.nativeRuntime === ORBIT_BUILD;
    const status = managed ? await this.managed.status() : await this.status();
    if (!status.installed) throw new Error('Сначала установите Orbit Engine кнопкой в приложении');
    if (!status.ready) throw new Error(`Установленный движок не поддерживает параметры: ${status.capabilities.missing.join(', ')}`);
    if (managed) await this.managed.verify(path.dirname(status.executable));
    let identity = profile.identity;
    const version = managed ? status.version : pkg.Version.fromPath(path.dirname(status.executable)).fullString;
    if (identity && (identity.nativeRuntime || 'official') !== (managed ? ORBIT_BUILD : 'official')) {
      throw new Error('Сохранённый отпечаток относится к другой сборке движка');
    }
    if (identity && identity.engineVersion !== version) {
      throw new Error('Версия движка изменилась. Обновите отпечаток остановленного профиля перед запуском.');
    }
    const settings = { locale: profile.locale, timezone: profile.timezone, canvas: profile.canvas || 'protected', media: cleanMedia(profile.media) };
    if (settings.media.mode !== 'generated' && !status.capabilities.nativeMediaCounts) {
      throw new Error('Установленное ядро не поддерживает настройки медиаустройств');
    }
    if (managed) {
      settings.nativeNoise = cleanNativeNoise(profile.nativeNoise);
      // The stable mode relies on the Orbit canvas operation; without it the
      // profile would report the host canvas while claiming another machine.
      if (settings.canvas === 'native' && !settings.nativeNoise.canvas) {
        settings.nativeNoise = { ...settings.nativeNoise, canvas: true };
      }
    }
    const settingsChanged = !identity || JSON.stringify(identity.settings) !== JSON.stringify(settings);
    if (settingsChanged) {
      const options = await api.launchOptions({ os: 'windows', headless: false, locale: profile.locale,
        config: { ...(identity?.settings.canvas === settings.canvas ? identity.config : {}), timezone: profile.timezone },
        canvas_noise: settings.canvas === 'protected', block_webrtc: true, enable_cache: true,
        exclude_addons: ['UBO'], firefox_user_prefs: { ...NETWORK_PREFS },
        executable_path: status.executable, user_data_dir: dataDir,
      });
      let config = unpackConfig(options.env);
      const savedMedia = identity?.mediaBase || mediaBase(identity?.config || config);
      config = applyMedia(config, settings.media, savedMedia);
      if (managed) Object.assign(config, nativeNoiseConfig(settings.nativeNoise, identity?.config));
      identity = { schema: 1, engineVersion: version, ...(managed ? { nativeRuntime: ORBIT_BUILD } : {}),
        settings, config, mediaBase: savedMedia,
        prefs: options.firefoxUserPrefs, createdAt: identity?.createdAt || new Date().toISOString() };
      // Persist the identity before the engine can make its first website request.
      await this.saveIdentity(profile.id, identity);
    }
    const config = { ...identity.config };
    if (managed) validateNativeConfig(config);
    let effectiveLocation = null;
    let runtimePrefs = {};
    if (proxy && profile.autoGeo !== false) {
      // Explicit values win in the upstream launcher. Remove the saved location
      // first so the selected automatic mode can actually replace it.
      for (const key of Object.keys(config)) {
        if (key === 'timezone' || key.startsWith('locale:') || key.startsWith('geolocation:') ||
            ['navigator.language', 'navigator.languages', 'headers.Accept-Language', 'voices'].includes(key)) delete config[key];
      }
      // The launcher resolves the exit location through the same local proxy bridge.
      const geoOptions = await api.launchOptions({ os: 'windows', headless: false,
        config, geoip: true, proxy: { server: proxy.url },
        canvas_noise: settings.canvas === 'protected', block_webrtc: true,
        exclude_addons: ['UBO'], executable_path: status.executable,
      });
      Object.assign(config, unpackConfig(geoOptions.env));
      runtimePrefs = geoOptions.firefoxUserPrefs;
      effectiveLocation = { timezone: config.timezone, locale: [config['locale:language'], config['locale:region']].filter(Boolean).join('-') };
    }
    // Juggler also configures the context proxy, but only after the engine starts.
    // Set startup prefs too: restored tabs and background requests must never
    // get an initial direct-connection window before Browser.enable arrives.
    const prefs = { ...identity.prefs, ...runtimePrefs, ...NETWORK_PREFS, ...startupProxyPrefs(proxy) };
    if (managed && settings.nativeNoise.canvas) {
      // Firefox's EfficientCanvasRandomization also appends a per-session
      // deBG PNG chunk. A saved Orbit Canvas operation needs stable exports,
      // including metadata, so disable only that target for this policy.
      for (const key of ['privacy.baselineFingerprintingProtection.overrides',
        'privacy.fingerprintingProtection.overrides']) {
        prefs[key] = [prefs[key], '-EfficientCanvasRandomization'].filter(Boolean).join(',');
      }
    }
    const env = { ...process.env, ...utils.getEnvVars(config, 'win', status.executable), ...utils.getPrefEnvVars(prefs) };
    const options = { executablePath: status.executable, headless: false, env, firefoxUserPrefs: prefs,
      user_data_dir: dataDir, viewport: null, timeout: 45000,
      ...(proxy ? { proxy: { server: proxy.url, bypass: '' } } : {}),
    };
    fs.mkdirSync(dataDir, { recursive: true });
    const context = await api.Camoufox({ from_options: options, persistent_context: true });
    return { context, identity, effectiveLocation };
  }
}
module.exports = { NativeEngine, NETWORK_PREFS, identitySummary, unpackConfig, startupProxyPrefs };
