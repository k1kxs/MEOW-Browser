const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('packaging validates the pinned engine and recovers interrupted publication', { skip: process.platform !== 'win32' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-kit-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist);
  fs.mkdirSync(path.join(root, 'scripts'));
  const entry = path.join(root, 'scripts', 'build-kit.cjs');
  fs.copyFileSync(path.join(__dirname, '../scripts/build-kit.cjs'), entry);
  fs.copyFileSync(path.join(__dirname, '../scripts/verify-packed.cjs'), path.join(root, 'scripts', 'verify-packed.cjs'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  const engineName = 'fixture-win-x64.zip';
  const engine = Buffer.from('pinned engine');
  const hash = data => crypto.createHash('sha256').update(data).digest('hex');
  fs.writeFileSync(path.join(root, 'orbit-chromium-manifest.json'), JSON.stringify({
    id: 'fixture', version: '100', archiveSha256: hash(engine),
  }));
  const exe = path.join(dist, 'MEOW-Browser-1.2.3.exe');
  const zip = path.join(dist, 'MEOW-1.2.3-kit.zip');
  const folder = path.join(dist, 'MEOW-1.2.3-kit');
  const report = path.join(dist, 'kit-integrity-1.2.3.json');
  const source = path.join(root, 'source');
  const resources = path.join(root, 'payload', 'resources');
  fs.mkdirSync(source);
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'orbit-profile-browser', version: '1.2.3', main: 'main.js' }));
  async function fixture(code, truncate = false) {
    fs.writeFileSync(path.join(source, 'main.js'), code);
    const app = path.join(resources, 'app.asar');
    await require('@electron/asar').createPackage(source, app);
    if (truncate) fs.truncateSync(app, fs.statSync(app).size - 1);
    const output = path.join(root, 'payload.zip');
    const tar = spawnSync('tar.exe', ['-a', '-c', '-f', output, '-C', path.dirname(resources), 'resources']);
    assert.equal(tar.status, 0, tar.stderr.toString());
    return fs.readFileSync(output);
  }
  const originalExe = await fixture('module.exports = 1;');
  const candidateExe = await fixture('module.exports = 2;');
  fs.writeFileSync(exe, originalExe);
  fs.writeFileSync(path.join(dist, engineName), engine);
  const run = (...args) => spawnSync(process.execPath, [...args, entry], { encoding: 'utf8', timeout: 30000, env: { ...process.env, NODE_PATH: path.join(__dirname, '../node_modules') } });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const originalZip = fs.readFileSync(zip);
  const originalReport = fs.readFileSync(report);
  const originalInstructions = fs.readFileSync(path.join(folder, 'ЗАПУСК.txt'));
  function verifyOriginal() {
    assert.deepEqual(fs.readFileSync(zip), originalZip);
    assert.deepEqual(fs.readFileSync(report), originalReport);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'ЗАПУСК.txt')), originalInstructions);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'MEOW Browser.exe')), originalExe);
  }

  fs.writeFileSync(path.join(dist, engineName), 'broken engine');
  const invalid = run();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Engine archive SHA-256/);
  verifyOriginal();

  fs.writeFileSync(path.join(dist, engineName), engine);
  fs.writeFileSync(exe, await fixture('module.exports = 3;', true));
  assert.match(run().stderr, /integrity check/);
  verifyOriginal();
  fs.writeFileSync(exe, candidateExe);
  // Simulate process loss after replacing the ZIP and before replacing its checksum report.
  const fault = path.join(root, 'fault.cjs');
  fs.writeFileSync(fault, `
    const fs = require('node:fs'), path = require('node:path');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (path.basename(to) === 'kit-integrity-1.2.3.json') process.exit(71);
      return rename(from, to);
    };
  `);
  assert.equal(run('--require', fault).status, 71);
  fs.writeFileSync(path.join(dist, engineName), 'broken again');
  assert.match(run().stderr, /Engine archive SHA-256/);
  verifyOriginal();

  fs.writeFileSync(path.join(dist, engineName), engine);
  fs.writeFileSync(exe, originalExe);
  fs.writeFileSync(path.join(dist, 'release-verification-1.2.3.json'),
    JSON.stringify({ files: { [path.basename(zip)]: { sha256: hash(originalZip) } } }));
  const repeat = run();
  assert.equal(repeat.status, 0, repeat.stderr);
  verifyOriginal();
  fs.writeFileSync(exe, candidateExe);
  assert.match(run().stderr, /Kit verification failed/);
  verifyOriginal();
});
