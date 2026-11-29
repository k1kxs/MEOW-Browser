const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const { chromiumIdentityEnvironment } = require('../src/native-identity.cjs');

// Masks used for the run: a plausible desktop GPU. The probe checks that the
// masked strings are actually reported and that the host's capability numbers
// stay consistent with a hardware renderer, because limits are driver-driven
// and a software fallback would expose itself through them.
const SCREEN = {
  width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, scale: 1,
  webglVendor: 'Google Inc. (NVIDIA)',
  webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
};
const IDENTITY = JSON.parse(chromiumIdentityEnvironment(undefined, {},
  { hardwareConcurrency: 8, deviceMemoryGb: 8 }, undefined, undefined, SCREEN).ORBIT_CHROMIUM_IDENTITY);

const READ = `(() => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl');
  if (!gl) return { supported: false };
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const extensions = gl.getSupportedExtensions();
  const dimensions = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const read = (name, key) => {
    const value = gl.getParameter(key);
    if (Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value);
    return value === null || value === undefined ? null : String(value);
  };
  return {
    supported: true,
    vendor: info ? String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL)) : null,
    renderer: info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null,
    version: read('version', gl.VERSION),
    shadingLanguage: read('shadingLanguage', gl.SHADING_LANGUAGE_VERSION),
    limits: {
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxCubeMapTextureSize: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE),
      maxViewportDims: dimensions ? Array.from(dimensions) : null,
      maxFragmentUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      maxVertexUniformVectors: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS),
      maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
    },
    extensions,
  };
})()`;

const SOFTWARE_MARKERS = ['swiftshader', 'llvmpipe', 'softpipe', 'microsoft basic render',
  'mesa offscreen', 'software rasterizer'];

async function observe(executablePath, identity, limits) {
  const profile = fs.mkdtempSync(path.join(process.env.TEMP, 'orbit-webgl-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ORBIT_CHROMIUM_IDENTITY;
  delete env.ORBIT_CHROMIUM_WEBGL_LIMITS;
  if (identity) env.ORBIT_CHROMIUM_IDENTITY = JSON.stringify(identity);
  if (limits) env.ORBIT_CHROMIUM_WEBGL_LIMITS = JSON.stringify(limits);
  const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', '--no-first-run'];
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
    const page = browser.contexts()[0].pages()[0] || await browser.contexts()[0].newPage();
    await page.goto('about:blank');
    return await page.evaluate(READ);
  } finally {
    await browser.close().catch(() => {});
    try { child.kill(); } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

async function run() {
  const target = process.argv.find(value => value.startsWith('--executable='));
  const executablePath = path.resolve(target ? target.split('=')[1] : process.argv[2] || '');
  assert.ok(target || process.argv[2], 'Pass the Chromium executable or --executable=<path>');
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-webgl-'));
  const report = { executablePath, identity: IDENTITY, runs: [], passed: false,
    scope: 'Masked WebGL strings plus hardware-renderer consistency of capability numbers',
    limitations: ['Capability limits and the extension list come from the host driver; they are '
      + 'verified for plausibility, not rewritten to the declared GPU model'] };
  try {
    const baseline = await observe(executablePath, null);
    report.runs.push({ name: 'baseline', ...baseline });
    assert.equal(baseline.supported, true, 'This host must expose WebGL');
    const masked = await observe(executablePath, IDENTITY);
    report.runs.push({ name: 'masked', ...masked });
    assert.equal(masked.supported, true, 'Masked run exposes WebGL');
    assert.equal(masked.vendor, SCREEN.webglVendor, 'Unmasked vendor follows the profile');
    assert.equal(masked.renderer, SCREEN.webglRenderer, 'Unmasked renderer follows the profile');
    const strings = [masked.vendor, masked.renderer, masked.version, masked.shadingLanguage]
      .filter(Boolean).map(value => value.toLowerCase());
    for (const marker of SOFTWARE_MARKERS) {
      for (const value of strings) {
        assert.ok(!value.includes(marker), `Software renderer marker "${marker}" must not leak`);
      }
    }
    const limits = masked.limits;
    assert.ok(limits.maxTextureSize >= 8192, `MAX_TEXTURE_SIZE ${limits.maxTextureSize} looks like software`);
    assert.ok(limits.maxRenderbufferSize >= 8192, 'MAX_RENDERBUFFER_SIZE looks like software');
    assert.ok(limits.maxCubeMapTextureSize >= 4096, 'MAX_CUBE_MAP_TEXTURE_SIZE looks like software');
    assert.ok(Array.isArray(limits.maxViewportDims) && limits.maxViewportDims.every(value => value >= 8192),
      'MAX_VIEWPORT_DIMS looks like software');
    assert.ok(limits.maxFragmentUniformVectors >= 256, 'Fragment uniform vectors look like software');
    assert.ok(limits.maxVertexUniformVectors >= 256, 'Vertex uniform vectors look like software');
    assert.ok(Array.isArray(masked.extensions) && masked.extensions.length >= 20,
      'A hardware driver exposes a broad extension list');
    assert.ok(masked.extensions.includes('WEBGL_debug_renderer_info'),
      'The masking extension stays available, as it is on real machines');
    assert.match(masked.version, /^WebGL 1\.0 /, 'Version string keeps the standard form');
    assert.match(masked.shadingLanguage, /^WebGL GLSL ES 1\.0 /, 'Shading language keeps the standard form');
    // Declared capability numbers must replace the host values, so a software
    // host cannot contradict the declared GPU model.
    const declared = { maxTextureSize: 8192, maxRenderbufferSize: 8192, maxCubeMapTextureSize: 4096 };
    const limited = await observe(executablePath, IDENTITY, declared);
    report.runs.push({ name: 'declared-limits', ...limited });
    assert.equal(limited.limits.maxTextureSize, declared.maxTextureSize, 'Declared texture limit applies');
    assert.equal(limited.limits.maxRenderbufferSize, declared.maxRenderbufferSize, 'Declared renderbuffer limit applies');
    assert.equal(limited.limits.maxCubeMapTextureSize, declared.maxCubeMapTextureSize, 'Declared cube map limit applies');
    assert.equal(limited.vendor, SCREEN.webglVendor, 'Masked strings survive the limits run');
    report.passed = true;
  } catch (error) { report.error = error.message; }
  finally {
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, directory }));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
