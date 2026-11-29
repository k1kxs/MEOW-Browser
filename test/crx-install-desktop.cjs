const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright-core');
const { writeFixture } = require('./helpers/crx-fixture.cjs');

// Installs a signed CRX through the app, then proves the unpacked extension
// runs in the launched engine and that a broken archive is rejected.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'crx-install-'));
  const fixture = writeFixture({ marker: 'crx' });
  const broken = Buffer.from(fixture.buffer);
  broken[broken.length - 6] ^= 0xff;
  const brokenFile = path.join(fixture.directory, 'broken.crx');
  fs.writeFileSync(brokenFile, broken);

  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Orbit crx fixture</title><body>page</body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}/`;

  const env = { ...process.env, ORBIT_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [root], env, timeout: 30000 });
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

    await assert.rejects(api('extension-install-crx', { path: brokenFile }), /Подпись CRX недействительна/);

    const installed = await api('extension-install-crx', { path: fixture.file });
    assert.equal(installed.storeId, fixture.storeId, 'store id matches the signing key');
    assert.equal(installed.name, 'Orbit CRX Fixture');
    assert.equal(installed.version, '1.2.3');
    assert.equal(path.isAbsolute(installed.path), true);
    assert.ok(fs.existsSync(path.join(installed.path, 'manifest.json')), 'archive unpacked');

    const profile = await api('save', { name: 'CRX profile ' + Date.now(), engine: 'chromium',
      startUrl: origin, chromiumExtensions: [installed.path] });
    await api('launch', profile.id);
    const directory = path.join(data, 'browser-profiles', profile.id);
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(path.join(directory, 'DevToolsActivePort')) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const [port, endpoint] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
    let marker;
    try {
      const tab = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
      await tab.goto(origin, { timeout: 20000 });
      await tab.waitForTimeout(1500);
      marker = await tab.evaluate(() => document.documentElement.dataset.orbitExt ?? null);
    } finally { await browser.close().catch(() => {}); }
    await api('stop', profile.id);
    assert.equal(marker, 'crx', 'content script of the installed CRX ran');

    fs.writeFileSync(path.join(data, 'crx-install-result.json'),
      JSON.stringify({ passed: true, storeId: installed.storeId, path: installed.path, marker }, null, 2));
    console.log('PASS CRX install: signature verified, unpacked and running in the profile');
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
