// Self-contained provisioning: the pinned Chromium engine is installed from a
// local archive next to the executable, so the first run needs no dialogs, no
// downloads and no searching for a ZIP.
const fs = require('node:fs');
const path = require('node:path');

const ARCHIVE_PATTERN = /^orbit-chromium-[0-9A-Za-z._-]+-win-x64\.zip$/;

function candidateDirectories({ app, extra = [] }) {
  const directories = [];
  const add = directory => {
    if (!directory) return;
    try {
      if (fs.statSync(directory).isDirectory()) directories.push(path.resolve(directory));
    } catch { /* missing directories are expected */ }
  };
  add(process.env.ORBIT_CHROMIUM_DIR);
  // A portable build extracts the application into a temporary directory and
  // passes the folder the user actually unpacked via PORTABLE_EXECUTABLE_DIR,
  // so the kit archive lives there, not next to the running executable.
  for (const directory of [process.env.PORTABLE_EXECUTABLE_DIR]) {
    add(directory);
    if (directory) add(path.join(directory, 'engines'));
  }
  if (process.env.PORTABLE_EXECUTABLE_FILE) {
    const portableFolder = path.dirname(process.env.PORTABLE_EXECUTABLE_FILE);
    add(portableFolder);
    add(path.join(portableFolder, 'engines'));
  }
  const executable = app.getPath('exe');
  add(path.dirname(executable));
  add(path.join(path.dirname(executable), 'engines'));
  if (process.resourcesPath) {
    add(process.resourcesPath);
    add(path.join(process.resourcesPath, 'engines'));
  }
  add(app.getAppPath());
  add(path.join(app.getAppPath(), 'dist'));
  add(path.join(app.getAppPath(), '..', 'dist'));
  add(app.getPath('userData'));
  add(path.join(app.getPath('userData'), 'engines-incoming'));
  for (const directory of extra) add(directory);
  return [...new Set(directories)];
}

// Returns every usable archive, best first: an explicitly configured one, then
// archives whose name matches the pinned manifest, then the newest.
function findLocalChromiumArchives({ app, extra, manifestId }) {
  const results = [];
  const seen = new Set();
  const push = candidate => {
    if (!candidate || seen.has(candidate.path)) return;
    seen.add(candidate.path);
    results.push(candidate);
  };
  const explicit = process.env.ORBIT_CHROMIUM_ARCHIVE;
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (ARCHIVE_PATTERN.test(path.basename(resolved))) {
      try {
        const stats = fs.statSync(resolved);
        if (stats.isFile()) {
          push({ path: resolved, bytes: stats.size, modified: stats.mtimeMs, matchesManifest: true });
        }
      } catch { /* ignored */ }
    }
  }
  const found = [];
  for (const directory of candidateDirectories({ app, extra })) {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !ARCHIVE_PATTERN.test(entry.name)) continue;
      const file = path.join(directory, entry.name);
      let stats;
      try { stats = fs.statSync(file); } catch { continue; }
      found.push({ path: file, bytes: stats.size, modified: stats.mtimeMs,
        matchesManifest: manifestId ? entry.name.includes(manifestId) : false });
    }
  }
  found.sort((left, right) => {
    if (left.matchesManifest !== right.matchesManifest) return left.matchesManifest ? -1 : 1;
    return right.modified - left.modified;
  });
  for (const candidate of found) push(candidate);
  return results;
}

function findLocalChromiumArchive(options) {
  return findLocalChromiumArchives(options)[0] || null;
}

// Installs the pinned engine when it is missing and a local archive exists.
async function provisionChromium(manager, { app, extra } = {}) {
  const manifest = manager.chromium.getManifest();
  if (!manifest) return { skipped: 'no-manifest' };
  const status = await manager.chromium.status().catch(() => null);
  if (status?.ready && status.id === manifest.id) return { skipped: 'ready', id: status.id };
  const archives = findLocalChromiumArchives({ app, extra, manifestId: manifest.id });
  if (!archives.length) return { skipped: 'no-archive' };
  let lastError = null;
  for (const archive of archives) {
    try {
      const installed = await manager.chromium.install(archive.path);
      return { installed: installed?.id || true, archive: archive.path };
    } catch (error) { lastError = error.message; }
  }
  return { error: lastError, archive: archives[0].path };
}

module.exports = { ARCHIVE_PATTERN, candidateDirectories, findLocalChromiumArchive,
  findLocalChromiumArchives, provisionChromium };
