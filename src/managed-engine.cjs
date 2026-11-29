const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { readCapabilities } = require('./engine-capabilities.cjs');
const { ORBIT_BUILD } = require('./native-identity.cjs');

function engineScript(name, args) {
  const file = path.join(__dirname, name).replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', file, ...args], { timeout: 600000, windowsHide: true, maxBuffer: 1024 * 1024 });
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
const SHA256 = /^[a-f0-9]{64}$/;
function validMember(name, nested) {
  const parts = name.split('/');
  return (nested || parts.length === 1) && parts.every(part =>
    part && part !== '.' && part !== '..' && !/[\\:*?"<>|\x00-\x1f]/.test(part) &&
    !/[. ]$/.test(part) && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part));
}
function validateManifest(manifest, family = 'gecko') {
  if (family === 'chromium') {
    if (!manifest || manifest.schema !== 1 || manifest.family !== family ||
        !/^\d+\.\d+\.\d+\.\d+$/.test(manifest.version) || manifest.executable !== 'chrome.exe' ||
        !SHA256.test(manifest.archiveSha256) || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
        !SHA256.test(manifest.patchSha256) || !SHA256.test(manifest.testedArchiveSha256) ||
        (manifest.devicePatchSha256 != null && !SHA256.test(manifest.devicePatchSha256)) ||
        (manifest.timezonePatchSha256 != null && !SHA256.test(manifest.timezonePatchSha256)) ||
        (manifest.geolocationPatchSha256 != null && !SHA256.test(manifest.geolocationPatchSha256)) ||
        (manifest.rendererStartupPatchSha256 != null && !SHA256.test(manifest.rendererStartupPatchSha256)) ||
        (manifest.screenPatchSha256 != null && !SHA256.test(manifest.screenPatchSha256)) ||
        (manifest.fontsPatchSha256 != null && !SHA256.test(manifest.fontsPatchSha256)) ||
        (manifest.mediaPatchSha256 != null && !SHA256.test(manifest.mediaPatchSha256)) ||
        (manifest.webglLimitsPatchSha256 != null && !SHA256.test(manifest.webglLimitsPatchSha256)) ||
        !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
      throw new Error('Некорректный манифест Chromium');
    }
    const library = `${manifest.version}/chrome.dll`;
    if (!SHA256.test(manifest.files['chrome.exe']) ||
        !SHA256.test(manifest.files[library]) ||
        manifest.id !== `orbit-chromium-${manifest.version}-${manifest.files[library].slice(0, 12)}`) {
      throw new Error('Нет контрольных сумм бинарников Chromium');
    }
    const names = new Set();
    for (const [name, hash] of Object.entries(manifest.files)) {
      if (!validMember(name, true) || name.toLowerCase() === 'orbit-installed.json' ||
          !SHA256.test(hash) || names.has(name.toLowerCase())) throw new Error('Неверный путь манифеста');
      names.add(name.toLowerCase());
    }
    return manifest;
  }
  if (!manifest || manifest.schema !== 1 || manifest.id !== ORBIT_BUILD ||
      typeof manifest.version !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.archiveSha256) ||
      !manifest.files || typeof manifest.files !== 'object') throw new Error('Некорректный манифест сборки Orbit');
  for (const name of ['camoufox.exe', 'xul.dll', 'properties.json', 'application.ini']) {
    if (!/^[a-f0-9]{64}$/.test(manifest.files[name])) throw new Error(`Нет контрольной суммы ${name}`);
  }
  return manifest;
}
class ManagedEngine {
  constructor(directory, manifest, family = 'gecko') {
    this.directory = directory;
    this.installing = null;
    this.manifest = manifest;
    this.family = family;
  }
  getManifest(id) {
    const filename = this.family === 'chromium' ? 'orbit-chromium-manifest.json' : 'orbit-engine-manifest.json';
    const root = path.join(__dirname, '..');
    const read = file => fs.existsSync(file) ? validateManifest(JSON.parse(fs.readFileSync(file, 'utf8')), this.family) : null;
    const current = this.manifest ? validateManifest(this.manifest, this.family) : read(path.join(root, filename));
    if (!id || current?.id === id) return current;
    if (this.family !== 'chromium' || typeof id !== 'string' || !/^orbit-chromium-\d+\.\d+\.\d+\.\d+-[a-f0-9]{12}$/.test(id)) return null;
    const legacy = read(path.join(root, 'native', 'chromium', 'legacy', `${id}.json`));
    if (legacy && legacy.id !== id) throw new Error('Манифест прежнего движка не соответствует профилю');
    return legacy;
  }
  runtimeCapabilities(directory, manifest) {
    if (this.family === 'chromium') return { missing: [], orbitCanvas: true, orbitGeometry: true,
      orbitWebGL: true, orbitAudio: true, device: Boolean(manifest.devicePatchSha256),
      screen: Boolean(manifest.screenPatchSha256),
      fonts: Boolean(manifest.fontsPatchSha256),
      media: Boolean(manifest.mediaPatchSha256),
      webglLimits: Boolean(manifest.webglLimitsPatchSha256),
      timezone: Boolean(manifest.timezonePatchSha256), geolocation: Boolean(manifest.geolocationPatchSha256) };
    return readCapabilities(path.join(directory, 'camoufox.exe'));
  }
  async status(id) {
    let available = false;
    try {
      const manifest = this.getManifest(id);
      if (!manifest) return { available: false, installed: false, ready: false };
      available = true;
      const directory = path.join(this.directory, manifest.id);
      const executable = path.join(directory, manifest.executable || 'camoufox.exe');
      const installed = JSON.parse(fs.readFileSync(path.join(directory, 'orbit-installed.json'), 'utf8'));
      if (installed.archiveSha256 !== manifest.archiveSha256 || installed.id !== manifest.id) {
        throw new Error('Контрольная сумма установленной сборки не совпадает');
      }
      if (this.family === 'chromium') await this.verify(directory, manifest);
      const capabilities = this.runtimeCapabilities(directory, manifest);
      const ready = !capabilities.missing.length && capabilities.orbitCanvas &&
        capabilities.orbitGeometry && capabilities.orbitWebGL && capabilities.orbitAudio;
      return { available: true, installed: true, ready: Boolean(ready), executable,
        id: manifest.id, version: manifest.version, capabilities, installing: Boolean(this.installing) };
    } catch (error) {
      return { available, installed: false, ready: false,
        installing: Boolean(this.installing), error: error.code === 'ENOENT' ? undefined : error.message };
    }
  }
  async verify(directory, manifest = this.getManifest()) {
    if (!manifest) throw new Error('Собственная сборка ещё не подготовлена к установке');
    const chromium = this.family === 'chromium';
    const root = fs.realpathSync(directory);
    if (chromium) {
      if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('Папка движка перенаправлена');
      const pending = [''];
      while (pending.length) {
        const parent = pending.pop();
        for (const entry of fs.readdirSync(path.join(root, parent), { withFileTypes: true })) {
          const name = parent ? `${parent}/${entry.name}` : entry.name;
          if (entry.isDirectory()) pending.push(name);
          else if (!entry.isFile() || (name !== 'orbit-installed.json' && !Object.hasOwn(manifest.files, name))) {
            throw new Error(`Лишний или перенаправленный файл Chromium: ${name}`);
          }
        }
      }
    }
    for (const [name, expected] of Object.entries(manifest.files)) {
      // The application pins these names, but reject traversal in a malformed
      // packaged manifest too, before opening a file outside the runtime.
      if (!validMember(name, chromium)) throw new Error('Неверный путь манифеста');
      const file = path.join(root, name);
      if (chromium && fs.realpathSync(file) !== file) {
        throw new Error(`Файл движка перенаправлен: ${name}`);
      }
      if (await hashFile(file) !== expected) throw new Error(`Повреждён файл движка: ${name}`);
    }
  }
  async install(archive) {
    if (this.installing) return this.installing;
    this.installing = this.installArchive(archive);
    try { return await this.installing; } finally { this.installing = null; }
  }
  async installArchive(archive) {
    const manifest = this.getManifest();
    if (!manifest) throw new Error('Собственная сборка ещё не подготовлена к установке');
    if (await hashFile(archive) !== manifest.archiveSha256) throw new Error('Архив не соответствует проверенной сборке Orbit');
    fs.mkdirSync(this.directory, { recursive: true });
    const target = path.join(this.directory, manifest.id);
    if (fs.existsSync(target)) {
      await this.verify(target);
      const status = await this.status();
      if (!status.ready) throw new Error('Существующая папка движка не имеет корректного журнала установки; она сохранена');
      if (this.family === 'chromium') await engineScript('configure-chromium-sandbox.ps1', ['-Directory', target]);
      return status;
    }
    const staging = fs.mkdtempSync(path.join(this.directory, '.install-'));
    try {
      await engineScript('expand-engine.ps1', ['-Archive', path.resolve(archive), '-Destination', staging]);
      await this.verify(staging);
      const capabilities = this.runtimeCapabilities(staging, manifest);
      if (capabilities.missing.length || !capabilities.orbitCanvas || !capabilities.orbitGeometry ||
          !capabilities.orbitWebGL || !capabilities.orbitAudio) throw new Error('Сборка не содержит заявленные нативные возможности');
      if (this.family === 'chromium') await engineScript('configure-chromium-sandbox.ps1', ['-Directory', staging]);
      fs.writeFileSync(path.join(staging, 'orbit-installed.json'), JSON.stringify({
        id: manifest.id, archiveSha256: manifest.archiveSha256, installedAt: new Date().toISOString(),
      }));
      fs.renameSync(staging, target);
      return this.status();
    } finally {
      // Only this operation's unique staging directory is disposable.
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}

module.exports = { ManagedEngine, hashFile, validateManifest };
