const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { NETWORK_PREFS, unpackConfig } = require('../src/native-engine.cjs');

async function collectIdentity() {
  const result = {};
  const encode = bytes => btoa(String.fromCharCode(...bytes));
  if (typeof document !== 'undefined') {
    await document.fonts.ready;
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;left:17.125px;top:23.375px;width:113.625px;height:29.875px;font:16px monospace;line-height:20px';
    box.textContent = 'Orbit geometry';
    document.body.append(box);
    const text = document.createElement('span');
    text.style.cssText = 'position:absolute;left:11.25px;top:80.5px;width:80px;font:16px monospace;line-height:20px';
    text.textContent = 'alpha beta gamma delta epsilon';
    document.body.append(text);
    const hidden = document.createElement('div');
    hidden.style.display = 'none';
    document.body.append(hidden);
    const range = document.createRange();
    range.selectNodeContents(text);
    const rect = value => Object.fromEntries(['x', 'y', 'width', 'height', 'top', 'right', 'bottom', 'left']
      .map(key => [key, value[key]]));
    const read = () => ({
      element: rect(box.getBoundingClientRect()),
      elementList: [...box.getClientRects()].map(rect),
      range: rect(range.getBoundingClientRect()),
      rangeList: [...range.getClientRects()].map(rect),
      hidden: rect(hidden.getBoundingClientRect()),
      hiddenList: [...hidden.getClientRects()].map(rect),
      manual: rect(new DOMRect(1.25, -2.5, 3.75, 4.5)),
      layoutWidth: box.offsetWidth,
      method: Function.prototype.toString.call(Element.prototype.getBoundingClientRect),
    });
    result.geometry = { first: read(), second: read() };
    result.audio = {};
    for (const type of ['sine', 'square', 'sawtooth', 'triangle', 'custom']) {
      const context = new OfflineAudioContext(1, 4096, 44100);
      const oscillator = context.createOscillator();
      if (type === 'custom') oscillator.setPeriodicWave(context.createPeriodicWave(
        new Float32Array([0, 0.25, 0.5]), new Float32Array([0, 0.75, 0.125])));
      else oscillator.type = type;
      oscillator.frequency.value = 10000;
      oscillator.connect(context.destination);
      oscillator.start();
      const buffer = await context.startRendering();
      const samples = buffer.getChannelData(0);
      result.audio[type] = { rate: context.sampleRate, bufferRate: buffer.sampleRate,
        samples: encode(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)),
        nonFinite: samples.filter(value => !Number.isFinite(value)).length };
    }
  }
  const create = () => typeof document === 'undefined' ?
    new OffscreenCanvas(32, 32) : Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
  result.webgl = {};
  for (const version of ['webgl', 'webgl2']) {
    const gl = create().getContext(version, { antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('Missing required context: ' + version);
    const uploads = [];
    const buffer = gl.createBuffer();
    function upload(name, view, target = gl.ARRAY_BUFFER, offset = 0, count = undefined) {
      gl.bindBuffer(target, buffer);
      const before = encode(new Uint8Array(view.buffer));
      if (count === undefined) gl.bufferData(target, view, gl.STATIC_DRAW);
      else gl.bufferData(target, view, gl.STATIC_DRAW, offset, count);
      const error = gl.getError();
      let uploaded = null;
      if (version === 'webgl2' && !error) {
        const bytes = new Uint8Array(gl.getBufferParameter(target, gl.BUFFER_SIZE));
        gl.getBufferSubData(target, 0, bytes);
        uploaded = encode(bytes);
      }
      uploads.push({ name, before, after: encode(new Uint8Array(view.buffer)), uploaded, error });
    }
    upload('float32', new Float32Array([0.25, -0.5, 0, 1, 3.25, -2.75]));
    upload('float64', new Float64Array([0.25, -0.5, 0, 1, 3.25, -2.75]));
    upload('integer', new Uint32Array([1, 2, 3, 4]));
    upload('dataview', new DataView(new Float32Array([0.25, -0.5, 1]).buffer));
    const backing = new Float32Array([99, 0.25, -0.5, 1, 99]);
    upload('subview', backing.subarray(1, 4));
    upload('repeat-subview', backing.subarray(1, 4));
    if (version === 'webgl2') {
      upload('element-range', backing, gl.ARRAY_BUFFER, 1, 3);
      upload('other-target', new Float32Array([0.25, -0.5, 1]), gl.COPY_WRITE_BUFFER);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, 12, gl.STATIC_DRAW);
      const source = new Float32Array([0.25, -0.5, 1]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, source);
      const bytes = new Uint8Array(12);
      gl.getBufferSubData(gl.ARRAY_BUFFER, 0, bytes);
      uploads.push({ name: 'subdata', before: encode(new Uint8Array(source.buffer)),
        after: encode(new Uint8Array(source.buffer)), uploaded: encode(bytes), error: gl.getError() });
    }
    const vertex = gl.createShader(gl.VERTEX_SHADER);
    const fragment = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(vertex, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}');
    gl.shaderSource(fragment, 'precision mediump float;void main(){gl_FragColor=vec4(1.,0.,0.,1.);}');
    gl.compileShader(vertex); gl.compileShader(fragment);
    const program = gl.createProgram();
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, 0, 0.5]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, 32, 32); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Uint8Array(32 * 32 * 4);
    gl.readPixels(0, 0, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    result.webgl[version] = { uploads, rendered: encode(pixels), drawError: gl.getError() };
  }
  return result;
}

