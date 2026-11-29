const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const { chromiumIdentityEnvironment, nativeNoiseConfig, cleanNativeNoise } = require('../src/native-identity.cjs');

const screenValues = `(() => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl');
  const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    width: screen.width, height: screen.height,
    availWidth: screen.availWidth, availHeight: screen.availHeight,
    colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth,
    devicePixelRatio: window.devicePixelRatio,
    outerWidth: window.outerWidth, outerHeight: window.outerHeight,
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    screenX: window.screenX, screenY: window.screenY,
    orientation: { type: screen.orientation.type, angle: screen.orientation.angle },
    isExtended: screen.isExtended,
    vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : null,
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
    plainVendor: gl ? gl.getParameter(gl.VENDOR) : null,
  };
})()`;

const workerValues = `(() => {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl');
  const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : null,
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
  };
})()`;

async function run() {
  const stock = process.argv.includes('--stock-control');
  const noSandbox = process.argv.includes('--no-sandbox');
  const target = process.argv.find(value => value.startsWith('--executable='));
  const executablePath = stock ? require('../src/browser.cjs').findChrome() : path.resolve(target ? target.split('=')[1] : process.argv[2] || '');
  assert.ok(stock || target || process.argv[2], 'Pass the Chromium executable, --executable=<path> or --stock-control');
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-screen-'));
  const report = { stockControl: stock, sandbox: !noSandbox, executablePath, runs: [], passed: false,
    scope: 'Native Screen rect, color depth and unmasked WebGL strings; not full Octium parity',
    limitations: ['A profile describes one display; the host multi-monitor layout is not reproduced',
      'No authenticated Octium differential measurement'] };
  let frameOrigin;
  const observations = [];
  const server = require('node:http').createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/report' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
      req.on('end', () => {
        try { observations.push(JSON.parse(body)); res.end('ok'); }
        catch { res.writeHead(400); res.end(); }
      });
      return;
    }
    if (req.url === '/worker.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(`postMessage(${workerValues});`);
    }
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/frame') {
      return res.end(`<body><script>parent.postMessage({kind:'orbit-screen',data:${screenValues}},'*')</script>`);
    }
    res.end(`<body><script>(async () => {
      const frame = document.createElement('iframe');
      frame.src = ${JSON.stringify(frameOrigin)} + '/frame';
      const framed = new Promise((resolve, reject) => {
        addEventListener('message', event => {
          if (event.origin !== ${JSON.stringify(frameOrigin)} || event.data?.kind !== 'orbit-screen') return;
          resolve(event.data.data);
        });
        setTimeout(() => reject(new Error('Frame report timed out')), 10000);
      });
      document.body.append(frame);
      const worker = new Worker('/worker.js');
      const worked = new Promise((resolve, reject) => {
        worker.onmessage = event => { worker.terminate(); resolve(event.data); };
        worker.onerror = event => reject(new Error(event.message));
      });
      const top = ${screenValues};
      const frameValues = await framed;
      const workerValues = await worked;
      return fetch('/report', { method: 'POST', body: JSON.stringify({ top, frame: frameValues, worker: workerValues }) });
    })().catch(error => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(error) }) }));</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  frameOrigin = `http://localhost:${server.address().port}`;
  const observe = async screen => {
    const before = observations.length;
    const profile = fs.mkdtempSync(path.join(directory, 'profile-'));
    const env = stock ? { ...process.env }
      : chromiumIdentityEnvironment(nativeNoiseConfig(cleanNativeNoise({})), process.env, undefined,
        'Europe/Moscow', undefined, screen ?? undefined);
    const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--new-window', '--window-size=900,700'];
    if (screen && screen.scale && screen.scale !== 1) args.push(`--force-device-scale-factor=${screen.scale}`);
    if (noSandbox) args.push('--no-sandbox');
    const child = spawn(executablePath, args, { env, windowsHide: true, stdio: 'ignore' });
    const activePort = path.join(profile, 'DevToolsActivePort');
    let browser;
    try {
      const deadline = Date.now() + 30000;
      let lines = null;
      while (!lines) {
        try {
          const text = fs.readFileSync(activePort, 'utf8').trim();
          if (text) lines = text.split(/\r?\n/);
        } catch (error) {
          // Chromium writes this file under a Windows sharing lock.
          if (!['ENOENT', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        }
        if (!lines && Date.now() > deadline) throw new Error('Browser did not publish a debugging endpoint');
        if (!lines) await new Promise(resolve => setTimeout(resolve, 100));
      }
      const [port, endpoint] = lines;
      browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
      const page = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
      await page.goto(origin, { timeout: 20000 });
      const limit = Date.now() + 20000;
      while (observations.length === before && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 50));
      assert.ok(observations[before], 'Browser did not report screen values');
      assert.ok(!observations[before].error, observations[before].error);
      return observations[before];
    } finally {
      if (browser) await browser.close().catch(() => {});
      try { child.kill(); } catch {}
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  };
  try {
    const baseline = await observe(null);
    report.runs.push({ name: 'baseline', ...baseline });
    assert.ok(baseline.top.width > 0);
    assert.ok(baseline.top.renderer, 'Baseline renderer string missing');
    const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, scale: 1.25,
      webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' };
    const spoofed = await observe(screen);
    report.runs.push({ name: 'spoofed', ...spoofed });
    for (const realm of ['top', 'frame']) {
      const observed = spoofed[realm];
      assert.equal(observed.width, screen.width, realm + ' width');
      assert.equal(observed.height, screen.height, realm + ' height');
      assert.equal(observed.availWidth, screen.availWidth, realm + ' availWidth');
      assert.equal(observed.availHeight, screen.availHeight, realm + ' availHeight');
      assert.equal(observed.colorDepth, screen.colorDepth, realm + ' colorDepth');
      assert.equal(observed.pixelDepth, screen.colorDepth, realm + ' pixelDepth');
      assert.equal(observed.vendor, screen.webglVendor, realm + ' webgl vendor');
      assert.equal(observed.renderer, screen.webglRenderer, realm + ' webgl renderer');
      assert.equal(observed.devicePixelRatio, screen.scale, realm + ' devicePixelRatio');
      assert.ok(observed.outerWidth <= observed.availWidth, realm + ' window wider than reported screen');
      assert.equal(observed.orientation.type, 'landscape-primary', realm + ' orientation type');
      assert.equal(observed.orientation.angle, 0, realm + ' orientation angle');
      assert.equal(observed.isExtended, false, realm + ' isExtended');
    }
    assert.equal(spoofed.worker.vendor, screen.webglVendor, 'worker webgl vendor');
    assert.equal(spoofed.worker.renderer, screen.webglRenderer, 'worker webgl renderer');
    assert.notEqual(spoofed.top.renderer, baseline.top.renderer, 'Renderer string did not change');
    // A portrait profile must follow its declared resolution.
    const portrait = { width: 1080, height: 1920, availWidth: 1080, availHeight: 1880, colorDepth: 24,
      webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' };
    const portraitRun = await observe(portrait);
    report.runs.push({ name: 'portrait', ...portraitRun });
    assert.equal(portraitRun.top.orientation.type, 'portrait-primary', 'portrait orientation type');
    assert.equal(portraitRun.top.orientation.angle, 90, 'portrait orientation angle');
    report.passed = true;
  } catch (error) { report.error = error.message; }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, sandbox: report.sandbox, error: report.error, directory }));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
