const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { ManagedEngine, hashFile, validateManifest } = require('../src/managed-engine.cjs');
const { ORBIT_BUILD } = require('../src/native-identity.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const required = ['navigator.userAgent', 'navigator.platform', 'navigator.hardwareConcurrency',
  'screen.width', 'screen.height', 'webGl:vendor', 'webGl:renderer', 'timezone', 'locale:language', 'fonts'];
const properties = [...required.map(property => ({ property, type: 'string' })),
  ...require('../native/canvas/properties.json'), ...require('../native/identity-properties.json')];

test('managed installer pins archive and critical files and never replaces an unknown runtime', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-managed-'));
  try {
    const source = path.join(root, 'source');
    fs.mkdirSync(source);
    const contents = { 'camoufox.exe': 'test executable, never executed',
      'xul.dll': 'test library, never loaded', 'properties.json': JSON.stringify(properties), 'application.ini': '[App]\nVersion=158.0.1' };
    for (const [name, data] of Object.entries(contents)) fs.writeFileSync(path.join(source, name), data);
    const archive = path.join(root, 'fixture.zip');
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:ORBIT_ZIP_SOURCE, $env:ORBIT_ZIP_TARGET)'],
    { env: { ...process.env, ORBIT_ZIP_SOURCE: source, ORBIT_ZIP_TARGET: archive }, windowsHide: true });
    const manifest = { schema: 1, id: ORBIT_BUILD, version: 'test-build',
      archiveSha256: await hashFile(archive), files: Object.fromEntries(Object.entries(contents).map(([name, data]) => [name, digest(data)])) };
    const manager = new ManagedEngine(path.join(root, 'engines'), manifest);
    assert.equal((await manager.status()).installed, false);
    const wrong = path.join(root, 'wrong.zip');
    fs.writeFileSync(wrong, 'not the pinned archive');
    await assert.rejects(manager.install(wrong), /Архив не соответствует/);
    assert.equal(fs.existsSync(path.join(root, 'engines')), false);
    const result = await manager.install(archive);
    assert.equal(result.ready, true);
    assert.equal(result.id, ORBIT_BUILD);
    await manager.verify(path.dirname(result.executable));
    assert.equal((await manager.install(archive)).ready, true);
    fs.writeFileSync(path.join(path.dirname(result.executable), 'xul.dll'), 'changed');
    await assert.rejects(manager.verify(path.dirname(result.executable)), /Повреждён файл/);
    await assert.rejects(manager.install(archive), /Повреждён файл/);
    assert.equal(fs.readFileSync(path.join(path.dirname(result.executable), 'xul.dll'), 'utf8'), 'changed');
    assert.equal(fs.readdirSync(path.join(root, 'engines')).some(name => name.startsWith('.install-')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('managed manifest rejects an unpinned build and incomplete integrity metadata', () => {
  assert.throws(() => validateManifest({}));
  assert.throws(() => validateManifest({ schema: 1, id: 'other', version: 'x', archiveSha256: 'a'.repeat(64), files: {} }));
  assert.throws(() => validateManifest({ schema: 1, id: ORBIT_BUILD, version: 'x', archiveSha256: 'a'.repeat(64), files: {} }));
});

test('managed Chromium requires the pinned nested payload and rejects added DLLs', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-managed-chromium-'));
  t.after(() => {
    const resolved = fs.realpathSync(root);
    assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const source = path.join(root, 'source');
  const version = '157.0.8103.51';
  const library = `${version}/chrome.dll`;
  const members = { 'chrome.exe': 'fixture launcher', [library]: 'fixture binary' };
  fs.mkdirSync(path.join(source, version), { recursive: true });
  for (const [name, data] of Object.entries(members)) fs.writeFileSync(path.join(source, name), data);
  const archive = path.join(root, 'fixture.zip');
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [IO.Compression.ZipFile]::Open($env:ORBIT_ZIP_TARGET, 'Create'); try { foreach ($name in @('chrome.exe', $env:ORBIT_ZIP_LIBRARY)) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $env:ORBIT_ZIP_SOURCE $name), $name) } } finally { $zip.Dispose() }"],
  { env: { ...process.env, ORBIT_ZIP_SOURCE: source, ORBIT_ZIP_TARGET: archive, ORBIT_ZIP_LIBRARY: library }, windowsHide: true });
  const files = Object.fromEntries(Object.entries(members).map(([name, data]) => [name, digest(data)]));
  const manifest = { schema: 1, family: 'chromium', id: `orbit-chromium-${version}-${files[library].slice(0, 12)}`,
    version, executable: 'chrome.exe', archiveSha256: await hashFile(archive), files,
    sourceCommit: 'a'.repeat(40), patchSha256: 'b'.repeat(64), testedArchiveSha256: 'c'.repeat(64),
    devicePatchSha256: 'd'.repeat(64), timezonePatchSha256: 'e'.repeat(64), geolocationPatchSha256: 'f'.repeat(64) };
  assert.throws(() => validateManifest({ ...manifest, timezonePatchSha256: 'invalid' }, 'chromium'));
  assert.throws(() => validateManifest({ ...manifest, geolocationPatchSha256: 'invalid' }, 'chromium'));
  for (const name of ['../extra.dll', 'CHROME.exe', 'aux.dll', 'folder/../../outside.dll']) {
    assert.throws(() => validateManifest({ ...manifest, files: { ...files, [name]: 'f'.repeat(64) } }, 'chromium'));
  }
  const manager = new ManagedEngine(path.join(root, 'engines'), manifest, 'chromium');
  assert.equal((await manager.status()).installed, false);
  const installed = await manager.install(archive);
  assert.equal(installed.ready, true);
  assert.equal(installed.capabilities.device, true);
  assert.equal(installed.capabilities.timezone, true);
  assert.equal(installed.capabilities.geolocation, true);
  const legacyId = 'orbit-chromium-157.0.8103.51-6e99b53d7f66';
  const legacy = manager.getManifest(legacyId);
  assert.equal(legacy.id, legacyId);
  assert.equal(manager.runtimeCapabilities(undefined, legacy).geolocation, false);
  assert.deepEqual(await manager.status('../unknown'), { available: false, installed: false, ready: false });
  const notInstalled = await manager.status(legacyId);
  assert.equal(notInstalled.available, true);
  assert.equal(notInstalled.ready, false);
  assert.equal(fs.readFileSync(path.join(path.dirname(installed.executable), library), 'utf8'), members[library]);
  const directory = path.dirname(installed.executable);
  fs.writeFileSync(path.join(directory, 'chrome.dll'), 'unexpected DLL');
  assert.equal((await manager.status()).ready, false);
  await assert.rejects(manager.install(archive), /Лишний/);
  assert.equal(fs.readFileSync(path.join(directory, 'chrome.dll'), 'utf8'), 'unexpected DLL');
});
