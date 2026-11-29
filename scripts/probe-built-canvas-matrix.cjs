const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { NETWORK_PREFS, unpackConfig } = require('../src/native-engine.cjs');
const { decodePng } = require('../test/helpers/canvas-png.cjs');

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Executed as ordinary site JavaScript, not privileged evaluation or injected
// getters. The same source is served to top-level, cross-origin and worker pages.
async function collectCanvas(includeOpaquePixels = false) {
  const width = 4, height = 3;
  const source = [0, 20, 255, 40, 50, 0, 255, 80, 90, 100, 110, 120]
    .flatMap((alpha, i) => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [64, 128, 192]][i % 4].concat(alpha));
  const blob64 = async blob => {
    if (!blob) throw new Error('Null PNG blob');
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  };
  async function read(offscreen, opaque, opaquePixels = false) {
    const canvas = offscreen ? new OffscreenCanvas(width, height) : document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { alpha: !opaque });
    const image = context.createImageData(width, height);
    image.data.set(opaquePixels ? source.map((byte, index) => index % 4 === 3 ? 255 : byte) : source);
    context.putImageData(image, 0, 0);
    const full = () => [...context.getImageData(0, 0, width, height).data];
    const first = full(), second = full();
    const clipped = [...context.getImageData(1, 1, 3, 2).data];
    const outside = [...context.getImageData(-1, -1, 3, 3).data];
    const png = offscreen ? await blob64(await canvas.convertToBlob({ type: 'image/png' })) :
      canvas.toDataURL('image/png').split(',')[1];
    const blob = offscreen ? null :
      await blob64(await new Promise(resolve => canvas.toBlob(resolve, 'image/png')));
    // Drawing the source into a fresh surface distinguishes copy-only readback
    // from accidentally mutating the live rendering surface.
    const copy = offscreen ? new OffscreenCanvas(width, height) : document.createElement('canvas');
    copy.width = width; copy.height = height;
    const copyContext = copy.getContext('2d', { alpha: !opaque });
    copyContext.drawImage(canvas, 0, 0);
    return { first, second, clipped, outside, afterExport: full(),
      drawnCopy: [...copyContext.getImageData(0, 0, width, height).data], png, blob };
  }
  const result = {};
  if (typeof document !== 'undefined') {
    result.html = await read(false, false);
    result.opaque = await read(false, true);
    if (includeOpaquePixels) result.opaquePixels = await read(false, true, true);
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    result.offscreen = await read(true, false);
    if (includeOpaquePixels) result.offscreenOpaquePixels = await read(true, true, true);
  }
  return result;
}

function transformAlpha(pixels, config) {
  const result = [...pixels];
  let candidates = 0;
  for (let row = config.startRow; row < 3; row++) {
    for (let col = config.startColumn; col < 4; col++) {
      if (candidates === config.maxCandidates) return result;
      const i = (row * 4 + col) * 4 + 3, value = result[i];
      if (!value || value === 255) continue;
      candidates++;
      const sum = value + config.delta;
      if (sum >= 0 && sum <= 255) result[i] = sum;
    }
  }
  return result;
}

function region(pixels, x, y, width, height) {
  const result = [];
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      result.push(...(row < 0 || col < 0 || row >= 3 || col >= 4 ?
        [0, 0, 0, 0] : pixels.slice((row * 4 + col) * 4, (row * 4 + col + 1) * 4)));
    }
  }
  return result;
}

