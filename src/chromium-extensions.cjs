// Per-profile unpacked extensions, matching Octo's extensions table in the
// minimal local form: the profile stores folders that Chromium loads at start.
const fs = require('node:fs');
const path = require('node:path');

const MAX_EXTENSIONS = 10;

function readManifest(directory) {
  const file = path.join(directory, 'manifest.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`В папке нет manifest.json: ${directory}`);
    throw new Error(`Не удалось прочитать manifest.json: ${directory}`);
  }
  let manifest;
  try { manifest = JSON.parse(raw); } catch { throw new Error(`manifest.json не является JSON: ${directory}`); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`manifest.json повреждён: ${directory}`);
  }
  if (!Number.isInteger(manifest.manifest_version) || ![2, 3].includes(manifest.manifest_version)) {
    throw new Error(`Неизвестная версия манифеста расширения: ${directory}`);
  }
  if (typeof manifest.name !== 'string' || !manifest.name) {
    throw new Error(`В манифесте расширения нет имени: ${directory}`);
  }
  return manifest;
}

function cleanChromiumExtensions(input) {
  if (input === null || input === undefined) return null;
  const list = Array.isArray(input) ? input : String(input).split(/\r?\n/);
  const result = [];
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('Путь расширения должен быть строкой');
    const value = entry.trim();
    if (!value) continue;
    if (!path.isAbsolute(value)) throw new Error(`Путь расширения должен быть абсолютным: ${value}`);
    const resolved = path.resolve(value);
    let stats;
    try { stats = fs.statSync(resolved); } catch { throw new Error(`Папка расширения не найдена: ${value}`); }
    if (!stats.isDirectory()) throw new Error(`Путь расширения не является папкой: ${value}`);
    readManifest(resolved);
    if (!result.includes(resolved)) result.push(resolved);
  }
  if (!result.length) return null;
  if (result.length > MAX_EXTENSIONS) throw new Error(`Не больше ${MAX_EXTENSIONS} расширений`);
  return result;
}

// Paths can disappear between profile edits and launch; missing folders are
// skipped instead of failing an otherwise valid profile.
function existingChromiumExtensions(list) {
  if (!Array.isArray(list) || !list.length) return [];
  return list.filter(directory => {
    try { return fs.statSync(path.join(directory, 'manifest.json')).isFile(); } catch { return false; }
  });
}

function chromiumExtensionSwitches(list) {
  const existing = existingChromiumExtensions(list);
  if (!existing.length) return [];
  return [`--load-extension=${existing.join(',')}`, `--disable-extensions-except=${existing.join(',')}`];
}

module.exports = { MAX_EXTENSIONS, cleanChromiumExtensions, existingChromiumExtensions,
  chromiumExtensionSwitches, readManifest };
