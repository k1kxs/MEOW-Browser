// A bounded installation diagnostic, invoked only by --verify-install together
// with a separate ORBIT_DATA_DIR. It never opens or changes existing profiles.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { cleanProfile, publicProfile } = require('./config.cjs');
async function verifyInstall({ app, win, store, manager }) {
  const token = randomBytes(24).toString('hex');
  let resolveReport;
  const observed = new Promise(resolve => { resolveReport = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url !== `/${token}`) { res.writeHead(404); return res.end(); }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; if (body.length > 8192) req.destroy(); });
      req.on('end', () => { try { resolveReport(JSON.parse(body)); res.end('ok'); } catch { res.writeHead(400); res.end(); } });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<title>Orbit installation diagnostic</title><script>
      fetch(location.href,{method:'POST',body:JSON.stringify({userAgent:navigator.userAgent,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,rtc:typeof RTCPeerConnection,cores:navigator.hardwareConcurrency})});
    </script>`);
  });
  const report = { schema: 1, ok: false, version: app.getVersion(), packaged: app.isPackaged, startedAt: new Date().toISOString(), checks: {} };
  const output = path.join(app.getPath('userData'), 'verify-result.json');
  let timer;
  try {
    if (store.profiles.length) throw new Error('Verification requires an empty profile store');
    const ui = await win.webContents.executeJavaScript("Boolean(window.orbit && document.querySelector('#create') && document.querySelector('#editor'))");
    if (!ui) throw new Error('Local renderer did not load');
    report.checks.renderer = true;
    const fonts = await win.webContents.executeJavaScript("document.fonts.ready.then(()=>[...document.fonts].some(f=>f.family.includes('Manrope')&&f.status==='loaded'))");
    if (!fonts) throw new Error('Bundled Manrope font did not load');
    report.checks.bundledFonts = true;
    const engine = await manager.native.status();
    let managed = false;
    if (process.env.ORBIT_VERIFY_ENGINE_ARCHIVE) {
      const result = await manager.native.managed.install(process.env.ORBIT_VERIFY_ENGINE_ARCHIVE);
      if (!result.ready) throw new Error('Managed runtime installation failed');
      report.checks.managedEngine = { id: result.id, version: result.version, ready: result.ready };
      managed = true;
    }
    report.checks.engine = { installed: engine.installed, ready: engine.ready, version: engine.version, capabilities: engine.capabilities };
    if (!managed && (!engine.installed || !engine.ready)) throw new Error('Native engine is not installed or lacks required capabilities');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const profile = cleanProfile({ name: 'Installation diagnostic', engine: 'native', locale: 'en-US', timezone: 'Europe/London',
      startUrl: `http://127.0.0.1:${server.address().port}/${token}`, autoGeo: false,
      ...(managed ? { nativeRuntime: 'orbit-0.5.0', canvas: 'native', nativeNoise: { canvas: true, geometry: true, webgl: true, audio: true } } : {}) });
    store.put(profile);
    await manager.launch(profile);
    const observation = await Promise.race([observed, new Promise((_,reject) => { timer = setTimeout(() => reject(new Error('Native page diagnostic timed out')), 60000); })]);
    if (!observation.userAgent.includes('Firefox/') || observation.timezone !== 'Europe/London' || observation.rtc !== 'undefined') throw new Error('Native identity does not match the profile');
    report.checks.nativePage = observation;
    await manager.stop(profile.id);
    report.checks.stop = manager.running.size === 0;
    const saved = store.profiles.find(p => p.id === profile.id);
    if (!saved?.identity || !publicProfile(saved).fingerprint) throw new Error('Fingerprint was not persisted');
    const storedBytes = fs.readFileSync(store.file);
    if (storedBytes.includes(Buffer.from('Firefox/'))) throw new Error('Identity storage is not encrypted');
    report.checks.encryptedIdentity = true;
    report.ok = true;
  } catch(error) { report.error = error.message; }
  finally {
    clearTimeout(timer); await manager.stopAll(); server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    app.exit(report.ok ? 0 : 1);
  }
}
module.exports = { verifyInstall };
