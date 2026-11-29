const crypto = require('node:crypto');
const path = require('node:path');
const asar = require('@electron/asar');

function verifyPackedApp(directory, version) {
  const archive = path.join(directory, 'resources', 'app.asar');
  for (const entry of asar.listPackage(archive)) {
    const name = entry.slice(1);
    const record = asar.statFile(archive, name, false);
    if (record.files || record.link) continue;
    const bytes = asar.extractFile(archive, name);
    if (record.size !== bytes.length || record.integrity?.algorithm !== 'SHA256' ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== record.integrity.hash) {
      throw new Error('Packaged file failed integrity check: ' + name);
    }
  }
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json'));
  if (pkg.name !== 'orbit-profile-browser' || pkg.version !== version) {
    throw new Error('Unexpected packaged application: ' + pkg.name + ' ' + pkg.version);
  }
  asar.statFile(archive, pkg.main);
}

// electron-builder's afterPack hook runs before the portable EXE is created.
module.exports = context => verifyPackedApp(context.appOutDir, context.packager.appInfo.version);
module.exports.verifyPackedApp = verifyPackedApp;