function expectedUpload(upload, factor) {
  const all = Buffer.from(upload.before, 'base64');
  const float = ['float32', 'float64', 'subview', 'repeat-subview', 'element-range'].includes(upload.name);
  let bytes = all;
  if (['subview', 'repeat-subview', 'element-range'].includes(upload.name)) bytes = Buffer.from(all.subarray(4, 16));
  else bytes = Buffer.from(all);
  if (float) {
    const size = upload.name === 'float64' ? 8 : 4;
    for (let i = 0; i < bytes.length; i += size) {
      if (size === 4) bytes.writeFloatLE(Math.fround(bytes.readFloatLE(i) * factor), i);
      else bytes.writeDoubleLE(bytes.readDoubleLE(i) * factor, i);
    }
  }
  return bytes.toString('base64');
}

async function run() {
  assert.ok(process.argv[2], 'Usage: node scripts/probe-built-identity.cjs <camoufox.exe>');
  const executable = path.resolve(process.argv[2]);
  const output = path.join(path.dirname(executable), '..', 'identity-probe.json');
  const api = await import('camoufox');
  const utils = await import(pathToFileURL(path.join(path.dirname(require.resolve('camoufox')), 'utils.js')).href);
  const base = await api.launchOptions({ executable_path: executable, headless: true, os: 'windows',
    canvas_noise: false, block_webrtc: true, exclude_addons: ['UBO'], locale: 'en-US',
    firefox_user_prefs: NETWORK_PREFS });
  const identity = unpackConfig(base.env);
  let secondOrigin;
  const handler = (req, res) => {
    if (req.url === '/report') { req.resume(); req.on('end', () => res.end('ok')); return; }
    res.setHeader('Content-Type', req.url === '/worker.js' ? 'application/javascript' : 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    const source = collectIdentity.toString();
    if (req.url === '/worker.js') return res.end(`(${source})().then(data=>postMessage({data}),error=>postMessage({error:String(error)}))`);
    if (req.url === '/frame') return res.end(`<body><script>(${source})().then(data=>parent.postMessage({kind:'identity-frame',data},'*'),error=>parent.postMessage({kind:'identity-frame',error:String(error)},'*'))</script>`);
    res.end(`<body><script>
      (async()=>{
        const frameResult=new Promise((resolve,reject)=>addEventListener('message',event=>{
          if(event.origin!==${JSON.stringify(secondOrigin)}||event.data?.kind!=='identity-frame')return;
          event.data.error?reject(new Error(event.data.error)):resolve(event.data.data);
        }));
        const frame=document.createElement('iframe');frame.src=${JSON.stringify(secondOrigin + '/frame')};
        document.body.append(frame);
        const worker=new Worker('/worker.js');
        const workerResult=new Promise((resolve,reject)=>{
          worker.onmessage=event=>{worker.terminate();event.data.error?reject(new Error(event.data.error)):resolve(event.data.data)};
          worker.onerror=event=>reject(new Error(event.message));
        });
        return {top:await (${source})(),frame:await frameResult,worker:await workerResult};
      })().then(data=>({data}),error=>({error:String(error)}))
        .then(result=>fetch('/report',{method:'POST',body:JSON.stringify(result)}));
    </script>`);
  };
  const servers = [http.createServer(handler), http.createServer(handler)];
  const report = { passed: false, executable,
    xulSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(path.dirname(executable), 'xul.dll'))).digest('hex'),
    baselineDisabled: false, runs: [], checks: [],
    scope: 'Native geometry, WebGL float upload and basic waveform diagnostics; not Octium parity' };
  try {
    for (const server of servers) await new Promise((resolve, reject) => {
      server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
    });
    secondOrigin = `http://127.0.0.1:${servers[1].address().port}`;
    const variants = [
      { name: 'disabled' }, { name: 'geometry', geometry: true },
      { name: 'webgl', webgl: true }, { name: 'audio', audio: true },
      { name: 'combined', geometry: true, webgl: true, audio: true },
      { name: 'restart-combined', geometry: true, webgl: true, audio: true },
    ];
    for (const variant of variants) {
      const config = { ...identity, 'orbit.geometry.enabled': Boolean(variant.geometry),
        'orbit.geometry.factor': 1.0001, 'orbit.webgl.enabled': Boolean(variant.webgl),
        'orbit.webgl.factor': 1.1, 'orbit.audio.enabled': Boolean(variant.audio), 'orbit.audio.offset': 1.5 };
      const browser = await api.Camoufox({ from_options: { ...base,
        env: { ...base.env, ...utils.getEnvVars(config, 'win', executable) } } });
      try {
        const page = await browser.newPage();
        const origin = `http://127.0.0.1:${servers[0].address().port}`;
        const [request] = await Promise.all([
          page.waitForRequest(req => req.url() === origin + '/report' && req.method() === 'POST', { timeout: 60000 }),
          page.goto(origin),
        ]);
        const result = request.postDataJSON();
        assert.ok(!result.error, result.error);
        for (const context of Object.values(result.data)) {
          if (context.audio) for (const audio of Object.values(context.audio)) {
            audio.sha256 = crypto.createHash('sha256').update(Buffer.from(audio.samples, 'base64')).digest('hex');
            delete audio.samples;
          }
        }
        report.runs.push({ settings: variant, contexts: result.data });
      } finally { await browser.close(); }
    }
    const check = (name, action) => {
      try { action(); report.checks.push({ name, passed: true }); }
      catch (error) { report.checks.push({ name, passed: false, error: error.message }); }
    };
    const baseline = report.runs[0].contexts;
    function scaledRect(original) {
      const factor = Math.fround(1.0001);
      const x = Math.fround(Math.fround(original.x) * factor), y = Math.fround(Math.fround(original.y) * factor);
      const width = Math.fround(Math.fround(original.width) * factor), height = Math.fround(Math.fround(original.height) * factor);
      const w = width > 2 ** -20 ? width : 0, h = height > 2 ** -20 ? height : 0;
      return { x, y, width: w, height: h, top: y, right: x + w, bottom: y + h, left: x };
    }
    for (const run of report.runs) for (const [name, context] of Object.entries(run.contexts)) {
      const label = `${run.settings.name}/${name}`;
      if (context.geometry) {
        check(`${label}/geometry-repeat`, () => assert.deepEqual(context.geometry.second, context.geometry.first));
        for (const [key, value] of Object.entries(context.geometry.first)) {
          const original = baseline[name].geometry.first[key];
          const expected = run.settings.geometry && !['manual', 'layoutWidth', 'method'].includes(key) ?
            Array.isArray(original) ? original.map(scaledRect) : scaledRect(original) : original;
          check(`${label}/geometry/${key}`, () => assert.deepEqual(value, expected));
        }
        check(`${label}/native-method`, () => assert.match(context.geometry.first.method, /\[native code\]/));
        for (const [type, audio] of Object.entries(context.audio)) {
          check(`${label}/audio/${type}/valid`, () => {
            assert.equal(audio.rate, baseline[name].audio[type].rate);
            assert.equal(audio.bufferRate, 44100); assert.equal(audio.nonFinite, 0);
          });
          check(`${label}/audio/${type}/effect`, () => {
            if (run.settings.audio && ['square', 'sawtooth', 'triangle'].includes(type)) {
              assert.notEqual(audio.sha256, baseline[name].audio[type].sha256);
            } else assert.equal(audio.sha256, baseline[name].audio[type].sha256);
          });
        }
      }
      for (const [version, gl] of Object.entries(context.webgl)) {
        for (const upload of gl.uploads) {
          check(`${label}/${version}/${upload.name}`, () => {
            assert.equal(upload.error, 0); assert.equal(upload.after, upload.before);
            if (upload.uploaded !== null) {
              assert.equal(upload.uploaded, expectedUpload(upload, run.settings.webgl ? 1.1 : 1));
            }
          });
        }
        check(`${label}/${version}/render`, () => {
          assert.equal(gl.drawError, 0);
          if (run.settings.webgl) assert.notEqual(gl.rendered, baseline[name].webgl[version].rendered);
          else assert.equal(gl.rendered, baseline[name].webgl[version].rendered);
        });
      }
    }
    check('restart-stability', () => assert.deepEqual(report.runs.at(-1).contexts, report.runs.at(-2).contexts));
    report.passed = report.checks.every(check => check.passed);
  } catch (error) { report.error = error.stack; }
  finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, report: output, checks: report.checks.length,
    failures: report.checks.filter(check => !check.passed).map(check => check.name), error: report.error }, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { collectIdentity, expectedUpload };
