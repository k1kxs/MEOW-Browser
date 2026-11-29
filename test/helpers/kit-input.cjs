const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');

function kitInputs(root, version, suite, upgrade = false) {
  const options = { kit: { type: 'string' } };
  if (upgrade) options.from = { type: 'string' };
  const { values } = parseArgs({ options });
  const results = path.join(root, 'test-results');
  fs.mkdirSync(results, { recursive: true });
  const explicit = values.kit !== undefined || values.from !== undefined;
  const runRoot = explicit ? fs.mkdtempSync(path.join(results, suite + '-')) : path.join(results, suite);
  console.log('Report:', path.join(runRoot, 'report.json'));
  return {
    runRoot, kit: path.resolve(values.kit ?? path.join(root, 'dist', `MEOW-${version}-kit.zip`)),
    previous: upgrade ? path.resolve(values.from ?? path.join(root, 'dist', 'Orbit-0.5.71-kit.zip')) : null,
  };
}

// Extract the same private snapshot whose digest is recorded, even if a build replaces the input ZIP.
async function extractKit(archive, target, expectedVersion) {
  fs.mkdirSync(target, { recursive: true });
  const snapshot = target + '.zip';
  try {
    fs.copyFileSync(archive, snapshot, fs.constants.COPYFILE_EXCL);
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(snapshot)) hash.update(chunk);
    execFileSync('tar.exe', ['-x', '-f', snapshot, '-C', target], { stdio: 'inherit' });
    const newName = 'MEOW Browser.exe';
    const executableName = fs.existsSync(path.join(target, newName)) ? newName : 'Orbit Browser.exe';
    const executable = path.join(target, executableName);
    const version = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Diagnostics.FileVersionInfo]::GetVersionInfo($env:ORBIT_QA_EXECUTABLE).FileVersion'],
    { env: { ...process.env, ORBIT_QA_EXECUTABLE: executable }, encoding: 'utf8', windowsHide: true }).trim();
    if (!version || (expectedVersion && version !== expectedVersion)) throw new Error('Unexpected portable EXE version: ' + version);
    return { archive, executableName, sha256: hash.digest('hex'), version };
  } finally { fs.rmSync(snapshot, { force: true }); }
}

module.exports = { kitInputs, extractKit };
