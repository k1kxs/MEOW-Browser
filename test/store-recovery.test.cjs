const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store.cjs');

const codec = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value),
  decryptString: bytes => bytes.toString()
};

function fixture(t, filename) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-recovery-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new Store(directory, codec, filename);
}

test('recovers a validated first write before accepting another profile', t => {
  const store = fixture(t);
  const profiles = [{id: 'first'}];
  const folders = [{id: 'folder'}];
  const trash = [{profile: {id: 'deleted'}, deletedAt: '2026-01-02'}];
  const pending = JSON.stringify({version: 3, profiles, folders, trash});
  fs.writeFileSync(store.file + '.tmp', pending);
  store.load();
  assert.equal(fs.readFileSync(store.file, 'utf8'), pending);
  assert.ok(!fs.existsSync(store.file + '.tmp'));
  store.put({id: 'second'});
  const reopened = new Store(store.directory, codec);
  reopened.load();
  assert.deepEqual(reopened.profiles, [...profiles, {id: 'second'}]);
  assert.deepEqual(reopened.folders, folders);
  assert.deepEqual(reopened.trash, trash);
});

test('a committed catalog takes precedence over a staged write', t => {
  const store = fixture(t, 'templates.enc');
  store.put({id: 'saved'});
  fs.writeFileSync(store.file + '.tmp', '[{"id":"staged"}]');
  store.load();
  assert.deepEqual(store.profiles, [{id: 'saved'}]);
  fs.writeFileSync(store.file, '{');
  assert.throws(() => store.load());
  assert.equal(fs.readFileSync(store.file, 'utf8'), '{');
  assert.deepEqual(store.profiles, [{id: 'saved'}]);
});

test('preserves an invalid pending store for recovery', t => {
  const store = fixture(t);
  for (const invalid of ['{', '{"version":3,"profiles":[],"folders":[]}']) {
    fs.writeFileSync(store.file + '.tmp', invalid);
    assert.throws(() => store.load());
    assert.equal(fs.readFileSync(store.file + '.tmp', 'utf8'), invalid);
    assert.ok(!fs.existsSync(store.file));
  }
});

test('a failed replacement leaves the last committed state readable', t => {
  const store = fixture(t);
  store.put({id: 'saved'});
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('rename failed'); });
  assert.throws(() => store.put({id: 'pending'}), /rename failed/);
  rename.mock.restore();
  assert.deepEqual(store.profiles, [{id: 'saved'}]);
  const reopened = new Store(store.directory, codec);
  reopened.load();
  assert.deepEqual(reopened.profiles, [{id: 'saved'}]);
});

test('a rejected first write is not recovered as a successful save', t => {
  const store = fixture(t);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('rename failed'); });
  assert.throws(() => store.put({id: 'rejected'}), /rename failed/);
  rename.mock.restore();
  const reopened = new Store(store.directory, codec);
  reopened.load();
  assert.deepEqual(reopened.profiles, []);
  assert.ok(!fs.existsSync(store.file + '.tmp'));
});
