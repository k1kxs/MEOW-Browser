const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findLocalChromiumArchive, candidateDirectories } = require('../src/local-engine.cjs');

function fakeApp(directories) {
  return {
    getPath: name => directories[name] || path.join(directories.root, name),
    getAppPath: () => directories.root,
  };
}

test('a local engine archive next to the executable is discovered', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-engine-'));
  try {
    const engineDir = path.join(root, 'engines');
    fs.mkdirSync(engineDir, { recursive: true });
    const good = path.join(engineDir, 'orbit-chromium-157.0.8103.51-9f912a0608a9-win-x64.zip');
    fs.writeFileSync(good, 'zip');
    fs.writeFileSync(path.join(engineDir, 'readme.txt'), 'x');
    const app = fakeApp({ root, exe: path.join(root, 'Orbit Browser.exe'), userData: path.join(root, 'data') });
    const dirs = candidateDirectories({ app });
    assert.ok(dirs.includes(path.resolve(engineDir)), 'engines directory is searched');
    const found = findLocalChromiumArchive({ app, manifestId: 'orbit-chromium-157.0.8103.51-9f912a0608a9' });
    assert.equal(found.path, good);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an explicit archive path wins and unrelated files are ignored', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-engine-'));
  const previous = process.env.ORBIT_CHROMIUM_ARCHIVE;
  try {
    const archive = path.join(root, 'orbit-chromium-157.0.8103.51-aaaaaaaaaaaa-win-x64.zip');
    fs.writeFileSync(archive, 'zip');
    process.env.ORBIT_CHROMIUM_ARCHIVE = archive;
    const app = fakeApp({ root, exe: path.join(root, 'app.exe'), userData: path.join(root, 'data') });
    assert.equal(findLocalChromiumArchive({ app }).path, archive);
    process.env.ORBIT_CHROMIUM_ARCHIVE = path.join(root, 'not-an-engine.zip');
    fs.writeFileSync(process.env.ORBIT_CHROMIUM_ARCHIVE, 'zip');
    // An invalid explicit path is ignored; discovery still finds the real archive.
    assert.equal(findLocalChromiumArchive({ app }).path, archive);
  } finally {
    if (previous === undefined) delete process.env.ORBIT_CHROMIUM_ARCHIVE;
    else process.env.ORBIT_CHROMIUM_ARCHIVE = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('no archive means no provisioning rather than an error', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-engine-'));
  try {
    const app = fakeApp({ root, exe: path.join(root, 'app.exe'), userData: path.join(root, 'data') });
    assert.equal(findLocalChromiumArchive({ app }), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a portable kit archive next to the original executable is discovered', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-portable-'));
  const previousDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const previousFile = process.env.PORTABLE_EXECUTABLE_FILE;
  try {
    const kit = path.join(root, 'Комплект 0.5.72 (пробел)');
    fs.mkdirSync(path.join(kit, 'engines'), { recursive: true });
    const archive = path.join(kit, 'engines', 'orbit-chromium-157.0.8103.51-9f912a0608a9-win-x64.zip');
    fs.writeFileSync(archive, 'zip');
    const extracted = path.join(root, 'Temp', 'OrbitBrowser-123');
    fs.mkdirSync(extracted, { recursive: true });
    const app = fakeApp({ root: extracted, exe: path.join(extracted, 'Orbit Browser.exe'), userData: path.join(root, 'data') });
    process.env.PORTABLE_EXECUTABLE_DIR = kit;
    assert.equal(findLocalChromiumArchive({ app, manifestId: 'orbit-chromium-157.0.8103.51-9f912a0608a9' }).path, archive);
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    process.env.PORTABLE_EXECUTABLE_FILE = path.join(kit, 'Orbit Browser.exe');
    assert.equal(findLocalChromiumArchive({ app, manifestId: 'orbit-chromium-157.0.8103.51-9f912a0608a9' }).path, archive);
  } finally {
    if (previousDir === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR; else process.env.PORTABLE_EXECUTABLE_DIR = previousDir;
    if (previousFile === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = previousFile;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
