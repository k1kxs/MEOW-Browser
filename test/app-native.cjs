const { _electron: electron } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
async function run() {
  const root = path.resolve(__dirname, '..');
  const dataDir = path.join(root, 'test-results', `app-native-${Date.now()}`);
  const env = { ...process.env, ORBIT_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
  let application;
  try {
    application = await electron.launch({ args: process.env.ORBIT_EXECUTABLE ? [] : [root], executablePath: process.env.ORBIT_EXECUTABLE || undefined, env, timeout: 30000 });
    const page = await application.firstWindow();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const api = (channel, payload) => page.evaluate(async ({channel,payload}) => {
      const result = await window.orbit.call(channel,payload); if (!result.ok) throw new Error(result.error); return result.data;
    }, {channel,payload});
    const status = await api('engine-status'); assert.equal(status.installed, true);
    await page.click('#create'); await page.fill('[name=name]', 'YouTube · Orbit Engine');
    await page.fill('[name=startUrl]', 'https://example.com'); await page.fill('[name=tags]', 'YouTube, native');
    await page.click('[data-tab=proxy]');
    await page.fill('#profile-form [name=proxyPaste]', 'socks5://test-user:pa%3Ass@[::1]:1080');
    await page.click('#parse-proxy');
    await page.waitForFunction(() => document.querySelector('[name=host]').value === '::1');
    assert.equal(await page.locator('#profile-form [name=protocol]').inputValue(), 'socks5');
    assert.equal(await page.locator('#profile-form [name=password]').inputValue(), 'pa:ss');
    assert.equal(await page.locator('#profile-form [name=proxyPaste]').inputValue(), '');
    // Exercise paste/edit without attempting to use a fictitious upstream.
    await page.locator('#profile-form [name=proxyEnabled]').uncheck();
    await page.click('[data-tab=general]');
    await page.click('#save'); await page.waitForSelector('#editor', { state: 'hidden' });
    let profile = (await api('list')).profiles[0]; assert.equal(profile.engine, 'native');
    await api('launch', profile.id);
    profile = (await api('list')).profiles[0]; assert.equal(profile.status, 'running');
    assert.ok(profile.fingerprint.hash); assert.equal(profile.identity, undefined);
    await api('stop', profile.id);
    await page.locator('button[aria-label="Изменить профиль"]').click();
    await page.click('[data-tab=environment]');
    await page.waitForSelector('#fingerprint-info');
    assert.match(await page.locator('#fingerprint-info').textContent(), /Firefox\/158/);
    await page.screenshot({ path: path.join(root, 'test-results', 'native-profile-ui.png') });
    await page.click('#cancel');
    await page.screenshot({ path: path.join(root, 'test-results', 'orbit-native-dashboard.png') });
    const encrypted = fs.readFileSync(path.join(dataDir, 'profiles.enc'));
    assert.equal(encrypted.includes(Buffer.from('Firefox')), false);
    assert.deepEqual(errors, []);
    console.log('PASS native desktop: engine status, default native profile, real engine launch/stop, persisted encrypted fingerprint, fingerprint UI.');
  } finally { if (application) await application.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
