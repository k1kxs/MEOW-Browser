const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// The self-check must also work for Orbit Engine profiles, where the declared
// values live in the Camoufox identity config rather than in Chromium fields.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'native-check-'));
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
    const profile = await api('save', { name: 'Native check ' + Date.now(), engine: 'native',
      startUrl: 'about:blank' });
    const result = await api('profile-check', profile.id);
    const canvasRow = result.rows.find(item => item.name === 'Стабильность canvas');
    assert.ok(canvasRow, 'canvas stability reported');
    assert.equal(canvasRow.ok, true, 'the default stable canvas mode must repeat identical reads');
    assert.ok(result.rows.length >= 4, 'native check compares the declared channels');
    // Every declared channel must match. Canvas stability is a known Gecko
    // limitation: the engine randomizes canvas noise on each read, so that row
    // is reported honestly instead of being asserted as equal.
    const failed = result.rows.filter(item => !item.ok);
    const unexpected = failed.filter(item => item.name !== 'Стабильность canvas');
    assert.deepEqual(unexpected, [], 'the engine must apply every declared channel');
    assert.ok(result.rows.some(item => item.name === 'Стабильность canvas'), 'canvas stability reported');
    assert.equal(result.summary.total, result.rows.length);
    const rows = Object.fromEntries(result.rows.map(item => [item.name, item]));
    assert.ok(rows['Ширина экрана'], 'screen width compared');
    assert.ok(rows['User-Agent'], 'user agent compared');
    assert.ok(rows['Часовой пояс'], 'timezone compared');
    // The random placeholder mode stays available but must be reported as
    // unstable, so the difference between the modes is visible to the user.
    const randomProfile = await api('save', { name: 'Native random canvas ' + Date.now(),
      engine: 'native', canvas: 'protected', startUrl: 'about:blank' });
    const randomResult = await api('profile-check', randomProfile.id);
    const randomCanvas = randomResult.rows.find(item => item.name === 'Стабильность canvas');
    assert.ok(randomCanvas, 'random mode reports canvas stability');
    assert.equal(randomCanvas.ok, false, 'the random placeholder mode must be reported as unstable');
    fs.writeFileSync(path.join(data, 'native-check-result.json'),
      JSON.stringify({ passed: true, rows: result.rows.map(item => item.name), summary: result.summary },
        null, 2));
    console.log('PASS native self-check reports declared channels. Rows:', result.rows.length);
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
