const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// Launches the app, creates a generated Chromium profile, runs the built-in
// self-check and expects every compared channel to match.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'profile-check-'));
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
    const generated = await api('generate-chromium-identity');
    const profile = await api('save', { name: 'Checked ' + Date.now(), engine: 'chromium',
      startUrl: 'about:blank', ...generated, chromiumWebglLimits: { maxTextureSize: 8192,
        maxRenderbufferSize: 8192, maxCubeMapTextureSize: 4096 } });
    const result = await api('profile-check', profile.id);
    assert.ok(result.rows.length >= 20, 'check compares every declared channel');
    const failed = result.rows.filter(item => !item.ok);
    assert.deepEqual(failed, [], 'the platform must apply every declared channel');
    assert.equal(result.summary.passed, true);
    const observed = result.observed;
    assert.equal(observed.webgl.maxTextureSize, 8192, 'declared limit observed');
    assert.equal(observed.screen.devicePixelRatio, generated.chromiumScreen.scale);
    assert.equal(observed.userAgent, generated.chromiumUserAgent);
    assert.equal(observed.media.audioinput, 1);
    fs.writeFileSync(path.join(data, 'profile-check-result.json'),
      JSON.stringify({ passed: true, rows: result.rows.length, summary: result.summary }, null, 2));
    console.log('PASS profile self-check reports every channel. Rows:', result.rows.length);
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
