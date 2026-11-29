const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const { startProxy, resolveProxyLocation } = require('./proxy.cjs');
const { NativeEngine } = require('./native-engine.cjs');
const { ManagedEngine } = require('./managed-engine.cjs');
const { prepareChromiumProfile, chromiumUserDataPath } = require('./chromium-startup.cjs');
const { chromiumIdentityEnvironment, cleanNativeNoise, nativeNoiseConfig } = require('./native-identity.cjs');
const { chromiumExtensionSwitches } = require('./chromium-extensions.cjs');
const { clearStorage } = require('./storage-policy.cjs');
async function openStartPages(profile, first, configure) {
  const navigate = (page, url) => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  navigate(first, profile.startUrl || 'about:blank');
  for (const url of profile.extraStartUrls || []) {
    const page = await first.context().newPage();
    if (configure) await configure(page);
    navigate(page, url);
  }
  if (profile.extraStartUrls?.length) await first.bringToFront();
}
function findChrome() {
  const candidates = [process.env.PROFILE_BROWSER_PATH,
    path.join(process.env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe')];
  const found = candidates.find(p => p && fs.existsSync(p));
  if (!found) throw new Error('Установите Google Chrome или Microsoft Edge');
  return found;
}
class BrowserManager {
  constructor(directory, onChange, saveIdentity, onProfileClosed) {
    this.directory = directory; this.onChange = onChange; this.running = new Map();
    this.onProfileClosed = onProfileClosed;
    this.saveIdentity = saveIdentity || (() => { throw new Error('Хранилище отпечатков не подключено'); });
    const runtimeDirectory = path.join(path.dirname(directory), 'engines');
    this.native = new NativeEngine(this.saveIdentity, runtimeDirectory);
    this.chromium = new ManagedEngine(runtimeDirectory, undefined, 'chromium');
  }
  async launch(profile) {
    if (this.running.has(profile.id)) throw new Error('Профиль уже запущен');
    const entry = { starting: true, stopping: false, process: null, bridge: null, browser: null, context: null };
    entry.launchFinished = new Promise(resolve => { entry.resolveLaunch = resolve; });
    this.running.set(profile.id, entry); this.onChange();
    try {
      const dataDir = path.join(this.directory, profile.id);
      fs.mkdirSync(dataDir, { recursive: true });
      // The stop path needs these after the profile left the store view.
      entry.dataDir = dataDir;
      entry.engine = profile.engine;
      entry.storagePolicy = profile.storagePolicy;
      entry.bridge = await startProxy(profile.proxy);
      if (entry.stopping) throw new Error('Запуск отменён');
      if (profile.engine === 'native') {
        const launched = await this.native.launch(profile, dataDir, entry.bridge);
        entry.context = launched.context;
        if (entry.stopping) { await entry.context.close(); throw new Error('Запуск отменён'); }
        entry.effectiveLocation = launched.effectiveLocation;
        entry.context.once('close', () => { this.cleanup(profile.id, entry); });
        entry.starting = false; this.onChange();
        const page = entry.context.pages()[0] || await entry.context.newPage();
        await openStartPages(profile, page);
        if (this.running.get(profile.id) !== entry || entry.stopping) throw new Error('Профиль закрыт во время запуска');
        entry.launched = true;
        return { ok: true };
      }
      let executable, env, nativeTimezone = false;
      if (profile.engine === 'chromium') {
        const runtime = await this.chromium.status(profile.chromiumRuntime);
        if (!runtime.ready || runtime.id !== profile.chromiumRuntime) throw new Error('Установите закреплённую сборку Chromium');
        if (profile.chromiumDevice && !runtime.capabilities.device) throw new Error('Сборка не поддерживает настройки CPU и памяти');
        if (profile.chromiumScreen && !runtime.capabilities.screen) throw new Error('Сборка не поддерживает настройки экрана');
        if (entry.stopping) throw new Error('Запуск отменён');
        executable = runtime.executable;
        nativeTimezone = Boolean(runtime.capabilities?.timezone);
        const nativeNoise = cleanNativeNoise(profile.nativeNoise);
        const config = nativeNoiseConfig(nativeNoise, profile.identity?.config);
        let position;
        if (entry.bridge && profile.autoGeo !== false) {
          const { locale, timezone, latitude, longitude } = await resolveProxyLocation(entry.bridge);
          entry.effectiveLocation = { locale, timezone };
          if (runtime.capabilities.geolocation) position = { latitude, longitude };
          if (entry.stopping) throw new Error('Запуск отменён');
        }
        const timezone = nativeTimezone ? (entry.effectiveLocation ?? profile).timezone : undefined;
        env = chromiumIdentityEnvironment(config, process.env, profile.chromiumDevice ?? undefined, timezone, position,
          profile.chromiumScreen ?? undefined, profile.chromiumFonts ?? undefined,
          profile.chromiumMedia ?? undefined, profile.chromiumWebglLimits ?? undefined);
        if (profile.chromiumDevice) Object.assign(config, {
          'navigator.hardwareConcurrency': profile.chromiumDevice.hardwareConcurrency,
          'navigator.deviceMemory': profile.chromiumDevice.deviceMemoryGb,
        });
        if (profile.chromiumScreen) Object.assign(config, {
          'screen.width': profile.chromiumScreen.width, 'screen.height': profile.chromiumScreen.height,
          'screen.availWidth': profile.chromiumScreen.availWidth, 'screen.availHeight': profile.chromiumScreen.availHeight,
          'screen.colorDepth': profile.chromiumScreen.colorDepth,
          'webGl:vendor': profile.chromiumScreen.webglVendor, 'webGl:renderer': profile.chromiumScreen.webglRenderer,
        });        if (profile.chromiumUserAgent) Object.assign(config, { 'navigator.userAgent': profile.chromiumUserAgent });
        if (profile.chromiumMedia) Object.assign(config, {
          'mediaDevices:micros': profile.chromiumMedia.audioinput,
          'mediaDevices:webcams': profile.chromiumMedia.videoinput,
          'mediaDevices:speakers': profile.chromiumMedia.audiooutput,
        });
        const identity = { config, settings: { canvas: 'native', nativeNoise },
          nativeRuntime: runtime.id, engineVersion: runtime.version,
          createdAt: profile.identity?.createdAt || new Date().toISOString() };
        this.saveIdentity(profile.id, identity);
      } else {
        executable = findChrome();
        env = chromiumIdentityEnvironment(undefined);
      }
      const { locale, timezone } = entry.effectiveLocation ?? profile;
      prepareChromiumProfile(dataDir, locale, profile.webrtc);
      const activePort = path.join(dataDir, 'DevToolsActivePort');
      if (fs.existsSync(activePort)) fs.unlinkSync(activePort);
      const launchDirectory = await chromiumUserDataPath(dataDir);
      const args = [`--user-data-dir=${launchDirectory}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
        '--no-first-run', '--no-default-browser-check', `--lang=${locale}`, '--new-window'];
      if (profile.webrtc !== 'real') args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
      if (entry.bridge) args.push(`--proxy-server=${entry.bridge.url}`, '--proxy-bypass-list=<-loopback>', '--disable-quic');
      if (profile.chromiumUserAgent) args.push(`--user-agent=${profile.chromiumUserAgent}`);
      // Extra profile arguments come after Orbit's own switches, so a profile
      // can override them the way Octo's launch_args do.
      if (profile.chromiumArgs?.length) args.push(...profile.chromiumArgs);
      args.push(...chromiumExtensionSwitches(profile.chromiumExtensions));
      if (profile.chromiumScreen) {
        // Keep the window inside the reported screen so outerWidth cannot
        // exceed screen.width, which is a common consistency check.
        const width = Math.min(1280, Math.max(640, profile.chromiumScreen.availWidth - 120));
        const height = Math.min(800, Math.max(480, profile.chromiumScreen.availHeight - 160));
        args.push(`--window-size=${width},${height}`);
        if (profile.chromiumScreen.scale && profile.chromiumScreen.scale !== 1) {
          args.push(`--force-device-scale-factor=${profile.chromiumScreen.scale}`);
        }
      }
      args.push('about:blank');
      entry.process = spawn(executable, args, {
        env, windowsHide: false, stdio: 'ignore',
      });
      entry.processClosed = new Promise(resolve => entry.process.once('close', resolve));
      let launchError;
      entry.process.once('error', error => { launchError = error; });
      entry.process.once('exit', () => { this.cleanup(profile.id, entry); });
      // Cold starts on low-memory Windows can take over 20s before the port file appears.
      const startupTimeoutSeconds = 120;
      const deadline = Date.now() + startupTimeoutSeconds * 1000;
      let port, endpoint;
      while (!endpoint) {
        if (entry.stopping) throw new Error('Запуск отменён');
        if (launchError) throw launchError;
        if (entry.process.exitCode !== null || entry.process.signalCode !== null) throw new Error(`Браузер завершился при запуске (код ${entry.process.exitCode ?? entry.process.signalCode})`);
        try {
          const lines = fs.readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
          if (/^\d+$/.test(lines[0]) && Number(lines[0]) > 0 && Number(lines[0]) <= 65535 &&
              /^\/devtools\/browser\/[^\s]+$/.test(lines[1] || '')) [port, endpoint] = lines;
        } catch (error) {
          // Chrome creates and writes this file under a Windows sharing lock.
          // Existence does not mean it is readable or fully written yet.
          if (!['ENOENT', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        }
        if (endpoint) break;
        if (Date.now() > deadline) throw new Error(`Браузер не запустился за ${startupTimeoutSeconds} секунд`);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      entry.browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, {
        timeout: Math.max(1000, deadline - Date.now()),
      });
      if (entry.stopping) throw new Error('Запуск отменён');
      const context = entry.browser.contexts()[0];
      const configured = new WeakMap();
      const configure = page => {
        if (!configured.has(page)) configured.set(page, configurePage(page));
        return configured.get(page);
      };
      const configurePage = async page => {
        const client = await context.newCDPSession(page);
        if (!nativeTimezone) await client.send('Emulation.setTimezoneOverride', { timezoneId: timezone });
        await client.send('Emulation.setLocaleOverride', { locale });
        // CDP emulation is scoped to the debugging session; detaching resets it.
        page.once('close', () => client.detach().catch(() => {}));
      };
      context.on('page', page => configure(page).catch(() => {}));
      const pages = context.pages();
      for (const page of pages) await configure(page);
      const page = pages.find(p => p.url() === 'about:blank') || await context.newPage();
      await configure(page);
      entry.starting = false; this.onChange();
      // A website being unavailable should not terminate a successfully launched profile.
      await openStartPages(profile, page, configure);
      if (this.running.get(profile.id) !== entry || entry.stopping) throw new Error('Профиль закрыт во время запуска');
      entry.launched = true;
      return { ok: true };
    } catch (error) {
      await this.closeEntry(entry);
      await this.cleanup(profile.id, entry);
      throw error;
    } finally { entry.resolveLaunch(); }
  }
  async cleanup(id, entry) {
    if (this.running.get(id) !== entry) return;
    if (!entry.cleanupPromise) {
      entry.stopping = true;
      entry.cleanupPromise = Promise.resolve().then(async () => {
        await entry.bridge?.close().catch(() => {});
        this.running.delete(id);
        if (entry.launched) this.onProfileClosed?.(id);
        this.onChange();
      });
      this.onChange();
    }
    return entry.cleanupPromise;
  }
  async closeEntry(entry) {
    if (entry.context) await entry.context.close();
    if (entry.process) {
      const exited = () => entry.process.exitCode !== null || entry.process.signalCode !== null;
      if (!exited() && entry.browser?.isConnected()) {
        // The process can exit before replying to the debugging connection.
        // Its close event and the deadlines below govern shutdown.
        void entry.browser.newBrowserCDPSession()
          .then(client => client.send('Browser.close'))
          .catch(() => {});
      }
      const waitForClose = async timeout => {
        let timer;
        try { await Promise.race([entry.processClosed, new Promise(resolve => { timer = setTimeout(resolve, timeout); })]); }
        finally { clearTimeout(timer); }
      };
      // Chromium can spend several seconds flushing profile data on Windows.
      // Let it finish before falling back to a forced exit.
      if (!exited()) await waitForClose(20000);
      if (!exited()) {
        entry.process.kill();
        await waitForClose(5000);
      }
      if (!exited()) {
        // A killed browser process can leave renderer and utility children.
        // Terminating the whole tree keeps the profile folder free to reopen.
        await new Promise(resolve => {
          const killer = spawn('taskkill', ['/pid', String(entry.process.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore' });
          killer.once('close', resolve);
          killer.once('error', resolve);
        });
        await waitForClose(5000);
      }
      if (!exited()) throw new Error('Процесс браузера ещё завершается. Повторите остановку профиля.');
    }
    if (entry.browser) await entry.browser.close().catch(() => {});
  }
  async stop(id) {
    const entry = this.running.get(id);
    if (!entry) return;
    if (entry.stopPromise) return entry.stopPromise;
    if (entry.cleanupPromise) return entry.cleanupPromise;
    entry.stopping = true;
    entry.stopPromise = entry.launchFinished.then(async () => {
      await this.closeEntry(entry);
      // Storage is cleared only after the engine has exited.
      if (entry.storagePolicy) clearStorage(entry.dataDir, entry.storagePolicy, entry.engine);
      await this.cleanup(id, entry);
    });
    this.onChange();
    try { await entry.stopPromise; }
    finally {
      entry.stopPromise = null;
      if (this.running.get(id) === entry) this.onChange();
    }
  }
  status(id) {
    const entry = this.running.get(id);
    if (!entry) return 'stopped';
    if (entry.stopPromise || entry.cleanupPromise) return 'stopping';
    if (entry.stopping) return 'close-failed';
    return entry.starting ? 'starting' : 'running';
  }
  async stopAll() {
    const results = await Promise.allSettled([...this.running.keys()].map(id => this.stop(id)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}
module.exports = { BrowserManager, findChrome };
