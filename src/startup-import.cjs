// Startup import of a shared settings file.
//
// Semantics: a file is imported once per content hash. Re-running the app with
// the same unchanged file is a no-op, so a shared folder can be polled without
// creating copies. A changed file imports again. Manual import in the UI keeps
// its own semantics (it always creates copies), because existing users may rely
// on it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STATE_FILE = 'import-state.json';
const ERROR_LOG = 'import-errors.log';
const ERROR_LOG_LIMIT = 32 * 1024;

function requestedImportFile(argv = process.argv, env = process.env) {
  const argument = argv.find(value => value.startsWith('--import-settings='));
  const fromArgument = argument ? argument.slice('--import-settings='.length).trim() : '';
  const fromEnvironment = typeof env.ORBIT_IMPORT_SETTINGS === 'string' ? env.ORBIT_IMPORT_SETTINGS.trim() : '';
  return fromEnvironment || fromArgument;
}

function statePath(directory) {
  return path.join(directory, STATE_FILE);
}

function readState(directory) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(directory), 'utf8'));
    if (!state || typeof state !== 'object' || typeof state.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(state.sha256)) return null;
    return state;
  } catch { return null; }
}

function writeState(directory, state) {
  const target = statePath(directory);
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(temporary, target);
}

function recordError(directory, reason) {
  try {
    const file = path.join(directory, ERROR_LOG);
    let previous = '';
    try {
      const stat = fs.statSync(file);
      if (stat.size > ERROR_LOG_LIMIT) previous = fs.readFileSync(file, 'utf8').split('\n').slice(-20).join('\n');
      else previous = fs.readFileSync(file, 'utf8');
    } catch { /* first error */ }
    const line = JSON.stringify({ at: new Date().toISOString(), reason: String(reason).slice(0, 400) });
    const content = (previous ? previous.replace(/\r?\n$/, '') + '\n' : '') + line + '\n';
    fs.writeFileSync(file, content, 'utf8');
  } catch { /* the log must never break startup */ }
}

// Reads and hashes the requested file. No profile content is returned in errors.
function readImportFile(file, maxBytes) {
  const resolved = path.resolve(file);
  let stat;
  try { stat = fs.statSync(resolved); }
  catch { throw new Error(`Файл настроек не найден: ${path.basename(resolved)}`); }
  if (!stat.isFile()) throw new Error('Укажите файл настроек, а не папку');
  if (stat.size === 0) throw new Error('Файл настроек пуст');
  if (stat.size > maxBytes) throw new Error('Файл настроек превышает 4 МБ');
  const bytes = fs.readFileSync(resolved);
  return { path: resolved, bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

/**
 * Runs the startup import.
 * `apply(bytes, receipt)` commits the validated profiles and receipt together and returns the
 * number of imported profiles and may throw. Existing data is only written after
 * full validation, so a broken file cannot corrupt the catalog.
 */
function runStartupImport({ directory, file, maxBytes, committedState, adoptState, apply }) {
  const result = { status: 'none', file: null };
  if (!file) return result;
  result.file = path.basename(file);
  let document;
  try {
    document = readImportFile(file, maxBytes);
  } catch (error) {
    recordError(directory, error.message);
    return { ...result, status: 'failed', reason: error.message };
  }
  result.sha256 = document.sha256;
  // Older catalogs only have the external marker. A newer encrypted receipt takes precedence.
  const previous = committedState ?? readState(directory);
  if (previous && previous.sha256 === document.sha256) {
    const now = new Date().toISOString();
    const receipt = { sha256: document.sha256, file: result.file, at: previous.at || now, imported: Number(previous.imported) || 0 };
    if (!committedState && adoptState) {
      try { adoptState(receipt); } catch (error) {
        recordError(directory, `Не удалось перенести отметку импорта: ${error.message}`);
      }
    }
    const state = { ...receipt, lastSeenAt: now };
    try { writeState(directory, state); } catch (error) {
      recordError(directory, `Не удалось обновить отметку импорта: ${error.message}`);
    }
    return { ...result, status: 'skipped', imported: Number(previous.imported) || 0 };
  }
  const receipt = { sha256: document.sha256, file: result.file, at: new Date().toISOString() };
  let imported;
  try {
    imported = apply(document.bytes, receipt);
  } catch (error) {
    recordError(directory, error.message);
    return { ...result, status: 'failed', reason: error.message };
  }
  const state = { ...receipt, imported };
  let marker = 'ok';
  try { writeState(directory, state); } catch (error) {
    marker = 'failed';
    recordError(directory, `Импорт применён, но отметка не сохранена: ${error.message}`);
  }
  return { ...result, status: 'imported', imported, marker };
}

module.exports = { STATE_FILE, ERROR_LOG, requestedImportFile, readState, writeState,
  recordError, readImportFile, runStartupImport };
