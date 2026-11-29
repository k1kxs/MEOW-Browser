// Helpers for driving the real portable executable through CDP.
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright-core');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitEndpoint(port, timeout) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return await response.json();
      lastError = new Error('status ' + response.status);
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('CDP endpoint did not appear: ' + (lastError && lastError.message));
}

function api(page, channel, payload) {
  return page.evaluate(async ({ channel, payload }) => {
    const result = await window.orbit.call(channel, payload);
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }, { channel, payload });
}

async function launchPortable({ executable, dataDir, env = {}, args = [], timeout = 90000 }) {
  const port = await freePort();
  // Strip developer variables inherited from the shell, but keep whatever the
  // individual test passes explicitly.
  const base = { ...process.env };
  delete base.ELECTRON_RUN_AS_NODE;
  delete base.ORBIT_CHROMIUM_ARCHIVE;
  delete base.ORBIT_CHROMIUM_DIR;
  delete base.ORBIT_DISABLE_LOCAL_PROVISION;
  const environment = { ...base, ORBIT_DATA_DIR: dataDir, ...env };
  const child = spawn(executable, [`--remote-debugging-port=${port}`, ...args],
    { env: environment, windowsHide: true, stdio: 'ignore' });
  let browser = null;
  try {
    await waitEndpoint(port, timeout);
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    const context = browser.contexts()[0] || await browser.newContext();
    let page = context.pages()[0];
    if (!page) page = await context.newPage();
    await page.waitForSelector('#create', { timeout });
    return {
      port, child, browser, page,
      api: (channel, payload) => api(page, channel, payload),
      async close() {
        try { await page.close(); } catch { /* already closed */ }
        try { await browser.close(); } catch { /* already closed */ }
        const deadline = Date.now() + 30000;
        while (child.exitCode === null && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (child.exitCode === null) {
          try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
        }
      },
    };
  } catch (error) {
    try { if (browser) await browser.close(); } catch { /* ignored */ }
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    throw error;
  }
}

function serveLocalPage() {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><html><head><title>Orbit local check</title></head>'
      + '<body><h1 id="marker">LOCAL-PAGE-OK</h1></body></html>');
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      origin: 'http://127.0.0.1:' + server.address().port + '/',
      close: () => new Promise(done => server.close(done)),
    }));
  });
}

function profileDataDirectory(dataDir, profileId) {
  return path.join(dataDir, 'browser-profiles', profileId);
}

// Reads the DevTools endpoint of a running managed Chromium profile.
async function attachProfile(dataDir, profileId, timeout = 30000) {
  const directory = profileDataDirectory(dataDir, profileId);
  const real = fs.realpathSync.native(directory);
  const file = path.join(real, 'DevToolsActivePort');
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const [port, endpoint] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
      if (port && endpoint) {
        return await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, {
          timeout: Math.max(1, Math.min(3000, deadline - Date.now())),
        });
      }
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Profile DevTools endpoint did not become available', { cause: lastError });
}

async function pagesOn(browser) {
  const pages = [];
  for (const context of browser.contexts()) {
    for (const page of context.pages()) pages.push(page);
  }
  return pages;
}

function engineProcesses(engineDirectory) {
  // A single-quoted PowerShell wildcard keeps Windows backslashes literal.
  const pattern = engineDirectory.replace(/'/g, "''") + '*';
  const script = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | "
    + "Where-Object { $_.ExecutablePath -like '" + pattern + "' } | "
    + 'Select-Object ProcessId, ExecutablePath | ConvertTo-Json -Compress';
  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  const trimmed = output.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function junctionFor(directory) {
  const real = fs.realpathSync.native(directory);
  const key = crypto.createHash('sha256').update(real).digest('hex').slice(0, 32);
  return path.join(process.env.LOCALAPPDATA, 'Orbit', 'Paths', key);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

module.exports = { freePort, api, launchPortable, serveLocalPage, profileDataDirectory, attachProfile,
  pagesOn, engineProcesses, junctionFor, sha256File };
