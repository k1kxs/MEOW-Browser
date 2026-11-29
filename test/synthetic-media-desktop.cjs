const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// The packaged app must synthesize declared cameras: the built-in self-check
// reports them as matching instead of "ограничено системой".
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'synthetic-media-'));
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
    const profile = await api('save', { name: 'Synthetic cameras ' + Date.now(), engine: 'chromium',
      startUrl: 'about:blank', ...generated,
      chromiumMedia: { videoinput: 2, audioinput: 2 } });
    const check = await api('profile-check', profile.id);
    const cameras = check.rows.find(row => row.name === 'Камеры');
    assert.ok(cameras, 'cameras row present');
    assert.equal(cameras.actual, 2, 'declared cameras are synthesized');
    assert.equal(cameras.ok, true);
    assert.equal(Boolean(cameras.clamped), false, 'synthesis leaves nothing clamped');
    const microphones = check.rows.find(row => row.name === 'Микрофоны');
    assert.ok(microphones, 'microphones row present');
    assert.equal(microphones.actual, 2, 'declared microphones are synthesized');
    assert.equal(microphones.ok, true);
    assert.equal(Boolean(microphones.clamped), false, 'audio synthesis leaves nothing clamped');
    fs.writeFileSync(path.join(data, 'synthetic-media-result.json'),
      JSON.stringify({ passed: true, cameras, microphones }, null, 2));
    console.log('PASS packaged app synthesizes declared cameras:', JSON.stringify(cameras));
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
