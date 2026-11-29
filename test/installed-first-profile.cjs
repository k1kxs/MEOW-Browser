// Run against an installed MEOW Browser.exe. The fixture uses a new catalog and
// opens the editor immediately, while the bundled engine may still be preparing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { launchPortable, serveLocalPage, attachProfile, pagesOn, engineProcesses } = require('./helpers/portable-kit.cjs');

async function run() {
  const { values } = parseArgs({ options: { exe: { type: 'string' }, report: { type: 'string' } } });
  assert.ok(values.exe && values.report, 'Use --exe <installed EXE> --report <new JSON report>');
  const executable = fs.realpathSync(values.exe);
  assert.equal(path.basename(executable), 'MEOW Browser.exe');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meow-first-profile-'));
  const local = await serveLocalPage();
  const runs = [];
  let session;
  let profileId;
  try {
    for (let number = 1; number <= 2; number++) {
      session = await launchPortable({ executable, dataDir, timeout: 180000 });
      const { page } = session;
      page.setDefaultTimeout(180000);
      if (number === 1) {
        await page.click('#create');
        await page.locator('#editor[open]').waitFor();
        await page.fill('#profile-form [name=name]', 'Offline install check');
        await page.fill('#profile-form [name=startUrl]', local.origin);
        await page.click('#save');
      }
      const row = page.locator('#rows tr').filter({ hasText: 'Offline install check' });
      await row.waitFor();
      assert.equal(await row.count(), 1);
      const id = await row.getAttribute('data-id');
      if (number === 1) profileId = id;
      assert.equal(id, profileId);
      const profile = (await session.api('list')).profiles.find(item => item.id === id);
      assert.equal(profile.engine, 'chromium', 'The default profile must use the bundled engine');
      console.log('Launching default profile', number, profile.engine);
      await row.locator('[data-action=launch]').click();
      await row.locator('[data-action=stop]:enabled').waitFor();
      const browser = await attachProfile(dataDir, id, 180000);
      try {
        const pages = await pagesOn(browser);
        const target = pages.find(p => p.url().startsWith(local.origin)) || pages[0];
        assert.ok(target, 'Chromium should have opened a tab');
        await target.waitForURL(local.origin, { timeout: 120000 });
        assert.equal(await target.title(), 'Orbit local check');
        if (number === 1) await target.evaluate(() => localStorage.setItem('install-check', 'saved'));
        else assert.equal(await target.evaluate(() => localStorage.getItem('install-check')), 'saved');
        const processes = engineProcesses(path.join(dataDir, 'engines'));
        assert.ok(processes.length, 'The engine must run from the provisioned data directory');
        runs.push({ number, profileId: id, engine: profile.engine, page: await target.title(),
          installedBinary: processes[0].ExecutablePath });
      } finally {
        await browser.close();
      }
      await row.locator('[data-action=stop]').click();
      await row.locator('[data-action=launch]').waitFor();
      await session.close();
      session = null;
    }
    fs.writeFileSync(values.report, JSON.stringify({ passed: true, executable, runs }, null, 2));
    console.log('PASS installed first profile: default engine, offline page, persistent restart');
  } finally {
    try { if (session) await session.close(); } finally { await local.close(); }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
