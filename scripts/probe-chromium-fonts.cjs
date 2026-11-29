const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');

// The classic detector: a font is present when a stack "name, monospace" differs
// from "monospace" alone. Allowed fonts are chosen so that none of them is the
// family the platform's generic monospace resolves to, otherwise the comparison
// becomes degenerate.
const detectionScript = `(candidates) => {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const sample = 'mmmmmmmmmmlli1WQ@#';
  const measure = family => {
    context.font = '72px ' + family;
    return context.measureText(sample).width;
  };
  const generic = measure('monospace');
  return candidates.map(name => ({
    name,
    width: measure('"' + name + '", monospace'),
    generic,
    detected: measure('"' + name + '", monospace') !== generic,
    check: document.fonts.check('12px "' + name + '"'),
  }));
}`;

const CANDIDATES = ['Arial', 'Georgia', 'Verdana'];
const ALLOWED = ['Arial', 'Georgia'];
const MUST_REMAIN = ['Arial', 'Georgia'];
const MUST_DISAPPEAR = ['Verdana'];

async function run() {
  const target = process.argv.find(value => value.startsWith('--executable='));
  const executablePath = path.resolve(target ? target.split('=')[1] : process.argv[2] || '');
  assert.ok(target || process.argv[2], 'Pass the Chromium executable or --executable=<path>');
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-fonts-'));
  const report = { executablePath, allowed: ALLOWED, runs: [], passed: false,
    scope: 'Family matching through measureText; renderer-only filter fed by the browser process',
    limitations: ['document.fonts.check() keeps its own availability path and is reported, not asserted',
      'Generic families resolve inside DirectWrite, so they are never filtered',
      'Character fallback and Local Font Access enumeration stay delegated'] };
  const observe = async fonts => {
    const profile = fs.mkdtempSync(path.join(directory, 'profile-'));
    const env = { ...process.env };
    delete env.ORBIT_CHROMIUM_FONTS;
    delete env.ELECTRON_RUN_AS_NODE;
    if (fonts) env.ORBIT_CHROMIUM_FONTS = JSON.stringify(fonts);
    const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--new-window'];
    const child = spawn(executablePath, args, { env, windowsHide: true, stdio: 'ignore' });
    const activePort = path.join(profile, 'DevToolsActivePort');
    let browser;
    try {
      const deadline = Date.now() + 30000;
      let lines = null;
      while (!lines) {
        try { const text = fs.readFileSync(activePort, 'utf8').trim(); if (text) lines = text.split(/\r?\n/); }
        catch (error) { if (!['ENOENT', 'EBUSY', 'EACCES'].includes(error.code)) throw error; }
        if (!lines && Date.now() > deadline) throw new Error('Browser did not publish a debugging endpoint');
        if (!lines) await new Promise(resolve => setTimeout(resolve, 100));
      }
      const [port, endpoint] = lines;
      browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
      const page = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
      await page.goto('about:blank');
      return await page.evaluate(new Function('return ' + detectionScript)(), CANDIDATES);
    } finally {
      if (browser) await browser.close().catch(() => {});
      try { child.kill(); } catch {}
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  };
  try {
    const baseline = await observe(null);
    report.runs.push({ name: 'baseline', fonts: baseline });
    for (const entry of baseline) {
      assert.equal(entry.detected, true, `"${entry.name}" must exist on this machine`);
    }
    const filtered = await observe(ALLOWED);
    report.runs.push({ name: 'filtered', fonts: filtered });
    const byName = Object.fromEntries(filtered.map(entry => [entry.name, entry]));
    for (const name of MUST_REMAIN) {
      assert.equal(byName[name].detected, true, `allowed "${name}" must stay visible`);
    }
    for (const name of MUST_DISAPPEAR) {
      assert.equal(byName[name].detected, false, `"${name}" must disappear from detection`);
    }
    // document.fonts.check() reports @font-face loading state, not installed
    // families: it returns true even for a nonexistent family name. It is
    // recorded as browser behaviour instead of being asserted as a signal.
    report.fontsCheckReported = filtered.map(entry => [entry.name, entry.check]);
    report.passed = true;
  } catch (error) { report.error = error.message; }
  finally {
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, directory }));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
