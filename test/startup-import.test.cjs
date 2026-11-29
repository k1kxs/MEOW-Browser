const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requestedImportFile, readImportFile, readState, runStartupImport, STATE_FILE } =
  require('../src/startup-import.cjs');
const { exportSettings, importSettings, MAX_BYTES } = require('../src/profile-transfer.cjs');

function workspace() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-import-'));
  return {
    directory,
    data: path.join(directory, 'data'),
    file: path.join(directory, 'share.orbit'),
    write(content) { fs.writeFileSync(this.file, content, 'utf8'); return this; },
    cleanup() { fs.rmSync(directory, { recursive: true, force: true }); },
  };
}

function settingsFor(name) {
  return exportSettings([{ name, engine: 'chrome', startUrl: 'about:blank' }]);
}

function fakeStore() {
  const profiles = [];
  return {
    profiles,
    apply(bytes) {
      const entries = importSettings(bytes, () => undefined, null);
      profiles.push(...entries);
      return entries.length;
    },
  };
}

test('requestedImportFile prefers the environment over the command line', () => {
  assert.equal(requestedImportFile([], {}), '');
  assert.equal(requestedImportFile(['--import-settings=from-arg'], {}), 'from-arg');
  assert.equal(requestedImportFile(['--import-settings=from-arg'], { ORBIT_IMPORT_SETTINGS: 'from-env' }), 'from-env');
  assert.equal(requestedImportFile([], { ORBIT_IMPORT_SETTINGS: '  ' }), '');
});

test('readImportFile rejects missing, folder, empty and oversized files', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    assert.throws(() => readImportFile(path.join(area.directory, 'absent.orbit'), MAX_BYTES), /не найден/);
    assert.throws(() => readImportFile(area.directory, MAX_BYTES), /а не папку/);
    area.write('');
    assert.throws(() => readImportFile(area.file, MAX_BYTES), /пуст/);
    fs.writeFileSync(area.file, Buffer.alloc(MAX_BYTES + 1));
    assert.throws(() => readImportFile(area.file, MAX_BYTES), /превышает/);
  } finally { area.cleanup(); }
});

test('an unchanged file imports once and is skipped afterwards', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    area.write(settingsFor('Общий профиль'));
    const store = fakeStore();
    let applications = 0;
    const apply = bytes => { applications += 1; return store.apply(bytes); };
    const first = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply });
    assert.equal(first.status, 'imported');
    assert.equal(first.imported, 1);
    assert.equal(first.marker, 'ok');
    assert.equal(store.profiles.length, 1);
    assert.equal(readState(area.data).sha256, first.sha256);
    const second = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply });
    assert.equal(second.status, 'skipped');
    assert.equal(second.imported, 1);
    assert.equal(applications, 1, 'the same bytes must not be applied twice');
    assert.equal(store.profiles.length, 1, 'no duplicate profiles are created');
  } finally { area.cleanup(); }
});

test('a changed file imports again', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    area.write(settingsFor('Первая версия'));
    const store = fakeStore();
    const apply = bytes => store.apply(bytes);
    assert.equal(runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply }).status, 'imported');
    area.write(settingsFor('Вторая версия'));
    const changed = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply });
    assert.equal(changed.status, 'imported');
    assert.equal(store.profiles.length, 2);
  } finally { area.cleanup(); }
});

test('a broken file leaves the catalog untouched and records the reason', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    const store = fakeStore();
    const apply = bytes => store.apply(bytes);
    area.write(settingsFor('Рабочий профиль'));
    assert.equal(runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply }).status, 'imported');
    const before = JSON.stringify(store.profiles);

    area.write('{ not json');
    const invalid = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply });
    assert.equal(invalid.status, 'failed');
    assert.match(invalid.reason, /JSON/);
    assert.equal(JSON.stringify(store.profiles), before, 'existing profiles stay intact');

    const document = JSON.parse(settingsFor('Плохой профиль'));
    document.profiles.push({ name: 'Без движка', engine: 'chromium', chromiumRuntime: 'orbit-chromium-157.0.8103.51-000000000000' });
    area.write(JSON.stringify(document));
    const broken = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES, apply });
    assert.equal(broken.status, 'failed');
    assert.match(broken.reason, /Профиль 2/);
    assert.equal(JSON.stringify(store.profiles), before);

    const log = fs.readFileSync(path.join(area.data, 'import-errors.log'), 'utf8');
    assert.ok(log.trim().split('\n').length >= 2);
    assert.ok(!log.includes('Первая версия') && !log.includes('Рабочий профиль'), 'log must not contain profile content');
  } finally { area.cleanup(); }
});

