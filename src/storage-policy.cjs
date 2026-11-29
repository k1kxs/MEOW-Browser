// Per-profile storage policy, matching Octo's storage options: each storage can
// be kept or cleared when the profile stops. Clearing happens only after the
// browser process has exited, so no file is removed while it is in use.
const fs = require('node:fs');
const path = require('node:path');

const KEYS = ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'cache', 'history'];

function cleanStoragePolicy(input) {
  if (input === null || input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Некорректные настройки хранилищ');
  const policy = {};
  for (const key of Object.keys(input)) {
    if (!KEYS.includes(key)) throw new Error(`Неизвестная настройка хранилища: ${key}`);
    if (input[key] !== 'keep' && input[key] !== 'clear') throw new Error('Допустимо keep или clear');
    policy[key] = input[key];
  }
  if (!Object.keys(policy).length) return null;
  return policy;
}

// Chromium keeps everything inside Default/, Gecko keeps it at the profile root.
function storagePaths(dataDir, engine) {
  const chromium = (engine || 'chromium') !== 'native';
  const root = chromium ? path.join(dataDir, 'Default') : dataDir;
  const network = chromium ? path.join(root, 'Network') : root;
  return {
    cookies: chromium
      ? [path.join(network, 'Cookies'), path.join(network, 'Cookies-journal')]
      : [path.join(root, 'cookies.sqlite'), path.join(root, 'cookies.sqlite-wal'),
        path.join(root, 'cookies.sqlite-shm')],
    localStorage: chromium
      ? [path.join(root, 'LocalStorage'), path.join(root, 'Local Storage')]
      : [path.join(root, 'storage', 'default', 'ls'), path.join(root, 'webappsstore.sqlite')],
    indexedDB: chromium
      ? [path.join(root, 'IndexedDB')]
      : [path.join(root, 'storage', 'default', '*', 'idb'), path.join(root, 'storage', 'permanent', '*', 'idb')],
    serviceWorkers: chromium
      ? [path.join(root, 'Service Worker')]
      : [path.join(root, 'storage', 'default', 'sw'), path.join(root, 'storage', 'permanent', 'sw')],
    history: chromium
      ? [path.join(root, 'History'), path.join(root, 'History-journal'),
        path.join(root, 'Visited Links'), path.join(root, 'Top Sites'), path.join(root, 'Shortcuts')]
      : [path.join(root, 'places.sqlite'), path.join(root, 'places.sqlite-wal'),
        path.join(root, 'places.sqlite-shm'), path.join(root, 'favicons.sqlite')],
    cache: chromium
      ? [path.join(root, 'Cache'), path.join(root, 'Code Cache')]
      : [path.join(root, 'cache2'), path.join(root, 'startupCache')],
  };
}

// Expands a single wildcard path component, used for Gecko per-origin folders.
function expandWildcard(pattern) {
  const parts = pattern.split(path.sep);
  const index = parts.indexOf('*');
  if (index < 0) return [pattern];
  const base = parts.slice(0, index).join(path.sep);
  let entries;
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return []; }
  const tail = parts.slice(index + 1).join(path.sep);
  return entries.filter(entry => entry.isDirectory())
    .map(entry => path.join(base, entry.name, tail));
}

function clearStorage(dataDir, policy, engine) {
  const cleaned = cleanStoragePolicy(policy);
  if (!cleaned) return [];
  const paths = storagePaths(dataDir, engine);
  const removed = [];
  for (const [key, value] of Object.entries(cleaned)) {
    if (value !== 'clear') continue;
    for (const pattern of paths[key] || []) {
      for (const target of expandWildcard(pattern)) {
        try {
          fs.rmSync(target, { recursive: true, force: true });
          removed.push(target);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
  }
  return removed;
}

module.exports = { KEYS, cleanStoragePolicy, storagePaths, clearStorage, expandWildcard };
