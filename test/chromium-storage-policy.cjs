const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright-core');

const CLEAR_ALL = { cookies: 'clear', localStorage: 'clear', indexedDB: 'clear', serviceWorkers: 'clear', cache: 'clear', history: 'clear' };

async function run() {
  const root = path.resolve(__dirname, '..');
  const data = process.env.ORBIT_TEST_DATA_DIR
    ? path.resolve(process.env.ORBIT_TEST_DATA_DIR)
    : createResultsDirectory(path.join(root, 'test-results', 'chromium-storage-'));
  const server = http.createServer((request, response) => {
    if (request.url === '/sw.js') {
      response.setHeader('Content-Type', 'text/javascript');
      return response.end('self.addEventListener("install", () => self.skipWaiting());');
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Orbit storage fixture</title><body>page</body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env, ORBIT_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.ORBIT_EXECUTABLE || undefined;
  const app = await electron.launch({ args: executablePath ? [] : [root], executablePath, env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('#create');
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }, { channel, payload });
    const status = await api('engine-status');
    assert.equal(status.chromium.ready, true, 'Install the pinned Chromium runtime first');

    const connect = async id => {
      const directory = path.join(data, 'browser-profiles', id);
      const deadline = Date.now() + 20000;
      while (!fs.existsSync(path.join(directory, 'DevToolsActivePort')) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const [port, endpoint] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
      const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
      const tab = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
      await tab.goto(origin, { timeout: 20000 });
      return { browser, tab };
    };
    const writeStorage = async tab => tab.evaluate(async () => {
      localStorage.setItem('orbit-storage', 'value');
      document.cookie = 'orbit-cookie=1; Path=/; Max-Age=3600';
      const cache = await caches.open('orbit-cache');
      await cache.put('/orbit-entry', new Response('cached'));
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('orbit-idb', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('store');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('store', 'readwrite');
          tx.objectStore('store').put('value', 'key');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      });
      await navigator.serviceWorker.register('/sw.js');
    });
    const readStorage = async tab => tab.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      const cacheNames = await caches.keys();
      let cached = null;
      if (cacheNames.includes('orbit-cache')) {
        const cache = await caches.open('orbit-cache');
        cached = (await cache.match('/orbit-entry')) ? 'cached' : null;
      }
      const indexed = await new Promise((resolve, reject) => {
        const open = indexedDB.open('orbit-idb', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('store');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('store', 'readonly');
          const get = tx.objectStore('store').get('key');
          get.onsuccess = () => { db.close(); resolve(get.result ?? null); };
          get.onerror = () => { db.close(); reject(get.error); };
        };
      });
      return {
        local: localStorage.getItem('orbit-storage'),
        indexed,
        cookie: document.cookie.includes('orbit-cookie=1'),
        registrations: registrations.length,
        cacheNames,
        cached,
      };
    });

    const historySeen = id => {
      const root = path.join(data, 'browser-profiles', id, 'Default');
      const needle = Buffer.from(':' + new URL(origin).port + '/');
      for (const name of ['History', 'History-wal', 'History-journal']) {
        const file = path.join(root, name);
        if (!fs.existsSync(file)) continue;
        if (fs.readFileSync(file).includes(needle)) return true;
      }
      return false;
    };
    const historyPresent = id => {
      const root = path.join(data, 'browser-profiles', id, 'Default');
      return ['History', 'History-wal', 'History-journal', 'Visited Links']
        .some(name => fs.existsSync(path.join(root, name)));
    };
    const cleared = await api('save', { name: 'Storage cleared', engine: 'chromium', startUrl: origin, storagePolicy: CLEAR_ALL });
    assert.deepEqual(cleared.storagePolicy, CLEAR_ALL);
    await api('launch', cleared.id);
    let session = await connect(cleared.id);
    await writeStorage(session.tab);
    const beforeStop = await readStorage(session.tab);
    assert.equal(beforeStop.local, 'value');
    assert.equal(beforeStop.registrations >= 1, true);
    await session.browser.close().catch(() => {});
    await api('stop', cleared.id);
    assert.equal(historyPresent(cleared.id), false, 'history database is removed by the policy');
    await api('launch', cleared.id);
    session = await connect(cleared.id);
    const afterClear = await readStorage(session.tab);
    await session.browser.close().catch(() => {});
    await api('stop', cleared.id);
    assert.deepEqual(afterClear, { local: null, indexed: null, cookie: false, registrations: 0, cacheNames: [], cached: null },
      'clear policy must remove cookies, local storage, service workers and cache');

    const kept = await api('save', { name: 'Storage kept', engine: 'chromium', startUrl: origin });
    await api('launch', kept.id);
    session = await connect(kept.id);
    await writeStorage(session.tab);
    await session.browser.close().catch(() => {});
    await api('stop', kept.id);
    await api('launch', kept.id);
    session = await connect(kept.id);
    const afterKeep = await readStorage(session.tab);
    await session.browser.close().catch(() => {});
    await api('stop', kept.id);
    assert.equal(afterKeep.local, 'value', 'keep policy preserves local storage');
    assert.equal(afterKeep.indexed, 'value', 'keep policy preserves indexeddb');
    assert.equal(afterKeep.cookie, true, 'keep policy preserves cookies');
    assert.equal(afterKeep.registrations >= 1, true, 'keep policy preserves service workers');
    assert.equal(historySeen(kept.id), true, 'keep policy preserves the history database');
    assert.equal(historyPresent(cleared.id), false, 'clear policy removed the history files');

    fs.writeFileSync(path.join(data, 'storage-result.json'),
      JSON.stringify({ passed: true, beforeStop, afterClear, afterKeep }, null, 2));
    console.log('PASS profile storage policy. Evidence:', data);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
