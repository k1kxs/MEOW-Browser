const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { _electron: electron } = require('playwright-core');

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function run() {
  const root = path.resolve(__dirname, '..');
  const baselineVersion = process.env.ORBIT_BASELINE_VERSION || '0.5.41';
  const baseline = process.env.ORBIT_BASELINE_EXECUTABLE || path.join(root, 'dist', 'win-unpacked', 'MEOW Browser.exe');
  const candidate = process.env.ORBIT_EXECUTABLE;
  if (process.argv.includes('--release') && !candidate) {
    throw new Error('Для проверки релиза укажите ORBIT_EXECUTABLE — путь к собранному приложению');
  }
  const results = path.join(root, 'test-results');
  fs.mkdirSync(results, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(results, 'upgrade-'));
  const env = { ...process.env, ORBIT_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;

  async function visit(executablePath, check) {
    const app = await electron.launch({ executablePath, args: executablePath ? [] : [root], env });
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('#create');
      const call = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
        const result = await window.orbit.call(channel, payload);
        if (!result.ok) throw new Error(result.error);
        return result.data;
      }, { channel, payload });
      const info = await app.evaluate(({ app }) => ({
        version: app.getVersion(), packaged: app.isPackaged, appPath: app.getAppPath()
      }));
      assert.equal(info.packaged, Boolean(executablePath), 'Unexpected Electron launch mode');
      const archiveSha256 = info.packaged ? await sha256(info.appPath) : null;
      return await check(call, { version: info.version, packaged: info.packaged, archiveSha256 });
    } finally {
      await app.close();
    }
  }

  const saved = await visit(baseline, async (call, version) => {
    assert.equal(version.version, baselineVersion);
    const folder = await call('folder-save', { name: 'Архив команды' });
    await call('proxy-catalog-import', { text: 'http://fixture:test-only@127.0.0.1:18080' });
    const proxies = await call('proxy-catalog-list');
    const profile = await call('save', { name: 'Проект', engine: 'chrome', tags: 'QA', notes: 'До обновления',
      locale: 'de-DE', timezone: 'Europe/Berlin', folderId: folder.id, catalogProxyId: proxies[0].id });
    await call('template-save', { sourceId: profile.id, name: 'Шаблон проекта' });
    const archived = await call('save', { name: 'Архив', engine: 'chrome', folderId: folder.id });
    await call('delete', archived.id);
    const { templates, trash } = await call('list');
    return { profile, folder, proxies, template: templates[0], trash, version };
  });

  const catalogs = ['profiles.enc', 'templates.enc', 'proxies.enc'];
  const original = catalogs.map(name => fs.readFileSync(path.join(dataDir, name)));
  const target = await visit(candidate, async (call, version) => {
    if (version.packaged) assert.notEqual(version.archiveSha256, saved.version.archiveSha256,
      'Кандидат и старая версия содержат один и тот же app.asar');
    const state = await call('list');
    assert.deepEqual(state.folders, [saved.folder]);
    assert.deepEqual(state.trash, saved.trash);
    assert.equal(state.profiles.length, 1);
    const profile = state.profiles[0];
    for (const key of ['id', 'folderId', 'name', 'engine', 'notes', 'tags', 'proxy']) {
      assert.deepEqual(profile[key], saved.profile[key]);
    }
    assert.equal(profile.proxy.hasPassword, true);
    assert.deepEqual(await call('proxy-catalog-list'), saved.proxies);
    for (const [index, name] of catalogs.entries()) {
      assert.deepEqual(fs.readFileSync(path.join(dataDir, name)), original[index], name);
    }
    assert.equal(state.templates[0].id, saved.template.id);
    const copy = await call('template-create-profile', { id: saved.template.id, name: 'Из шаблона' });
    assert.equal(copy.folderId, saved.folder.id);
    assert.deepEqual(copy.proxy, profile.proxy);
    await call('restore', saved.trash[0].id);
    await call('save', { id: profile.id, name: profile.name, notes: 'После обновления' });
    return { ...version, copyId: copy.id };
  });

  async function verifyChanges(call) {
    const { profiles, trash } = await call('list');
    assert.deepEqual(trash, []);
    const expected = [saved.profile.id, saved.trash[0].id, target.copyId].sort();
    assert.deepEqual(profiles.map(profile => profile.id).sort(), expected);
    assert.ok(profiles.every(profile => profile.folderId === saved.folder.id));
    const edited = profiles.find(profile => profile.id === saved.profile.id);
    assert.equal(edited.notes, 'После обновления');
    for (const key of ['tags', 'locale', 'timezone', 'proxy']) assert.deepEqual(edited[key], saved.profile[key]);
  }
  for (const [executable, expected] of [[candidate, target], [baseline, saved.version]]) {
    await visit(executable, async (call, actual) => {
      assert.equal(actual.version, expected.version);
      assert.equal(actual.archiveSha256, expected.archiveSha256);
      await verifyChanges(call);
    });
  }
  fs.writeFileSync(path.join(dataDir, 'result.json'), JSON.stringify({
    baseline: baselineVersion, candidate: target.version, candidatePackaged: target.packaged,
    baselineArchiveSha256: saved.version.archiveSha256, candidateArchiveSha256: target.archiveSha256,
    unchangedEncryptedCatalogs: catalogs, restoredTrash: true, templateCreatedProfile: true,
    restartVerified: true, rollbackReadVerified: true
  }, null, 2));
  console.log('PASS upgrade, restart and previous-version readback:', dataDir);
}

run().catch(error => { console.error(error); process.exitCode = 1; });
