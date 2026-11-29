const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright-core');

// Drives the "generate fingerprint" button in the editor, then proves the
// launched engine reports exactly what the button filled in.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'chromium-generate-'));
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Orbit generate fixture</title><body>page</body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env, ORBIT_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.ORBIT_EXECUTABLE || undefined;
  const app = await electron.launch({ args: executablePath ? [] : [root], executablePath, env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('#create');
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }, { channel, payload });
    const status = await api('engine-status');
    assert.equal(status.chromium.ready, true, 'Install the pinned Chromium runtime first');

    await page.click('#create');
    const profileName = 'Generated ' + Date.now();
    await page.fill('[name=name]', profileName);
    await page.fill('[name=startUrl]', origin);
    await page.selectOption('[name=engine]', 'chromium');
    await page.click('[data-tab=environment]');
    await page.click('#generate-chromium');
    await page.waitForFunction(() => document.querySelector('[name=chromium-user-agent]').value.length > 20);
    // A declared limit must replace the host number, so pick a value unlike it.
    await page.fill('[name=chromium-webgl-max-texture]', '8192');
    await page.fill('[name=chromium-webgl-max-renderbuffer]', '8192');
    await page.fill('[name=chromium-webgl-max-cube]', '4096');
    await page.waitForFunction(() => document.querySelector('[name=chromium-user-agent]').value.length > 20);
    const filled = await page.evaluate(() => ({
      width: Number(document.querySelector('[name=chromium-screen-width]').value),
      height: Number(document.querySelector('[name=chromium-screen-height]').value),
      scale: Number(document.querySelector('[name=chromium-screen-scale]').value),
      depth: Number(document.querySelector('[name=chromium-screen-depth]').value),
      vendor: document.querySelector('[name=chromium-webgl-vendor]').value,
      renderer: document.querySelector('[name=chromium-webgl-renderer]').value,
      userAgent: document.querySelector('[name=chromium-user-agent]').value,
      screenChecked: document.querySelector('[name=chromium-screen]').checked,
      fonts: document.querySelector('[name=chromium-fonts]').value.split('\n').filter(Boolean),
    }));
    assert.equal(filled.screenChecked, true, 'generation enables the screen block');
    assert.ok(filled.width >= 1280 && filled.height >= 720);
    assert.ok(filled.vendor && filled.renderer.startsWith('ANGLE ('));
    await page.click('#save');
    await page.waitForSelector('#editor', { state: 'hidden' });
    const profile = (await api('list')).profiles.find(item => item.name === profileName);
    assert.ok(profile, 'profile saved');
    await api('launch', profile.id);

    const directory = path.join(data, 'browser-profiles', profile.id);
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(path.join(directory, 'DevToolsActivePort')) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const [port, endpoint] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
    let observed;
    try {
      const tab = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
      await tab.goto(origin, { timeout: 20000 });
      observed = await tab.evaluate(async () => {
        const gl = document.createElement('canvas').getContext('webgl');
        const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
        const probe = document.createElement('canvas').getContext('2d');
        const measure = family => {
          probe.font = '72px ' + family;
          return probe.measureText('mmmmmmmmmmlli1WQ@#').width;
        };
        const generic = measure('monospace');
        const seen = name => measure('"' + name + '", monospace') !== generic;
        return {
          width: screen.width, height: screen.height, depth: screen.colorDepth,
          dpr: window.devicePixelRatio,
          maxTextureSize: gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : null,
          maxRenderbufferSize: gl ? gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) : null,
          maxCubeMapTextureSize: gl ? gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE) : null,
          vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : null,
          renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
          userAgent: navigator.userAgent,
          fonts: { arial: seen('Arial'), georgia: seen('Georgia'), verdana: seen('Verdana'),
            calibri: seen('Calibri') },
        };
      });
    } finally { await browser.close().catch(() => {}); }
    await api('stop', profile.id);

    assert.equal(observed.width, filled.width, 'screen width matches the generated value');
    assert.equal(observed.height, filled.height, 'screen height matches the generated value');
    assert.equal(observed.depth, filled.depth, 'colour depth matches');
    assert.equal(observed.dpr, filled.scale, 'scale matches');
    assert.equal(observed.vendor, filled.vendor, 'WebGL vendor matches');
    assert.equal(observed.renderer, filled.renderer, 'WebGL renderer matches');
    assert.equal(observed.userAgent, filled.userAgent, 'user agent matches');
    assert.equal(observed.maxTextureSize, 8192, 'declared texture limit applies');
    assert.equal(observed.maxRenderbufferSize, 8192, 'declared renderbuffer limit applies');
    assert.equal(observed.maxCubeMapTextureSize, 4096, 'declared cube map limit applies');
    const expectedFonts = new Set(filled.fonts);
    // Consolas, Times New Roman and Segoe UI are generic fallback targets and
    // always pass through, so the comparison uses non-generic families only.
    for (const [name, seen] of Object.entries({ arial: 'Arial', georgia: 'Georgia',
      calibri: 'Calibri', verdana: 'Verdana' })) {
      assert.equal(observed.fonts[name], expectedFonts.has(seen), `font ${seen} follows the generated set`);
    }

    fs.writeFileSync(path.join(data, 'generate-result.json'),
      JSON.stringify({ passed: true, filled, observed }, null, 2));
    console.log('PASS generated Chromium fingerprint applies end to end. Evidence:', data);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
