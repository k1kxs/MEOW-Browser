const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright-core');
const { findChrome } = require('../src/browser.cjs');
const { chromiumIdentityEnvironment } = require('../src/native-identity.cjs');

async function run() {
  const stock = process.argv.includes('--stock-control');
  assert.ok(stock || process.argv[2], 'Pass the Chromium executable or --stock-control');
  const executablePath = stock ? findChrome() : path.resolve(process.argv[2]);
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-device-'));
  const report = { stock, executablePath, runs: [], passed: false };
  const navigatorValues = '({hardwareConcurrency:navigator.hardwareConcurrency,deviceMemoryGb:navigator.deviceMemory})';
  const server = http.createServer((req, res) => {
    res.setHeader('Accept-CH', 'Sec-CH-Device-Memory');
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/worker.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(`postMessage(${navigatorValues});`);
    }
    if (req.url === '/hint') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ memory: req.headers['sec-ch-device-memory'] ?? null }));
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Orbit device identity</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function observe(config) {
    const env = chromiumIdentityEnvironment(undefined, process.env, config ?? undefined);
    const browser = await chromium.launch({ executablePath, headless: true, env, args: ['--site-per-process'] });
    try {
      const page = await browser.newPage();
      await page.goto(origin);
      const top = await page.evaluate(navigatorValues);
      const hint = await page.evaluate(() => fetch('/hint').then(response => response.json()));
      const worker = await page.evaluate(() => new Promise((resolve, reject) => {
        const worker = new Worker('/worker.js');
        worker.onmessage = event => { worker.terminate(); resolve(event.data); };
        worker.onerror = event => reject(new Error(event.message));
      }));
      const frameUrl = `http://localhost:${server.address().port}/frame`;
      const frame = await page.evaluate(url => new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.onload = resolve; frame.onerror = reject; frame.src = url; document.body.append(frame);
      }).then(() => true), frameUrl).then(() => page.frame({ url: frameUrl }).evaluate(navigatorValues));
      return { config, version: browser.version(), top, frame, worker, hint };
    } finally { await browser.close(); }
  }
  try {
    const baseline = await observe(null);
    report.runs.push(baseline);
    assert.ok(baseline.hint.memory, 'Loopback server did not receive the negotiated memory hint');
    assert.equal(Number(baseline.hint.memory), baseline.top.deviceMemoryGb);
    const config = { hardwareConcurrency: baseline.top.hardwareConcurrency === 6 ? 12 : 6,
      deviceMemoryGb: baseline.top.deviceMemoryGb === 4 ? 8 : 4 };
    for (const run of await Promise.all([observe(config), observe(null)])) report.runs.push(run);
    for (const [run, expected] of [[report.runs[1], config], [report.runs[2], baseline.top]]) {
      for (const realm of ['top', 'worker', 'frame']) assert.deepEqual(run[realm], expected, realm);
      assert.equal(Number(run.hint.memory), expected.deviceMemoryGb, 'HTTP memory hint');
    }
    report.passed = true;
  } catch (error) { report.error = error.message; }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, directory }));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
