const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function run() {
  assert.ok(process.env.ORBIT_TEST_MANAGED_DIR, 'ORBIT_TEST_MANAGED_DIR must contain the verified managed engine');
  const root = path.resolve(__dirname, '..');
  const data = createResultsDirectory(path.join(root, 'test-results/managed-desktop-'));
  fs.symlinkSync(path.resolve(process.env.ORBIT_TEST_MANAGED_DIR), path.join(data, 'engines'), 'junction');
  const env = { ...process.env, ORBIT_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await electron.launch({ args: process.env.ORBIT_EXECUTABLE ? [] : [root], executablePath: process.env.ORBIT_EXECUTABLE || undefined, env });
    const page = await app.firstWindow();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }, { channel, payload });
    await page.waitForFunction(() => document.querySelector('#managed-status').textContent.includes('158.0.1'));
    await page.click('#create');
    await page.fill('[name=name]', 'Orbit · собственное ядро');
    await page.fill('[name=startUrl]', 'https://example.com');
    await page.click('[data-tab=environment]');
    assert.equal(await page.locator('[name=nativeRuntime]').inputValue(), 'orbit-0.5.0');
    assert.equal(await page.locator('[name=canvas]').inputValue(), 'native');
    for (const key of ['canvas', 'geometry', 'webgl', 'audio']) assert.ok(await page.locator(`[name=noise-${key}]`).isChecked());
    await page.selectOption('[name=mediaMode]', 'manual');
    for (const [name, value] of [['mediaMicrophones', '2'], ['mediaCameras', '3'], ['mediaSpeakers', '4']]) await page.fill(`[name=${name}]`, value);
    await page.click('#save');
    await page.waitForSelector('#editor', { state: 'hidden' });
    let profile = (await api('list')).profiles[0];
    assert.equal(profile.nativeRuntime, 'orbit-0.5.0');
    await api('launch', profile.id);
    await api('stop', profile.id);
    profile = (await api('list')).profiles[0];
    assert.equal(profile.fingerprint.nativeRuntime, 'orbit-0.5.0');
    assert.deepEqual(profile.fingerprint.nativeNoise, { canvas: true, geometry: true, webgl: true, audio: true });
    assert.equal(profile.fingerprint.media.mode, 'manual');
    assert.deepEqual(profile.fingerprint.mediaCounts, { microphones: 2, cameras: 3, speakers: 4 });
    await page.locator('button[aria-label="Изменить профиль"]').click();
    await page.click('[data-tab=environment]');
    assert.ok(await page.locator('[name=nativeRuntime]').isDisabled());
    assert.match(await page.locator('#fingerprint-info').textContent(), /orbit-0.5.0/);
    await page.screenshot({ path: path.join(data, 'managed-editor.png') });
    await page.locator('#media-settings').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('[name=mediaMicrophones]').inputValue(), '2');
    await page.screenshot({ path: path.join(data, 'media-editor.png') });
    // Mutually exclusive policies must be resolved before submission.
    await page.selectOption('[name=canvas]', 'protected');
    assert.equal(await page.locator('[name=noise-canvas]').isChecked(), false);
    await page.click('#save');
    profile = (await api('list')).profiles[0];
    assert.equal(profile.nativeNoise.canvas, false);
    assert.deepEqual(errors, []);
    console.log('PASS managed desktop: pinned runtime, four native controls, actual launch, persisted identity, edit lock, conflicting policy resolved. Evidence:', data);
  } finally { if (app) await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
