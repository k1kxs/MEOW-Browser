// End-to-end acceptance for the shipped portable kit.
// Runs the real portable executable from the release ZIP, in a folder whose
// path contains spaces and Cyrillic, with fresh application data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { kitInputs, extractKit } = require('./helpers/kit-input.cjs');
const { exportSettings } = require('../src/profile-transfer.cjs');
const { launchPortable, serveLocalPage, attachProfile, pagesOn, engineProcesses, junctionFor } = require('./helpers/portable-kit.cjs');

const ROOT = path.resolve(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'orbit-chromium-manifest.json'), 'utf8'));
const { runRoot, kit: kitZip } = kitInputs(ROOT, version, 'kit-e2e');
const report = { version, engine: manifest.id, startedAt: new Date().toISOString(), scenarios: [], evidence: {} };

function freshData(name) {
  const directory = path.join(runRoot, name);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

async function waitFor(label, probe, { timeout = 300000, interval = 500 } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  throw new Error(`${label}: timeout, last state ${JSON.stringify(last)}`);
}

async function waitEngine(session, { expectReady = true } = {}) {
  if (!expectReady) return session.api('engine-status');
  return waitFor('engine ready', async () => {
    const status = await session.api('engine-status');
    return status.chromium?.ready ? status : null;
  });
}

async function waitProfileStatus(session, id, wanted) {
  return waitFor(`profile ${wanted}`, async () => {
    const data = await session.api('list');
    const profile = data.profiles.find(entry => entry.id === id);
    return profile && profile.status === wanted ? profile : null;
  });
}

async function pageEvidence(dataDir, profileId, origin, expectedTitle) {
  const browser = await attachProfile(dataDir, profileId);
  try {
    const page = await waitFor('local page target', async () => {
      const pages = await pagesOn(browser);
      return pages.find(candidate => candidate.url().startsWith(origin)) || null;
    });
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    const title = await page.title();
    const marker = await page.textContent('#marker').catch(() => null);
    assert.equal(title, expectedTitle, 'local page title');
    assert.equal(marker, 'LOCAL-PAGE-OK', 'local page body');
    return { url: page.url(), title, marker };
  } finally { await browser.close().catch(() => {}); }
}

async function scenario(name, body) {
  const started = Date.now();
  try {
    const details = await body();
    report.scenarios.push({ name, status: 'PASS', ms: Date.now() - started, details });
    console.log('PASS', name);
    return details;
  } catch (error) {
    report.scenarios.push({ name, status: 'FAIL', ms: Date.now() - started, error: error.message });
    console.error('FAIL', name, '-', error.message);
    throw error;
  }
}

async function main() {
  fs.rmSync(runRoot, { recursive: true, force: true });
  fs.mkdirSync(runRoot, { recursive: true });
  const kitDir = path.join(runRoot, 'Комплект ' + version + ' (пробел)');
  report.artifact = await extractKit(kitZip, kitDir, version);
  const executable = path.join(kitDir, 'MEOW Browser.exe');
  assert.ok(fs.existsSync(executable), 'portable executable exists');
  const local = await serveLocalPage();
  const kitEngineArchive = path.join(kitDir, 'engines', path.basename(manifest.id) + '-win-x64.zip');
  assert.ok(fs.existsSync(kitEngineArchive), 'kit ships the pinned engine archive');

  let session = null;
  try {
    const dataA = freshData('Данные первый запуск');
    const first = await scenario('первый запуск из ZIP: установка движка, профиль, локальная страница', async () => {
      session = await launchPortable({ executable, dataDir: dataA });
      const installed = await waitEngine(session);
      assert.equal(installed.chromium.id, manifest.id, 'installed engine id matches the pinned manifest');
      assert.equal(installed.chromium.localArchive, path.basename(kitEngineArchive));
      const engineDir = path.join(dataA, 'engines', manifest.id);
      assert.ok(fs.existsSync(engineDir), 'engine extracted into the application data directory');
      const statusText = await session.page.textContent('#chromium-status');
      assert.match(statusText, new RegExp(manifest.version.replace(/\./g, '\\.')) , 'menu shows the installed engine');

      // Wait until the menu reflects the installed engine so the default engine
      // selection is stable before the editor opens.
      await session.page.waitForFunction(expected => {
        const text = document.querySelector('#chromium-status')?.textContent || '';
        // Only the ready label starts with "Chromium ·"; the provisioning hint
        // also mentions the version, so it must not satisfy the wait.
        return text.startsWith('Chromium · ') && text.includes(expected);
      }, manifest.version, { timeout: 120000 });
      await session.page.click('#create');
      await session.page.fill('input[name="name"]', 'Локальная проверка');
      await session.page.fill('textarea[name="startUrl"]', local.origin);
      // The explicit user step that produces a fingerprint in the editor.
      await session.page.click('[data-tab="environment"]');
      await session.page.click('#generate-chromium');
      await session.page.waitForFunction(() => document.querySelector('#chromium-identity-info')?.textContent?.trim(), null, { timeout: 15000 });
      await session.page.click('[data-tab="general"]');
      await session.page.click('#save');
      await session.page.waitForSelector('tr[data-id]');
      const created = await waitFor('profile row', async () => {
        const data = await session.api('list');
        return data.profiles.find(profile => profile.name === 'Локальная проверка') || null;
      });
      assert.equal(created.engine, 'chromium', 'new profile uses the provisioned engine');
      assert.ok(created.chromiumScreen, 'new profile has a generated identity');

      await session.page.click(`tr[data-id="${created.id}"] button[data-action="launch"]`);
      await waitProfileStatus(session, created.id, 'running');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const processes = engineProcesses(path.join(dataA, 'engines'));
      assert.ok(processes.length > 0, 'a managed engine process is running from the application data directory');
      const page = await pageEvidence(dataA, created.id, local.origin, 'Orbit local check');
      report.evidence.engineProcess = processes[0];
      report.evidence.firstPage = page;
      report.evidence.junction = junctionFor(path.join(dataA, 'browser-profiles', created.id));

      await session.page.click(`tr[data-id="${created.id}"] button[data-action="stop"]`);
      await waitProfileStatus(session, created.id, 'stopped');
      const stored = (await session.api('list')).profiles.find(profile => profile.id === created.id);
      await session.close();
      session = null;
      return { engineId: installed.chromium.id, provisioning: installed.chromium.provisioning,
        profileId: created.id, engineProcess: processes[0], page };
    });
    assert.equal(first.engineId, manifest.id);

    await scenario('повторный запуск: движок и профиль доступны без переустановки', async () => {
      const previousEngine = fs.statSync(path.join(dataA, 'engines', manifest.id)).mtimeMs;
      session = await launchPortable({ executable, dataDir: dataA });
      const status = await session.api('engine-status');
      assert.equal(status.chromium.ready, true);
      assert.equal(status.chromium.provisioning.status, 'ready', 'no reinstall on the second run');
      assert.ok(status.chromium.provisioning.status !== 'installed');
      const unchanged = fs.statSync(path.join(dataA, 'engines', manifest.id)).mtimeMs;
      assert.equal(unchanged, previousEngine, 'engine directory is not rewritten');

      const data = await session.api('list');
      const profile = data.profiles.find(entry => entry.name === 'Локальная проверка');
      assert.ok(profile, 'the profile survives a restart');
      assert.equal(profile.id, report.evidence.firstPage ? data.profiles[0].id : profile.id);
      await session.page.click(`tr[data-id="${profile.id}"] button[data-action="launch"]`);
      await waitProfileStatus(session, profile.id, 'running');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const page = await pageEvidence(dataA, profile.id, local.origin, 'Orbit local check');
      report.evidence.secondPage = page;
      await session.page.click(`tr[data-id="${profile.id}"] button[data-action="stop"]`);
      await waitProfileStatus(session, profile.id, 'stopped');
      await session.close();
      session = null;
      return { profileId: profile.id, page };
    });

    const sharedFile = path.join(runRoot, 'общий-файл.orbit');
    fs.writeFileSync(sharedFile, exportSettings([{ name: 'Импортированный профиль', engine: 'chrome', startUrl: 'about:blank' }]), 'utf8');

    const dataC = freshData('Данные импорт env');
    await scenario('автоимпорт через ORBIT_IMPORT_SETTINGS: импорт и пропуск повтора', async () => {
      session = await launchPortable({ executable, dataDir: dataC,
        env: { ORBIT_IMPORT_SETTINGS: sharedFile, ORBIT_IMPORT_QUIET: '1' } });
      await waitEngine(session);
      const imported = await session.api('startup-import-status');
      assert.equal(imported.status, 'imported');
      assert.equal(imported.imported, 1);
      let data = await session.api('list');
      assert.equal(data.profiles.length, 1);
      assert.equal(data.profiles[0].name, 'Импортированный профиль');
      await session.close();
      session = null;

      session = await launchPortable({ executable, dataDir: dataC,
        env: { ORBIT_IMPORT_SETTINGS: sharedFile, ORBIT_IMPORT_QUIET: '1' } });
      const repeated = await session.api('startup-import-status');
      assert.equal(repeated.status, 'skipped', 'the same file is not processed twice');
      data = await session.api('list');
      assert.equal(data.profiles.length, 1, 'no duplicate profile is created');
      await session.close();
      session = null;
      return { first: imported, second: repeated };
    });

    const dataD = freshData('Данные импорт cli');
    await scenario('автоимпорт через --import-settings', async () => {
      session = await launchPortable({ executable, dataDir: dataD,
        env: { ORBIT_IMPORT_QUIET: '1' }, args: ['--import-settings=' + sharedFile] });
      await waitEngine(session);
      const imported = await session.api('startup-import-status');
      assert.equal(imported.status, 'imported');
      const data = await session.api('list');
      assert.equal(data.profiles.length, 1);
      await session.close();
      session = null;
      return { imported };
    });

    await scenario('битый файл импорта не трогает каталог и объясняет причину', async () => {
      const broken = path.join(runRoot, 'битый-файл.orbit');
      fs.writeFileSync(broken, '{ это не json', 'utf8');
      session = await launchPortable({ executable, dataDir: dataC,
        env: { ORBIT_IMPORT_SETTINGS: broken, ORBIT_IMPORT_QUIET: '1' } });
      const status = await session.api('startup-import-status');
      assert.equal(status.status, 'failed');
      assert.match(status.reason, /JSON/);
      const data = await session.api('list');
      assert.equal(data.profiles.length, 1, 'existing profiles are intact');
      assert.ok(fs.existsSync(path.join(dataC, 'import-errors.log')), 'error reason is recorded');
      const log = fs.readFileSync(path.join(dataC, 'import-errors.log'), 'utf8');
      assert.ok(log.includes('JSON'));
      assert.ok(!log.includes('Импортированный профиль'), 'the log has no profile content');
      await session.close();
      session = null;
      return { status, profileCount: data.profiles.length };
    });

    const kitWithoutEngine = path.join(runRoot, 'Комплект без движка');
    fs.rmSync(kitWithoutEngine, { recursive: true, force: true });
    fs.mkdirSync(kitWithoutEngine, { recursive: true });
    fs.copyFileSync(executable, path.join(kitWithoutEngine, 'MEOW Browser.exe'));

    await scenario('сбой записи отметки автоимпорта: повторный запуск сохраняет единственный профиль', async () => {
      const data = freshData('Данные сбой отметки');
      const marker = path.join(data, 'import-state.json');
      fs.mkdirSync(marker);
      const options = { executable: path.join(kitWithoutEngine, 'MEOW Browser.exe'), dataDir: data,
        env: { ORBIT_IMPORT_SETTINGS: sharedFile, ORBIT_IMPORT_QUIET: '1' } };
      session = await launchPortable(options);
      const first = await session.api('startup-import-status');
      assert.equal(first.status, 'imported');
      assert.equal(first.marker, 'failed');
      const before = (await session.api('list')).profiles;
      assert.equal(before.length, 1);
      await session.close();
      session = null;
      fs.rmdirSync(marker);
      session = await launchPortable(options);
      const second = await session.api('startup-import-status');
      assert.equal(second.status, 'skipped');
      const after = (await session.api('list')).profiles;
      assert.deepEqual(after.map(p => p.id), [before[0].id]);
      assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).sha256, first.sha256);
      await session.close();
      session = null;
      return { first, second, profileCount: after.length };
    });

    await scenario('отсутствующий архив движка: понятная восстановимая ошибка', async () => {
      const data = freshData('Данные без архива');
      session = await launchPortable({ executable: path.join(kitWithoutEngine, 'MEOW Browser.exe'), dataDir: data });
      const status = await waitFor('provisioning settles', async () => {
        const current = await session.api('engine-status');
        return current.chromium?.provisioning?.status !== 'pending' ? current : null;
      }, { timeout: 120000 });
      assert.equal(status.chromium.ready, false);
      assert.equal(status.chromium.provisioning.status, 'missing');
      const hint = await session.page.textContent('#chromium-status');
      assert.match(hint, /engines/, 'the interface points at the engines folder');
      await session.page.click('#engine-menu');
      assert.equal(await session.page.isVisible('#install-chromium'), true, 'manual installation stays available');
      await session.close();
      session = null;
      return { status: status.chromium.provisioning, hint };
    });

    const kitCorrupt = path.join(runRoot, 'Комплект с битым движком');
    fs.rmSync(kitCorrupt, { recursive: true, force: true });
    fs.mkdirSync(path.join(kitCorrupt, 'engines'), { recursive: true });
    fs.copyFileSync(executable, path.join(kitCorrupt, 'MEOW Browser.exe'));
    const corruptArchive = path.join(kitCorrupt, 'engines', path.basename(kitEngineArchive));
    // Read only the first megabyte so the copy is a genuinely damaged archive.
    const source = fs.openSync(kitEngineArchive, 'r');
    const engineBytes = Buffer.alloc(1024 * 1024);
    try { fs.readSync(source, engineBytes, 0, engineBytes.length, 0); } finally { fs.closeSync(source); }
    fs.writeFileSync(corruptArchive, engineBytes);
    assert.ok(fs.statSync(corruptArchive).size < fs.statSync(kitEngineArchive).size, 'the damaged archive is smaller');

    await scenario('повреждённый архив движка отклоняется с объяснением', async () => {
      const data = freshData('Данные битый архив');
      session = await launchPortable({ executable: path.join(kitCorrupt, 'MEOW Browser.exe'), dataDir: data });
      const status = await waitFor('provisioning settles', async () => {
        const current = await session.api('engine-status');
        return current.chromium?.provisioning?.status !== 'pending' ? current : null;
      }, { timeout: 180000 });
      assert.equal(status.chromium.ready, false);
      assert.equal(status.chromium.provisioning.status, 'failed');
      assert.ok(status.chromium.provisioning.reason);
      assert.equal(fs.existsSync(path.join(data, 'engines', manifest.id)), false, 'nothing was installed');
      await session.page.locator('#retry-preparation').waitFor();
      const hint = await session.page.textContent('#chromium-status');
      assert.match(hint, /не принят|engines/);
      const repairedArchive = path.join(kitCorrupt, path.basename(kitEngineArchive));
      fs.copyFileSync(kitEngineArchive, repairedArchive);
      try {
        await session.page.click('#retry-preparation');
        const recovered = await waitEngine(session);
        assert.equal(recovered.chromium.id, manifest.id);
        await session.page.locator('#engine-preparation').waitFor({ state: 'hidden' });
      } finally { fs.unlinkSync(repairedArchive); }
      await session.close();
      session = null;
      return { reason: status.chromium.provisioning.reason, hint, recovered: true };
    });

    await scenario('работающая установка сохраняется при битом архиве рядом', async () => {
      session = await launchPortable({ executable: path.join(kitCorrupt, 'MEOW Browser.exe'), dataDir: dataA });
      const status = await session.api('engine-status');
      assert.equal(status.chromium.ready, true, 'existing installation is still usable');
      const data = await session.api('list');
      assert.equal(data.profiles.length, 1);
      await session.close();
      session = null;
      return { provisioning: status.chromium.provisioning };
    });
  } finally {
    if (session) {
      try { await session.close(); } catch (error) { console.warn('cleanup close failed:', error.message); }
    }
    await local.close().catch(() => {});
  }
  report.finishedAt = new Date().toISOString();
  report.result = report.scenarios.every(entry => entry.status === 'PASS') ? 'PASS' : 'FAIL';
  fs.writeFileSync(path.join(runRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('KIT E2E', report.result, '-', report.scenarios.length, 'scenarios');
}
main().catch(error => {
  report.finishedAt = new Date().toISOString();
  report.result = 'FAIL';
  report.error = error.stack || error.message;
  fs.mkdirSync(runRoot, { recursive: true });
  fs.writeFileSync(path.join(runRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.error(error);
  process.exitCode = 1;
});
