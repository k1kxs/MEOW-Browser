const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
async function run() {
  const root = path.resolve(__dirname, '..');
  const version = require('../package.json').version;
  const executable = process.env.ORBIT_PORTABLE || path.join(root, 'dist', `MEOW-Browser-${version}.exe`);
  assert.ok(fs.existsSync(executable), 'Build the portable artifact first');
  const dataDir = createResultsDirectory(path.join(root, 'test-results', 'portable-'));
  const env = { ...process.env, ORBIT_DATA_DIR: dataDir, ORBIT_DISABLE_LOCAL_PROVISION: '1' };
delete env.ELECTRON_RUN_AS_NODE;
  const processHandle = spawn(executable, ['--verify-install'], { env, windowsHide: true, stdio: 'ignore' });
  let launchError; processHandle.once('error', error => { launchError = error; });
  const reportPath = path.join(dataDir, 'verify-result.json');
  // The managed path additionally verifies and expands a 1.3 GB archive
  // (2.6 GB unpacked). The old bound covered only launching an installed engine.
  const deadline = Date.now() + (env.ORBIT_VERIFY_ENGINE_ARCHIVE ? 240000 : 180000);
  while (!fs.existsSync(reportPath)) {
    if (launchError) throw launchError;
    if (processHandle.exitCode !== null) throw new Error(`Portable diagnostic exited before writing its report: ${processHandle.exitCode}; data=${dataDir}`);
    if (Date.now() > deadline) throw new Error(`Portable install diagnostic timed out; exit=${processHandle.exitCode}; data=${dataDir}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.packaged, true); assert.equal(report.version, version);
  assert.equal(report.checks.renderer, true); assert.equal(report.checks.encryptedIdentity, true); assert.equal(report.checks.stop, true);
  if (env.ORBIT_VERIFY_ENGINE_ARCHIVE) {
    assert.equal(report.checks.managedEngine?.ready, true);
    assert.equal(report.checks.managedEngine?.id, 'orbit-0.5.0');
  }
  console.log(`PASS portable release ${version}: SFX extraction, actual packaged renderer, native engine, encrypted identity, graceful stop.`);
  console.log('Evidence:', reportPath);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
