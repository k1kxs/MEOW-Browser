const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// Proves the per-profile WebRTC mode reaches Chromium's own profile
// preferences, which is what the renderer and network stack read at startup.
async function run() {
  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'orbit-chromium-manifest.json'), 'utf8'));
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'chromium-webrtc-prefs-'));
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
    assert.equal(status.chromium.id, manifest.id);
    const policyOf = id => JSON.parse(fs.readFileSync(
      path.join(data, 'browser-profiles', id, 'Default', 'Preferences'), 'utf8')).webrtc.ip_handling_policy;
    const created = {};
    for (const mode of ['proxy', 'real']) {
      created[mode] = await api('save', { name: `WebRTC ${mode}`, engine: 'chromium', webrtc: mode, startUrl: 'about:blank' });
      assert.equal(created[mode].webrtc, mode);
      await api('launch', created[mode].id);
      assert.equal(policyOf(created[mode].id), mode === 'real' ? 'default' : 'disable_non_proxied_udp', mode);
      await api('stop', created[mode].id);
    }
    await assert.rejects(api('save', { name: 'Native real', engine: 'native', webrtc: 'real' }), /Orbit Engine отключает WebRTC/);
    fs.writeFileSync(path.join(data, 'result.json'), JSON.stringify({ passed: true, runtime: manifest.id,
      proxy: 'disable_non_proxied_udp', real: 'default' }, null, 2));
    console.log('PASS WebRTC modes: profile preferences carry the selected policy. Evidence:', data);
  } finally {
    await app.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