test('a failed import marker keeps the imported data and reports the failure', () => {
  const area = workspace();
  try {
    fs.mkdirSync(path.join(area.data, STATE_FILE), { recursive: true });
    area.write(settingsFor('Импорт без отметки'));
    const store = fakeStore();
    const result = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES,
      apply: bytes => store.apply(bytes) });
    assert.equal(result.status, 'imported');
    assert.equal(result.marker, 'failed');
    assert.equal(store.profiles.length, 1, 'data is applied even when the marker cannot be written');
    assert.ok(fs.readFileSync(path.join(area.data, 'import-errors.log'), 'utf8').includes('отметка'));
  } finally { area.cleanup(); }
});

test('an unreadable previous marker re-imports instead of failing', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    fs.writeFileSync(path.join(area.data, STATE_FILE), 'not json', 'utf8');
    area.write(settingsFor('Повторный импорт'));
    const store = fakeStore();
    const result = runStartupImport({ directory: area.data, file: area.file, maxBytes: MAX_BYTES,
      apply: bytes => store.apply(bytes) });
    assert.equal(result.status, 'imported');
    assert.equal(store.profiles.length, 1);
  } finally { area.cleanup(); }
});

test('no configured file is a no-op', () => {
  const area = workspace();
  try {
    fs.mkdirSync(area.data, { recursive: true });
    const result = runStartupImport({ directory: area.data, file: '', maxBytes: MAX_BYTES, apply: () => 1 });
    assert.equal(result.status, 'none');
  } finally { area.cleanup(); }
});

test('startup import keeps its receipt with the catalog if the external marker is stale or unwritable', t => {
  const { Store } = require('../src/store.cjs');
  const area = workspace();
  t.after(() => area.cleanup());
  const codec = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const open = () => {
    const store = new Store(area.data, codec);
    store.load();
    return store;
  };
  const run = store => runStartupImport({
    directory: area.data, file: area.file, maxBytes: MAX_BYTES, committedState: store.startupImport,
    apply(bytes, receipt) {
      const entries = importSettings(bytes, () => undefined, null);
      store.putAll(entries, { ...receipt, imported: entries.length });
      return entries.length;
    },
  });
  const a = settingsFor('First');
  area.write(a);
  const marker = path.join(area.data, STATE_FILE);
  const store = open();
  fs.mkdirSync(marker); // Profiles can be written, but publishing the external JSON fails.
  assert.equal(run(store).marker, 'failed');
  assert.equal(open().profiles.length, 1);
  assert.equal(run(open()).status, 'skipped');

  fs.rmdirSync(marker);
  assert.equal(run(open()).status, 'skipped');
  const previousMarker = fs.readFileSync(marker);
  area.write(settingsFor('Changed'));
  assert.equal(run(open()).status, 'imported');
  fs.writeFileSync(marker, previousMarker);
  assert.equal(run(open()).status, 'skipped');
  assert.equal(open().profiles.length, 2);

  const reopened = open();
  for (const profile of reopened.profiles) reopened.remove(profile.id);
  assert.equal(run(open()).status, 'skipped');
  assert.equal(open().profiles.length, 0);
});

test('adopts a matching legacy import marker before skipping the first upgraded startup', t => {
  const area = workspace();
  t.after(() => area.cleanup());
  fs.mkdirSync(area.data, { recursive: true });
  area.write(settingsFor('Legacy'));
  const options = { file: area.file, directory: area.data, maxBytes: MAX_BYTES };
  const old = runStartupImport({ ...options, apply: () => 1 });
  let committedState;
  const skip = () => runStartupImport({ ...options, committedState,
    adoptState: receipt => { committedState = receipt; },
    apply: () => assert.fail('an existing profile must not be added again') });
  assert.equal(skip().status, 'skipped');
  assert.equal(committedState.sha256, old.sha256);
  fs.unlinkSync(path.join(area.data, STATE_FILE));
  assert.equal(skip().status, 'skipped');
  assert.equal(readState(area.data).imported, 1);
});
