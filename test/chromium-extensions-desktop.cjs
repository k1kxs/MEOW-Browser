const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright-core');

// End-to-end proof that a profile's unpacked extension is loaded by the engine
// the app launches: the fixture's content script writes a DOM marker.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'chromium-extensions-'));
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ext-fixture-'));
  fs.writeFileSync(path.join(fixture, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Orbit Fixture', version: '1.0',
    content_scripts: [{ matches: ['<all_urls>'], js: ['marker.js'], run_at: 'document_start' }],
  }, null, 2));
  fs.writeFileSync(path.join(fixture, 'marker.js'), "document.documentElement.dataset.orbitExt = 'fixture';");

  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Orbit extension fixture</title><body>page</body>');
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
    await assert.rejects(api('save', { name: 'Bad extension', engine: 'chromium',
      chromiumExtensions: [path.join(fixture, 'missing')] }), /не найдена/);

    const readMarker = async id => {
      const directory = path.join(data, 'browser-profiles', id);
      const deadline = Date.now() + 20000;
      while (!fs.existsSync(path.join(directory, 'DevToolsActivePort')) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const [port, endpoint] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
      const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
      try {
        const tab = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
        await tab.goto(origin, { timeout: 20000 });
        await tab.waitForTimeout(1200);
        return await tab.evaluate(() => document.documentElement.dataset.orbitExt ?? null);
      } finally { await browser.close().catch(() => {}); }
    };

    const withExtension = await api('save', { name: 'With extension', engine: 'chromium',
      startUrl: origin, chromiumExtensions: [fixture] });
    assert.deepEqual(withExtension.chromiumExtensions, [path.resolve(fixture)]);
    await api('launch', withExtension.id);
    const marker = await readMarker(withExtension.id);
    await api('stop', withExtension.id);
    assert.equal(marker, 'fixture', 'content script of the profile extension must run');

    const withoutExtension = await api('save', { name: 'Without extension', engine: 'chromium', startUrl: origin });
    await api('launch', withoutExtension.id);
    const control = await readMarker(withoutExtension.id);
    await api('stop', withoutExtension.id);
    assert.equal(control, null, 'control profile must not run the fixture script');

    fs.writeFileSync(path.join(data, 'extensions-result.json'),
      JSON.stringify({ passed: true, fixture, marker, control }, null, 2));
    console.log('PASS profile extensions load in the launched engine. Evidence:', data);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
