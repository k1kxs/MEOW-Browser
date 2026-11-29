const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanStoragePolicy, clearStorage, storagePaths } = require('../src/storage-policy.cjs');
const { cleanProfile } = require('../src/config.cjs');

test('storage policy accepts keep/clear per storage and rejects unknown keys', () => {
  assert.deepEqual(cleanStoragePolicy({ cookies: 'clear', cache: 'keep' }), { cookies: 'clear', cache: 'keep' });
  assert.equal(cleanStoragePolicy({}), null);
  assert.equal(cleanStoragePolicy(null), null);
  assert.throws(() => cleanStoragePolicy({ cookies: 'drop' }), /keep или clear/);
  assert.throws(() => cleanStoragePolicy({ passwords: 'clear' }), /Неизвестная настройка/);
  assert.throws(() => cleanStoragePolicy('cookies'), /Некорректные настройки/);
  assert.throws(() => cleanStoragePolicy(['cookies']), /Некорректные настройки/);
});

test('clearing removes only the requested Chromium storages', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-storage-'));
  try {
    const paths = storagePaths(directory, 'chromium');
    const create = (target, contents) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, contents);
      return target;
    };
    const directoryTarget = (target, contents) => {
      fs.mkdirSync(target, { recursive: true });
      const file = path.join(target, 'data');
      fs.writeFileSync(file, contents);
      return file;
    };
    const cookie = create(paths.cookies[0], 'cookie');
    const local = directoryTarget(paths.localStorage[0], 'local');
    const indexed = directoryTarget(paths.indexedDB[0], 'idb');
    const historyFile = create(paths.history[0], 'history');
    const serviceWorker = directoryTarget(paths.serviceWorkers[0], 'sw');
    const cache = directoryTarget(paths.cache[0], 'cache');
    clearStorage(directory, { cookies: 'clear', indexedDB: 'clear', history: 'clear', localStorage: 'keep' }, 'chromium');
    assert.equal(fs.existsSync(cookie), false, 'cookies removed');
    assert.equal(fs.existsSync(indexed), false, 'indexeddb removed');
    assert.equal(fs.existsSync(historyFile), false, 'history removed');
    assert.equal(fs.existsSync(local), true, 'local storage kept');
    assert.equal(fs.existsSync(serviceWorker), true, 'service worker kept');
    assert.equal(fs.existsSync(cache), true, 'cache kept');
    clearStorage(directory, { cookies: 'keep', localStorage: 'keep', serviceWorkers: 'clear', cache: 'clear' }, 'chromium');
    assert.equal(fs.existsSync(serviceWorker), false, 'service worker removed');
    assert.equal(fs.existsSync(cache), false, 'cache removed');
    assert.equal(fs.existsSync(local), true, 'local storage still kept');
    assert.deepEqual(clearStorage(directory, null, 'chromium'), []);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('Gecko profiles use their own storage layout', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-gecko-storage-'));
  try {
    const paths = storagePaths(directory, 'native');
    assert.ok(paths.cookies[0].endsWith('cookies.sqlite'));
    assert.ok(paths.localStorage[0].includes(path.join('storage', 'default')));
    fs.writeFileSync(path.join(directory, 'cookies.sqlite'), 'x');
    clearStorage(directory, { cookies: 'clear' }, 'native');
    assert.equal(fs.existsSync(path.join(directory, 'cookies.sqlite')), false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('profiles keep storage policy across edits', () => {
  const manifest = { id: 'orbit-chromium-test-build', version: '157.0.8103.51' };
  const saved = cleanProfile({ name: 'Storage', engine: 'chromium', storagePolicy: { cookies: 'clear' } },
    undefined, manifest);
  assert.deepEqual(saved.storagePolicy, { cookies: 'clear' });
  const edited = cleanProfile({ name: 'Renamed' }, saved, manifest);
  assert.deepEqual(edited.storagePolicy, { cookies: 'clear' });
  assert.equal(cleanProfile({ name: 'Renamed', storagePolicy: null }, saved, manifest).storagePolicy, null);
});
