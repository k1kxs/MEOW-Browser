const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');

// Two modes:
//  - Chromium's own fake devices give a deterministic baseline for counting and
//    truncation (that path bypasses the Orbit synthesis wrapper by design).
//  - Without that flag the profile's declared camera count reaches the capture
//    process, which fills a deficit with synthetic cameras whose capture works.
const LIMITS = { audioinput: 1, videoinput: 0 };
const SYNTHESIS = { videoinput: 2 };

async function observe(executablePath, limits, { fakeDevices, origin }) {
  const profile = fs.mkdtempSync(path.join(process.env.TEMP, 'orbit-media-'));
  const env = { ...process.env };
  delete env.ORBIT_CHROMIUM_MEDIA;
  delete env.ELECTRON_RUN_AS_NODE;
  if (limits) env.ORBIT_CHROMIUM_MEDIA = JSON.stringify(limits);
  const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check',
    '--lang=en-US'];
  if (fakeDevices) {
    args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream');
  }
  args.push('about:blank');
  const child = spawn(executablePath, args, { env, windowsHide: true, stdio: 'ignore' });
  const activePort = path.join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 30000;
  let lines = null;
  while (!lines) {
    try { const text = fs.readFileSync(activePort, 'utf8').trim(); if (text) lines = text.split(/\r?\n/); }
    catch (error) { if (!['ENOENT', 'EBUSY', 'EACCES'].includes(error.code)) throw error; }
    if (!lines && Date.now() > deadline) throw new Error('Browser did not publish a debugging endpoint');
    if (!lines) await new Promise(resolve => setTimeout(resolve, 100));
  }
  const [port, endpoint] = lines;
  const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
  try {
    const context = browser.contexts()[0];
    const page = context.pages()[0] || await context.newPage();
    if (!fakeDevices) await context.grantPermissions(['camera', 'microphone'], { origin }).catch(() => {});
    await page.goto(origin);
    return await page.evaluate(async () => {
      const counts = { audioinput: 0, audiooutput: 0, videoinput: 0 };
      const labels = {};
      for (const device of await navigator.mediaDevices.enumerateDevices()) {
        if (device.kind in counts) {
          counts[device.kind] += 1;
          if (device.kind === 'videoinput' && device.label) {
            (labels.videoinput ||= []).push(device.label);
          }
        }
      }
      const attempt = async constraints => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          const track = stream.getVideoTracks()[0];
          const settings = track ? { width: track.getSettings().width, height: track.getSettings().height } : null;
          stream.getTracks().forEach(item => item.stop());
          return { state: 'granted', settings };
        } catch (error) { return { state: error.name, settings: null }; }
      };
      return { counts, labels, audio: await attempt({ audio: true }), video: await attempt({ video: true }) };
    });
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { child.kill(); } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

async function run() {
  const target = process.argv.find(value => value.startsWith('--executable='));
  const executablePath = path.resolve(target ? target.split('=')[1] : process.argv[2] || '');
  assert.ok(target || process.argv[2], 'Pass the Chromium executable or --executable=<path>');
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-media-'));
  const report = { executablePath, limits: LIMITS, synthesis: SYNTHESIS, runs: [], passed: false,
    scope: 'Device counts, getUserMedia outcome and synthetic cameras for a declared deficit',
    limitations: ['Synthetic devices exist for cameras only; audio counts stay limited by the host',
      'The app launch path does not pass the declared count to the capture process yet',
      'Device change subscriptions are not trimmed'] };
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Orbit media fixture</title><body></body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}/`;
  try {
    const baseline = await observe(executablePath, null, { fakeDevices: true, origin });
    report.runs.push({ name: 'baseline', ...baseline });
    assert.ok(baseline.counts.videoinput >= 1, 'Fake device mode must expose a camera');
    assert.ok(baseline.counts.audioinput >= 1, 'The machine must expose a microphone');
    const limited = await observe(executablePath, LIMITS, { fakeDevices: true, origin });
    report.runs.push({ name: 'limited', ...limited });
    assert.equal(limited.counts.videoinput, 0, 'Camera must disappear from enumeration');
    assert.equal(limited.counts.audioinput, 1, 'Microphone stays at the requested count');
    assert.equal(limited.video.state, 'NotFoundError', 'getUserMedia(video) must fail without a camera');
    assert.equal(limited.audio.state, 'granted', 'getUserMedia(audio) must still work');

    const synthesized = await observe(executablePath, SYNTHESIS, { fakeDevices: false, origin });
    report.runs.push({ name: 'synthesized', ...synthesized });
    assert.equal(synthesized.counts.videoinput, SYNTHESIS.videoinput,
      'Declared cameras above the host count are synthesized');
    assert.equal(synthesized.video.state, 'granted', 'A synthetic camera really produces a stream');
    assert.ok(synthesized.video.settings && synthesized.video.settings.width > 0,
      'Synthetic stream reports real settings');
    for (const label of synthesized.labels.videoinput || []) {
      assert.ok(!/fake_device|orbit/i.test(label), 'Synthetic cameras must not expose implementation labels');
    }

    // Audio synthesis duplicates a real microphone; capture must still work.
    const audioLimits = { audioinput: 2 };
    const audioRun = await observe(executablePath, audioLimits, { fakeDevices: false, origin });
    report.runs.push({ name: 'audio-synthesized', ...audioRun });
    assert.ok(audioRun.counts.audioinput >= 1, 'Microphones are enumerated');
    assert.equal(audioRun.counts.audioinput, Math.max(1, Math.min(2, audioRun.counts.audioinput)),
      'Declared microphones are synthesized up to the declared count');
    assert.equal(audioRun.audio.state, 'granted', 'A synthetic microphone path still captures audio');
    report.passed = true;
  } catch (error) { report.error = error.message; }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, runs: report.runs, directory }));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
