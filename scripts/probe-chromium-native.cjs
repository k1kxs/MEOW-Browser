const { chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { collectIdentity, expectedUpload } = require('./probe-built-identity.cjs');
const { collectCanvas, transformAlpha, region } = require('./probe-built-canvas-matrix.cjs');
const { decodePng } = require('../test/helpers/canvas-png.cjs');
const { findChrome } = require('../src/browser.cjs');
const { chromiumIdentityEnvironment } = require('../src/native-identity.cjs');

async function run() {
  const control = process.argv.includes('--stock-control');
  const testTimezone = process.argv.includes('--timezone');
  const executable = control ? findChrome() : path.resolve(process.argv[2] || '');
  assert.ok(control || process.argv[2], 'Pass the compiled Chromium executable, or --stock-control for a deliberately failing stock control');
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-native-'));
  const report = { passed: false, stockControl: control, executable, testTimezone, runs: [], checks: [],
    scope: 'Compiled native geometry/audio/upload/8-bit Canvas operations; not full Octium parity',
    limitations: ['No hardware/locale/media spoofing or proxy audit in this fixture',
      'Canvas PNG and 8-bit surfaces only; HDR/float16, alternate encoders and transferred canvases unverified',
      'No live authenticated Octium differential measurement'] };
  let secondOrigin;
  const source = `async function collect(){return {identity:await (${collectIdentity.toString()})(),canvas:await (${collectCanvas.toString()})(true),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}}`;
  const handler = (req, res) => {
    if (req.url === '/report') { req.resume(); req.on('end', () => res.end('ok')); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', req.url.endsWith('.js') ? 'application/javascript' : 'text/html');
    if (req.url === '/worker.js') return res.end(`${source};collect().then(data=>postMessage({data}),error=>postMessage({error:String(error)}));`);
    if (req.url === '/shared-worker.js') return res.end(`${source};onconnect=({ports:[port]})=>{
      collect().then(data=>port.postMessage({data}),error=>port.postMessage({error:String(error)}));
    };`);
    if (req.url === '/service-worker.js') return res.end(`${source};
      addEventListener('install',event=>event.waitUntil(skipWaiting()));
      addEventListener('activate',event=>event.waitUntil(clients.claim()));
      addEventListener('message',event=>{
        const port=event.ports[0];
        event.waitUntil(collect().then(data=>port.postMessage({data}),error=>port.postMessage({error:String(error)})));
      });`);
    if (req.url === '/frame') return res.end(`<body><script>${source};collect().then(data=>parent.postMessage({kind:'orbit-frame',data},'*'),error=>parent.postMessage({kind:'orbit-frame',error:String(error)},'*'))</script>`);
    res.end(`<body><script>${source};(async()=>{
      const framed=new Promise((resolve,reject)=>addEventListener('message',e=>{
        if(e.origin!==${JSON.stringify(secondOrigin)}||e.data?.kind!=='orbit-frame')return;
        e.data.error?reject(new Error(e.data.error)):resolve(e.data.data);
      }));
      const frame=document.createElement('iframe');frame.src=${JSON.stringify(secondOrigin + '/frame')};document.body.append(frame);
      const worker=new Worker('/worker.js');const worked=new Promise((resolve,reject)=>{
        worker.onmessage=e=>{worker.terminate();e.data.error?reject(new Error(e.data.error)):resolve(e.data.data)};
        worker.onerror=e=>reject(new Error(e.message));
      });
      const shared=new SharedWorker('/shared-worker.js');
      const sharedResult=new Promise((resolve,reject)=>{
        shared.onerror=e=>reject(new Error(e.message || 'Shared worker failed'));
        shared.port.onmessage=e=>{shared.port.close();e.data.error?reject(new Error(e.data.error)):resolve(e.data.data)};
      });
      const serviceResult=(async()=>{
        await navigator.serviceWorker.register('/service-worker.js');
        const registration=await navigator.serviceWorker.ready;
        const channel=new MessageChannel();
        return await new Promise((resolve,reject)=>{
          channel.port1.onmessage=e=>{channel.port1.close();e.data.error?reject(new Error(e.data.error)):resolve(e.data.data)};
          registration.active.postMessage('collect',[channel.port2]);
        });
      })();
      const [top,frameResult,workerResult,sharedWorker,serviceWorker]=
        await Promise.all([collect(),framed,worked,sharedResult,serviceResult]);
      return {top,frame:frameResult,worker:workerResult,sharedWorker,serviceWorker};
    })().then(data=>({data}),error=>({error:String(error)})).then(result=>fetch('/report',{method:'POST',body:JSON.stringify(result)}));</script>`);
  };
  const servers = [http.createServer(handler), http.createServer(handler)];
  const settings = [ { name: 'disabled' }, { name: 'geometry', geometry: true },
    { name: 'webgl', webgl: true }, { name: 'audio', audio: true }, { name: 'canvas', canvas: true },
    { name: 'combined', geometry: true, webgl: true, audio: true, canvas: true },
    { name: 'restart', geometry: true, webgl: true, audio: true, canvas: true }, { name: 'unset', unset: true } ];
  if (testTimezone) settings.push({ name: 'invalid-timezone', timezone: 'Orbit/Invalid' });
  const canvasConfig = { startRow: 0, startColumn: 0, maxCandidates: 3, delta: 1 };
  const check = (name, action) => {
    try { action(); report.checks.push({ name, passed: true }); }
    catch (error) { report.checks.push({ name, passed: false, error: error.message }); }
  };
  try {
    for (const server of servers) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${servers[0].address().port}`;
    secondOrigin = `http://localhost:${servers[1].address().port}`;
    async function observe(variant) {
      const config = { 'orbit.geometry.enabled': !!variant.geometry, 'orbit.geometry.factor': 1.0001,
        'orbit.audio.enabled': !!variant.audio, 'orbit.audio.offset': 1.5,
        'orbit.webgl.enabled': !!variant.webgl, 'orbit.webgl.factor': 1.1,
        'orbit.canvas.enabled': !!variant.canvas, 'orbit.canvas.startRow': 0, 'orbit.canvas.startColumn': 0,
        'orbit.canvas.maxCandidates': 3, 'orbit.canvas.delta': 1 };
      const env = chromiumIdentityEnvironment(variant.unset ? undefined : config);
      if (variant.timezone) env.ORBIT_CHROMIUM_TIMEZONE = variant.timezone;
      const browser = await chromium.launch({ executablePath: executable, headless: true,
        env,
        args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--site-per-process'] });
      try {
        report.version ||= browser.version();
        const page = await browser.newPage();
        const [request] = await Promise.all([
          page.waitForRequest(req => req.url() === origin + '/report' && req.method() === 'POST', { timeout: 60000 }),
          page.goto(origin),
        ]);
        const observed = request.postDataJSON();
        assert.ok(!observed.error, observed.error);
        assert.deepEqual(Object.keys(observed.data), ['top', 'frame', 'worker', 'sharedWorker', 'serviceWorker']);
        for (const context of Object.values(observed.data)) {
          if (context.identity.audio) for (const audio of Object.values(context.identity.audio)) {
            audio.sha256 = crypto.createHash('sha256').update(Buffer.from(audio.samples, 'base64')).digest('hex');
            delete audio.samples;
          }
        }
        const cdp = await browser.newBrowserCDPSession();
        let frameIsOutOfProcess;
        try {
          const { targetInfos } = await cdp.send('Target.getTargets');
          frameIsOutOfProcess = targetInfos.some(target => target.type === 'iframe' && target.url === secondOrigin + '/frame');
        } finally { await cdp.detach(); }
        return { settings: variant, config: JSON.parse(env.ORBIT_CHROMIUM_IDENTITY || 'null'),
          contexts: observed.data, frameIsOutOfProcess };
      } finally { await browser.close(); }
    }
    report.runs.push(await observe(settings[0]));
    const hostTimezone = report.runs[0].contexts.top.timezone;
    if (testTimezone) {
      const zone = hostTimezone === 'Asia/Tokyo' ? 'America/New_York' : 'Asia/Tokyo';
      for (const variant of settings) if (['combined', 'restart'].includes(variant.name)) variant.timezone = zone;
    }
    for (const variant of settings.slice(1)) report.runs.push(await observe(variant));
    // Separate browser processes must keep their own configuration even when
    // enabled and disabled profiles are both collecting at the same time.
    const simultaneous = await Promise.allSettled([observe(settings[0]), observe(settings[5])]);
    for (const outcome of simultaneous) if (outcome.status === 'rejected') throw outcome.reason;
    report.parallelRuns = simultaneous.map(outcome => outcome.value);
    const baseline = report.runs[0].contexts;
    function rectangle(value) {
      const factor = Math.fround(1.0001);
      const x = Math.fround(value.x * factor), y = Math.fround(value.y * factor);
      const width = Math.fround(value.width * factor), height = Math.fround(value.height * factor);
      const w = width > 2 ** -20 ? width : 0, h = height > 2 ** -20 ? height : 0;
      return { x, y, width: w, height: h, top: y, right: x + w, bottom: y + h, left: x };
    }
    for (const run of [...report.runs, ...report.parallelRuns]) {
      const name = report.parallelRuns.includes(run) ? 'concurrent/' + run.settings.name : run.settings.name;
      check(`${name}/out-of-process-frame`, () => assert.equal(run.frameIsOutOfProcess, true));
      if (testTimezone) for (const [realm, result] of Object.entries(run.contexts)) {
        const expected = run.settings.name === 'invalid-timezone' ? hostTimezone : run.settings.timezone ?? hostTimezone;
        check(`${name}/${realm}/timezone`, () => assert.equal(result.timezone, expected));
      }
    }
    for (const run of report.runs) for (const [realm, result] of Object.entries(run.contexts)) {
      const label = `${run.settings.name}/${realm}`;
      const identity = result.identity, original = baseline[realm].identity;
      if (identity.geometry) {
        check(`${label}/geometry`, () => {
          const expected = structuredClone(original.geometry.first);
          if (run.settings.geometry) for (const key of ['element', 'range', 'hidden', 'elementList', 'rangeList', 'hiddenList']) {
            expected[key] = Array.isArray(expected[key]) ? expected[key].map(rectangle) : rectangle(expected[key]);
          }
          assert.deepEqual(identity.geometry.first, expected);
          assert.deepEqual(identity.geometry.first, identity.geometry.second);
        });
      }
      if (identity.audio) for (const [type, audio] of Object.entries(identity.audio)) {
        check(`${label}/audio/${type}`, () => {
          assert.equal(audio.rate, original.audio[type].rate); assert.equal(audio.nonFinite, 0);
          if (run.settings.audio && ['square', 'sawtooth', 'triangle'].includes(type)) assert.notEqual(audio.sha256, original.audio[type].sha256);
          else if (!run.settings.audio || type === 'custom') assert.equal(audio.sha256, original.audio[type].sha256);
        });
      }
      for (const [version, gl] of Object.entries(identity.webgl)) {
        for (const upload of gl.uploads) check(`${label}/${version}/${upload.name}`, () => {
          assert.equal(upload.error, 0); assert.equal(upload.after, upload.before);
          if (upload.uploaded !== null) assert.equal(upload.uploaded, expectedUpload(upload, run.settings.webgl ? 1.1 : 1));
        });
        check(`${label}/${version}/render`, () => {
          assert.equal(gl.drawError, 0);
          if (run.settings.webgl) assert.notEqual(gl.rendered, original.webgl[version].rendered);
          else assert.equal(gl.rendered, original.webgl[version].rendered);
        });
      }
      for (const [kind, canvas] of Object.entries(result.canvas)) {
        const originalCanvas = baseline[realm].canvas[kind];
        const expectedPixels = pixels => run.settings.canvas ? transformAlpha(pixels, canvasConfig) : pixels;
        const expected = expectedPixels(originalCanvas.first);
        if (['opaquePixels', 'offscreenOpaquePixels'].includes(kind)) {
          const row = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 64, 128, 192, 255];
          check(`${label}/${kind}/known-pixels`, () => assert.deepEqual(canvas.first, [...row, ...row, ...row]));
        }
        if (kind === 'opaque') {
          // Mixed-alpha putImageData on an alpha-disabled surface can switch
          // backing stores on a repeated read. Check each stage against the
          // corresponding disabled-policy pixels, including the drawn copy.
          for (const stage of ['first', 'second', 'afterExport', 'drawnCopy']) {
            check(`${label}/${kind}/readback/${stage}`, () => assert.deepEqual(canvas[stage], expectedPixels(originalCanvas[stage])));
          }
          for (const [name, box] of [['clipped', [1, 1, 3, 2]], ['outside', [-1, -1, 3, 3]]]) {
            check(`${label}/${kind}/readback/${name}`, () => {
              const before = region(originalCanvas.first, ...box);
              const after = region(expected, ...box);
              const pixels = originalCanvas[name].map((value, index) => value + after[index] - before[index]);
              assert.deepEqual(canvas[name], pixels);
            });
          }
        } else {
          check(`${label}/${kind}/readback`, () => {
            assert.deepEqual(canvas.first, expected); assert.deepEqual(canvas.second, canvas.first);
            assert.deepEqual(canvas.afterExport, canvas.first); assert.deepEqual(canvas.drawnCopy, canvas.first);
            assert.deepEqual(canvas.clipped, region(canvas.first, 1, 1, 3, 2));
            assert.deepEqual(canvas.outside, region(canvas.first, -1, -1, 3, 3));
          });
        }
        for (const format of ['png', 'blob']) if (canvas[format]) check(`${label}/${kind}/${format}`, () => {
          const decoded = decodePng(canvas[format]);
          assert.equal(decoded.width, 4); assert.equal(decoded.height, 3);
          const exported = kind === 'opaque' ? expectedPixels(decodePng(originalCanvas[format]).pixels) : expected;
          for (let i = 0; i < exported.length; i++) {
            if (i % 4 === 3) assert.equal(decoded.pixels[i], exported[i]);
            else assert.ok(Math.abs(decoded.pixels[i] - exported[i]) <= 1, `RGB byte ${i}`);
          }
        });
      }
    }
    const contexts = name => report.runs.find(run => run.settings.name === name).contexts;
    check('fresh-process-restart', () => assert.deepEqual(contexts('restart'), contexts('combined')));
    check('unset-is-disabled', () => assert.deepEqual(contexts('unset'), baseline));
    check('concurrent-disabled-profile', () => assert.deepEqual(report.parallelRuns[0].contexts, baseline));
    check('concurrent-enabled-profile', () => assert.deepEqual(report.parallelRuns[1].contexts, contexts('combined')));
    report.passed = report.checks.every(item => item.passed);
  } catch (error) { report.error = error.stack; }
  finally {
    for (const server of servers) { server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve)); }
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, stockControl: control, version: report.version,
    checks: report.checks.length, failures: report.checks.filter(item => !item.passed).map(item => item.name),
    error: report.error, report: path.join(directory, 'evidence.json') }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
