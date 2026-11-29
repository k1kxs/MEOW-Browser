const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

// Self-contained first run: with a local engine archive, the app installs the
// pinned Chromium by itself, makes it the default engine and can copy a Gecko
// profile to Chromium without any download.
async function run() {
  const root = path.resolve(__dirname, '..');
  const data = createResultsDirectory(path.join(root, 'test-results', 'self-contained-'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'orbit-chromium-manifest.json'), 'utf8'));
  const archive = path.join(root, 'dist', manifest.id + '-win-x64.zip');
  assert.ok(fs.existsSync(archive), 'The pinned engine archive must exist in dist');
  const env = { ...process.env, ORBIT_DATA_DIR: data, ORBIT_CHROMIUM_ARCHIVE: archive };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [root], env, timeout: 30000 });
  try {
    const page = await app.firstWindow({ timeout: 120000 });
    await page.waitForSelector('#create');
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }, { channel, payload });

    // Start both profile creation paths immediately. Neither should silently
    // select system Chrome or Gecko while the bundled Chromium is unpacking.
    const [fresh] = await Promise.all([
      api('save', { name: 'Self-contained ' + Date.now(), startUrl: 'about:blank' }),
      page.keyboard.press('Control+n'),
    ]);
    await page.locator('#editor[open]').waitFor({ timeout: 180000 });
    const engineSelect = page.locator('#profile-form [name=engine]');
    assert.equal(await engineSelect.inputValue(), 'chromium');
    assert.equal(await page.locator('#engine-preparation').isHidden(), true);
    await page.click('#cancel');
    const status = await api('engine-status');
    assert.equal(status.chromium?.ready, true, 'The pinned engine installs from the local archive');

    assert.equal(fresh.engine, 'chromium', 'New profiles default to the provisioned engine');
    assert.ok(fresh.chromiumScreen, 'The default profile carries a generated identity');

    const native = await api('save', { name: 'Gecko copy source ' + Date.now(), engine: 'native', startUrl: 'about:blank' });
    const migrated = await api('profile-migrate-engine', native.id);
    assert.equal(migrated.engine, 'chromium');
    assert.match(migrated.name, /Chromium$/);
    assert.ok(migrated.chromiumScreen, 'The copy receives a fresh Chromium identity');

    fs.writeFileSync(path.join(data, 'self-contained-result.json'),
      JSON.stringify({ passed: true, engine: status.chromium.id, archive: path.basename(archive),
        defaultsTo: fresh.engine, migrated: migrated.id }, null, 2));
    console.log('PASS self-contained provisioning:', status.chromium.id, 'archive:', path.basename(archive));
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