async function run() {
  assert.ok(process.argv[2], 'Usage: node scripts/probe-built-canvas-matrix.cjs <camoufox.exe>');
  const executable = path.resolve(process.argv[2]);
  assert.ok(fs.statSync(executable).isFile());
  const output = path.join(path.dirname(executable), '..', 'canvas-matrix.json');
  const api = await import('camoufox');
  const utils = await import(pathToFileURL(path.join(path.dirname(require.resolve('camoufox')), 'utils.js')).href);
  const base = await api.launchOptions({ executable_path: executable, headless: true, os: 'windows',
    canvas_noise: false, block_webrtc: true, exclude_addons: ['UBO'], locale: 'en-US',
    firefox_user_prefs: NETWORK_PREFS });
  assert.equal(path.resolve(base.executablePath), executable);
  const identity = unpackConfig(base.env);
  let secondOrigin;
  const handler = (req, res) => {
    if (req.url === '/report' && req.method === 'POST') {
      req.resume();
      req.on('end', () => res.end('ok'));
      return;
    }
    res.setHeader('Content-Type', req.url === '/worker.js' ? 'application/javascript' : 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    const source = collectCanvas.toString();
    if (req.url === '/worker.js') return res.end(`(${source})().then(data=>postMessage({data}),error=>postMessage({error:String(error)}));`);
    if (req.url === '/frame') return res.end(`<script>(${source})().then(data=>parent.postMessage({kind:'canvas-frame',data},'*'),error=>parent.postMessage({kind:'canvas-frame',error:String(error)},'*'))</script>`);
    res.end(`<script>
      window.probe=(async()=>{
        const frameResult=new Promise((resolve,reject)=>{
          addEventListener('message',event=>{
            if(event.origin!==${JSON.stringify(secondOrigin)}||event.data?.kind!=='canvas-frame')return;
            event.data.error?reject(new Error(event.data.error)):resolve(event.data.data);
          });
        });
        const frame=document.createElement('iframe');frame.src=${JSON.stringify(secondOrigin + '/frame')};
        document.documentElement.append(frame);
        const worker=new Worker('/worker.js');
        const workerResult=new Promise((resolve,reject)=>{
          worker.onmessage=event=>{worker.terminate();event.data.error?reject(new Error(event.data.error)):resolve(event.data.data)};
          worker.onerror=event=>reject(new Error(event.message));
        });
        return {top:await (${source})(),frame:await frameResult,worker:await workerResult};
      })();
      window.probe.then(data=>({data}),error=>({error:String(error)}))
        .then(result=>fetch('/report',{method:'POST',body:JSON.stringify(result)}));
    </script>`);
  };
  const servers = [http.createServer(handler), http.createServer(handler)];
  const report = { passed: false, executable, executableSha256: await hashFile(executable),
    xulSha256: await hashFile(path.join(path.dirname(executable), 'xul.dll')),
    baselineDisabled: false, fixture: { width: 4, height: 3, alpha: 'transparent and opaque',
      colors: 'red, green, blue, mixed RGB', maxExportRgbRoundingDifference: 1 },
    scope: 'Fresh-process diagnostic native Canvas coverage; no installed runtime/profile changes',
    limitations: ['Not full API coverage: transferred/display OffscreenCanvas, WebGL, other export formats and restricted extraction modes untested',
      'RGB PNG/getImageData rounding is bounded, not byte-identical',
      'No proof of Octium pixel format or full behavioral equivalence'],
    runs: [], checks: [] };
  try {
    for (const server of servers) await new Promise((resolve, reject) => {
      server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
    });
    secondOrigin = `http://127.0.0.1:${servers[1].address().port}`;
    const variants = [
      { name: 'disabled', enabled: false, delta: 3 },
      { name: 'positive', enabled: true, delta: 3 },
      { name: 'negative', enabled: true, delta: -3 },
      { name: 'negative-overflow', enabled: true, delta: -128 },
      { name: 'restart-positive', enabled: true, delta: 3 },
    ];
    for (const variant of variants) {
      const settings = { startRow: 1, startColumn: 1, maxCandidates: 2, ...variant };
      const config = { ...identity };
      for (const key of ['enabled', 'startRow', 'startColumn', 'maxCandidates', 'delta']) {
        config[`orbit.canvas.${key}`] = settings[key];
      }
      const browser = await api.Camoufox({ from_options: { ...base,
        env: { ...base.env, ...utils.getEnvVars(config, 'win', executable) } } });
      try {
        const page = await browser.newPage();
        const origin = `http://127.0.0.1:${servers[0].address().port}`;
        const request = await Promise.all([
          page.waitForRequest(req => req.url() === origin + '/report' && req.method() === 'POST',
            { timeout: 30000 }),
          page.goto(origin),
        ]).then(([request]) => request);
        const result = request.postDataJSON();
        assert.ok(!result.error, result.error);
        for (const context of Object.values(result.data)) {
          for (const measurement of Object.values(context)) {
            const decode = encoded => {
              const decoded = decodePng(encoded);
              assert.equal(decoded.width, 4);
              assert.equal(decoded.height, 3);
              return decoded.pixels;
            };
            measurement.pngPixels = decode(measurement.png);
            measurement.blobPixels = measurement.blob ? decode(measurement.blob) : null;
          }
        }
        report.runs.push({ settings, contexts: result.data });
      } finally { await browser.close(); }
    }
    const check = (name, action) => {
      try { action(); report.checks.push({ name, passed: true }); }
      catch (error) { report.checks.push({ name, passed: false, error: error.message }); }
    };
    const alpha = pixels => pixels.filter((_, i) => i % 4 === 3);
    const baseline = report.runs[0].contexts;
    check('required-contexts-and-controls', () => {
      for (const run of report.runs) {
        assert.deepEqual(Object.keys(run.contexts).sort(), ['frame', 'top', 'worker']);
        for (const name of ['top', 'frame']) {
          assert.deepEqual(Object.keys(run.contexts[name]).sort(), ['html', 'offscreen', 'opaque']);
        }
        assert.deepEqual(Object.keys(run.contexts.worker), ['offscreen']);
      }
      const expected = [0, 20, 255, 40, 50, 0, 255, 80, 90, 100, 110, 120];
      for (const context of Object.values(baseline)) {
        for (const [kind, measurement] of Object.entries(context)) {
          assert.deepEqual(alpha(measurement.first), kind === 'opaque' ? Array(12).fill(255) : expected);
        }
      }
    });
    for (const run of report.runs) {
      for (const [contextName, context] of Object.entries(run.contexts)) {
        for (const [kind, measurement] of Object.entries(context)) {
          const label = `${run.settings.name}/${contextName}/${kind}`;
          const original = baseline[contextName][kind].first;
          const expected = run.settings.enabled ? transformAlpha(original, run.settings) : original;
          check(`${label}/alpha`, () => assert.deepEqual(alpha(measurement.first), alpha(expected)));
          for (const key of ['second', 'afterExport', 'drawnCopy']) {
            if (!measurement[key]) continue;
            check(`${label}/${key}`, () => assert.deepEqual(measurement[key], measurement.first));
          }
          // Gecko's PNG encoder and getImageData use different integer
          // unpremultiplication rounding, also observed with the hook disabled.
          // Do not claim byte-identical RGB across these APIs.
          measurement.exportRgbMaxDifference = {};
          for (const key of ['pngPixels', 'blobPixels']) {
            if (!measurement[key]) continue;
            check(`${label}/${key}/alpha`, () => assert.deepEqual(alpha(measurement[key]), alpha(expected)));
            const differences = measurement[key].map((value, i) =>
              i % 4 === 3 ? 0 : Math.abs(value - measurement.first[i]));
            measurement.exportRgbMaxDifference[key] = Math.max(...differences);
            check(`${label}/${key}/rgb-rounding`, () =>
              assert.ok(measurement.exportRgbMaxDifference[key] <= 1,
                `RGB difference exceeds measured one-byte rounding bound: ${measurement.exportRgbMaxDifference[key]}`));
          }
          check(`${label}/clipped`, () => assert.deepEqual(measurement.clipped, region(measurement.first, 1, 1, 3, 2)));
          check(`${label}/outside`, () => assert.deepEqual(measurement.outside, region(measurement.first, -1, -1, 3, 3)));
          check(`${label}/unchanged-pixels`, () => {
            for (let i = 0; i < original.length; i += 4) {
              if (original[i + 3] === expected[i + 3]) {
                assert.deepEqual(measurement.first.slice(i, i + 4), original.slice(i, i + 4));
              }
            }
          });
        }
      }
    }
    const decodedOnly = contexts => Object.fromEntries(Object.entries(contexts).map(([name, context]) =>
      [name, Object.fromEntries(Object.entries(context).map(([kind, measurement]) =>
        [kind, Object.fromEntries(Object.entries(measurement).filter(([key]) => !['png', 'blob'].includes(key)))]))]));
    check('process-restart-decoded-pixels', () =>
      assert.deepEqual(decodedOnly(report.runs.at(-1).contexts), decodedOnly(report.runs[1].contexts)));
    check('cross-origin-frame', () => {
      for (const run of report.runs) {
        assert.deepEqual(decodedOnly({ frame: run.contexts.frame }).frame,
          decodedOnly({ top: run.contexts.top }).top);
      }
    });
    check('dedicated-worker-offscreen', () => {
      for (const run of report.runs) {
        assert.deepEqual(decodedOnly({ worker: run.contexts.worker }).worker.offscreen,
          decodedOnly({ top: run.contexts.top }).top.offscreen);
      }
    });
    report.passed = report.checks.every(item => item.passed);
  } catch (error) {
    report.error = error.stack;
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
  }
  const failures = report.checks.filter(item => !item.passed).map(item => item.name);
  console.log(JSON.stringify({ passed: report.passed, report: output,
    checks: report.checks.length, failures, error: report.error }, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { collectCanvas, transformAlpha, region };
