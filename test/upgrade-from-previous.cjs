// Upgrade check: data created by the selected previous portable build
// must survive opening it with the new candidate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { kitInputs, extractKit } = require('./helpers/kit-input.cjs');
const { launchPortable, serveLocalPage, attachProfile, engineProcesses } = require('./helpers/portable-kit.cjs');

const ROOT = path.resolve(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'orbit-chromium-manifest.json'), 'utf8'));
const { runRoot, kit: candidateZip, previous: previousZip } = kitInputs(ROOT, version, 'upgrade-check', true);
const report = { version, engine: manifest.id, steps: [] };

async function waitFor(label, probe, timeout = 300000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label + ': timeout, last ' + JSON.stringify(last));
}

async function main() {
  assert.ok(fs.existsSync(previousZip), 'previous kit is available: ' + previousZip);
  fs.rmSync(runRoot, { recursive: true, force: true });
  fs.mkdirSync(runRoot, { recursive: true });
  const previousDir = path.join(runRoot, 'Предыдущая сборка');
  const candidateDir = path.join(runRoot, `Кандидат ${version}`);
  report.previous = await extractKit(previousZip, previousDir);
  report.candidate = await extractKit(candidateZip, candidateDir, version);
  const archives = fs.readdirSync(path.join(previousDir, 'engines')).filter(name => /^orbit-chromium-.*-win-x64\.zip$/.test(name));
  assert.equal(archives.length, 1, 'previous kit should contain its pinned Chromium archive');
  const engineArchive = path.join(previousDir, 'engines', archives[0]);
  const data = path.join(runRoot, 'Данные пользователя');
  const local = await serveLocalPage();
  let session = null;
  try {
    // Step 1: create data with the previous build.
    session = await launchPortable({
      executable: path.join(previousDir, report.previous.executableName),
      dataDir: data,
      env: { ORBIT_CHROMIUM_ARCHIVE: engineArchive },
    });
    const engine = await waitFor('old engine ready', async () => {
      const status = await session.api('engine-status');
      return status.chromium?.ready ? status.chromium : null;
    });
    assert.equal(engine.id + '-win-x64.zip', archives[0]);
    const folder = await session.api('folder-save', { name: 'Рабочая папка' });
    const pinned = await session.api('save', {
      name: 'Закреплённый профиль', engine: 'chromium', startUrl: local.origin, folderId: folder.id,
      locale: 'ru-RU', timezone: 'Europe/Moscow',
      chromiumScreen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, scale: 1,
        webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      chromiumDevice: { hardwareConcurrency: 8, deviceMemoryGb: 8 },
      chromiumUserAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
      chromiumFonts: ['Arial', 'Segoe UI'], chromiumMedia: { audioinput: 1, audiooutput: 1, videoinput: 1 },
    });
    const plain = await session.api('save', { name: 'Chrome-профиль', engine: 'chrome', startUrl: 'about:blank' });
    await session.api('profile-tags', { ids: [pinned.id], value: 'общий, закреплённый', mode: 'add' });
    const before = await session.api('list');
    report.steps.push({ step: 'создано в ' + report.previous.version, profiles: before.profiles.length, folders: before.folders.length,
      pinnedId: pinned.id, plainId: plain.id, folderId: folder.id, engineId: engine.id });
    await session.close();
    session = null;

    // Step 2: open the same data with the candidate.
    session = await launchPortable({ executable: path.join(candidateDir, report.candidate.executableName), dataDir: data });
    const after = await session.api('list');
    assert.equal(after.profiles.length, 2, 'both profiles survived');
    assert.equal(after.folders.length, 1, 'folder survived');
    const restoredPinned = after.profiles.find(profile => profile.id === pinned.id);
    const restoredPlain = after.profiles.find(profile => profile.id === plain.id);
    assert.ok(restoredPinned && restoredPlain, 'profile ids are preserved');
    assert.equal(restoredPinned.name, 'Закреплённый профиль');
    assert.equal(restoredPinned.chromiumRuntime, pinned.chromiumRuntime, 'pinned engine build is preserved');
    assert.deepEqual(restoredPinned.chromiumScreen, pinned.chromiumScreen, 'fingerprint settings are preserved');
    assert.equal(restoredPinned.folderId, folder.id, 'folder assignment is preserved');
    assert.match(restoredPinned.tags, /закреплённый/, 'tags are preserved');
    const engineAfter = await waitFor('candidate Chromium ready', async () => {
      const current = await session.api('engine-status');
      return current.chromium?.ready ? current : null;
    });
    assert.equal(engineAfter.chromium.id, manifest.id);

    // The pinned profile still launches with its own build and loads the page.
    await session.page.click(`tr[data-id="${pinned.id}"] button[data-action="launch"]`);
    await waitFor('pinned profile running', async () => {
      const data = await session.api('list');
      const profile = data.profiles.find(entry => entry.id === pinned.id);
      return profile?.status === 'running' ? profile : null;
    });
    await new Promise(resolve => setTimeout(resolve, 2000));
    const processes = engineProcesses(path.join(data, 'engines', restoredPinned.chromiumRuntime) + path.sep);
    assert.ok(processes.length > 0, 'pinned engine process runs from the data directory');
    const browser = await attachProfile(data, pinned.id);
    try {
      const page = await waitFor('local page', async () => {
        const pages = [];
        for (const context of browser.contexts()) pages.push(...context.pages());
        return pages.find(candidate => candidate.url().startsWith(local.origin)) || null;
      });
      assert.equal(await page.title(), 'Orbit local check');
    } finally { await browser.close().catch(() => {}); }
    await session.page.click(`tr[data-id="${pinned.id}"] button[data-action="stop"]`);
    await waitFor('pinned profile stopped', async () => {
      const data = await session.api('list');
      const profile = data.profiles.find(entry => entry.id === pinned.id);
      return profile?.status === 'stopped' ? profile : null;
    });

    // Re-save: rename and relaunch must keep working.
    await session.api('profile-rename', { id: pinned.id, name: 'Закреплённый профиль (обновлён)' });
    await session.close();
    session = null;
    session = await launchPortable({ executable: path.join(candidateDir, report.candidate.executableName), dataDir: data });
    const finalList = await session.api('list');
    const renamed = finalList.profiles.find(profile => profile.id === pinned.id);
    assert.equal(renamed.name, 'Закреплённый профиль (обновлён)', 're-saved profile persists');
    assert.equal(renamed.chromiumRuntime, pinned.chromiumRuntime);
    report.steps.push({ step: 'открыто кандидатом', profiles: finalList.profiles.length,
      engineReady: engineAfter.chromium.ready, engineProcess: processes[0],
      preserved: { pinnedRuntime: restoredPinned.chromiumRuntime, screen: restoredPinned.chromiumScreen.width + 'x' + restoredPinned.chromiumScreen.height,
        folder: restoredPinned.folderId } });
    await session.close();
    session = null;
    report.result = 'PASS';
    fs.writeFileSync(path.join(runRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('PASS upgrade from', report.previous.version, 'to', version);
  } finally {
    if (session) { try { await session.close(); } catch (error) { console.warn('close failed', error.message); } }
    await local.close().catch(() => {});
  }
}

main().catch(error => {
  fs.mkdirSync(runRoot, { recursive: true });
  fs.writeFileSync(path.join(runRoot, 'report.json'), JSON.stringify({ ...report, result: 'FAIL', error: error.stack || error.message }, null, 2) + '\n');
  console.error(error);
  process.exitCode = 1;
});
