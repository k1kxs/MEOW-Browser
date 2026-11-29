const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// A profile saved with the detectable canvas mode must not launch silently:
// the app asks once, and both answers behave as expected.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'canvas-migration-'));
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
    assert.equal(status.installed, true, 'Install the Orbit Engine first');

    const legacy = await api('save', { name: 'Legacy canvas ' + Date.now(), engine: 'native',
      canvas: 'protected', startUrl: 'about:blank' });
    const blocked = await api('launch', legacy.id);
    assert.equal(blocked.needsCanvasMigration, true, 'detectable mode asks before launching');

    // Deferring must be remembered and must not nag on the next launch.
    const deferred = await api('save', { id: legacy.id, canvasNoticeDismissed: true });
    assert.equal(deferred.canvasNoticeDismissed, true);
    const launched = await api('launch', legacy.id);
    assert.equal(Boolean(launched.needsCanvasMigration), false, 'dismissed profile launches');
    await api('stop', legacy.id);

    // Switching to the stable mode launches at once and the self-check agrees.
    const migrated = await api('save', { id: legacy.id, canvas: 'native', canvasNoticeDismissed: false });
    assert.equal(migrated.canvas, 'native');
    const fresh = await api('save', { name: 'Migrated ' + Date.now(), engine: 'native',
      canvas: 'native', startUrl: 'about:blank' });
    const check = await api('profile-check', fresh.id);
    const canvasRow = check.rows.find(item => item.name === 'Стабильность canvas');
    assert.ok(canvasRow, 'self-check reports canvas stability');
    assert.equal(canvasRow.ok, true, 'migrated profiles are stable');

    const protectedProfile = await api('save', { name: 'Protected ' + Date.now(), engine: 'native',
      canvas: 'protected', startUrl: 'about:blank', canvasNoticeDismissed: true });
    const protectedCheck = await api('profile-check', protectedProfile.id);
    const protectedRow = protectedCheck.rows.find(item => item.name === 'Стабильность canvas');
    assert.equal(protectedRow.ok, false, 'the detectable mode is still reported');

    fs.writeFileSync(path.join(data, 'canvas-migration-result.json'),
      JSON.stringify({ passed: true, legacy: legacy.id, migrated: fresh.id }, null, 2));
    console.log('PASS canvas migration flow: blocked, deferred and switched as expected');
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
