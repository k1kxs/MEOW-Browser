const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright-core');

// Proves that profile launch arguments reach the Chromium command line: the
// window size flag is observable from the page, unlike most switches.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'chromium-args-'));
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
    const profile = await api('save', { name: 'Launch arguments', engine: 'chromium', startUrl: 'about:blank',
      chromiumArgs: ['--window-size=1000,700'] });
    assert.deepEqual(profile.chromiumArgs, ['--window-size=1000,700']);
    await api('launch', profile.id);
    const directory = path.join(data, 'browser-profiles', profile.id);
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(path.join(directory, 'DevToolsActivePort')) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const [port, endpoint] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
    const tab = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
    await tab.goto('about:blank');
    const sizes = await tab.evaluate(() => ({ outerWidth: window.outerWidth, outerHeight: window.outerHeight,
      innerWidth: window.innerWidth, innerHeight: window.innerHeight }));
    await browser.close().catch(() => {});
    await api('stop', profile.id);
    assert.equal(sizes.outerWidth, 1000, 'profile flag must set the window width');
    assert.equal(sizes.outerHeight, 700, 'profile flag must set the window height');
    fs.writeFileSync(path.join(data, 'args-result.json'), JSON.stringify({ passed: true, sizes }, null, 2));
    console.log('PASS profile launch arguments reach Chromium. Evidence:', data);
  } finally {
    await app.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
