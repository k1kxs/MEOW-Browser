const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanChromiumExtensions, chromiumExtensionSwitches, existingChromiumExtensions } =
  require('../src/chromium-extensions.cjs');
const { cleanProfile } = require('../src/config.cjs');

function fixture(manifest = { manifest_version: 3, name: 'Fixture', version: '1.0' }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ext-test-'));
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  return directory;
}

test('unpacked extensions are validated against their manifests', () => {
  const good = fixture();
  try {
    assert.deepEqual(cleanChromiumExtensions([good, ` ${good} `]), [path.resolve(good)]);
    assert.deepEqual(cleanChromiumExtensions(`${good}\n\n`), [path.resolve(good)]);
    assert.equal(cleanChromiumExtensions([]), null);
    assert.equal(cleanChromiumExtensions(''), null);
    assert.equal(cleanChromiumExtensions(null), null);
    assert.throws(() => cleanChromiumExtensions(['relative/path']), /абсолютным/);
    assert.throws(() => cleanChromiumExtensions([path.join(good, 'missing')]), /не найдена/);
    assert.throws(() => cleanChromiumExtensions([path.join(good, 'manifest.json')]), /не является папкой/);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ext-empty-'));
    assert.throws(() => cleanChromiumExtensions([empty]), /нет manifest.json/);
    fs.writeFileSync(path.join(empty, 'manifest.json'), '{broken');
    assert.throws(() => cleanChromiumExtensions([empty]), /не является JSON/);
    fs.writeFileSync(path.join(empty, 'manifest.json'), JSON.stringify({ manifest_version: 9, name: 'x' }));
    assert.throws(() => cleanChromiumExtensions([empty]), /версия манифеста|Неизвестная/);
    fs.writeFileSync(path.join(empty, 'manifest.json'), JSON.stringify({ manifest_version: 3 }));
    assert.throws(() => cleanChromiumExtensions([empty]), /нет имени/);
    fs.rmSync(empty, { recursive: true, force: true });
  } finally { fs.rmSync(good, { recursive: true, force: true }); }
});

test('missing extension folders are skipped at launch instead of breaking the profile', () => {
  const good = fixture();
  try {
    const missing = path.join(good, 'gone');
    assert.deepEqual(existingChromiumExtensions([good, missing]), [path.resolve(good)]);
    const switches = chromiumExtensionSwitches([good, missing]);
    assert.equal(switches.length, 2);
    assert.ok(switches[0].startsWith('--load-extension='));
    assert.ok(switches[0].includes(path.resolve(good)));
    assert.ok(!switches[0].includes('gone'));
    assert.equal(chromiumExtensionSwitches([missing]).length, 0);
    assert.equal(chromiumExtensionSwitches(null).length, 0);
  } finally { fs.rmSync(good, { recursive: true, force: true }); }
});

test('Chromium profiles keep extension folders across edits', () => {
  const directory = fixture();
  const manifest = { id: 'orbit-chromium-test-build', version: '157.0.8103.51' };
  try {
    const saved = cleanProfile({ name: 'Ext', engine: 'chromium', chromiumExtensions: [directory] },
      undefined, manifest);
    assert.deepEqual(saved.chromiumExtensions, [path.resolve(directory)]);
    const edited = cleanProfile({ name: 'Renamed' }, saved, manifest);
    assert.deepEqual(edited.chromiumExtensions, [path.resolve(directory)]);
    assert.equal(cleanProfile({ name: 'Renamed', chromiumExtensions: [] }, saved, manifest).chromiumExtensions, null);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
