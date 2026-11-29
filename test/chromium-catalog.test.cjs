const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SCREENS, GPUS, FONTSETS, generateChromiumIdentity, userAgent } =
  require('../src/chromium-catalog.cjs');
const { cleanProfile } = require('../src/config.cjs');

const manifest = {
  id: 'orbit-chromium-test-build',
  version: '157.0.8103.51',
  devicePatchSha256: 'a'.repeat(64),
  screenPatchSha256: 'b'.repeat(64),
  fontsPatchSha256: 'c'.repeat(64),
  mediaPatchSha256: 'd'.repeat(64),
  webglLimitsPatchSha256: 'e'.repeat(64),
};

test('catalog values look like real Windows machines', () => {
  const scales = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  for (const screen of SCREENS) {
    assert.ok(screen.width >= 1280 && screen.height >= 720, 'screen is usable');
    assert.ok(scales.includes(screen.scale), 'scale is one Chromium accepts');
    assert.ok(screen.width > screen.height, 'desktop screens are landscape');
  }
  for (const gpu of GPUS) {
    assert.match(gpu.vendor, /^Google Inc\. \((NVIDIA|AMD|Intel)\)$/);
    assert.match(gpu.renderer, /^ANGLE \((NVIDIA|AMD|Intel), .+ Direct3D11 vs_5_0 ps_5_0, D3D11\)$/);
    assert.ok(gpu.cpu >= 4 && gpu.memory >= 8, 'CPU and memory match a desktop GPU');
  }
  for (const fonts of FONTSETS) {
    assert.ok(fonts.length >= 6);
    for (const font of fonts) assert.ok(font.length <= 96 && font.trim() === font);
    assert.ok(fonts.some(font => /Arial|Segoe UI/.test(font)), 'font set has a default UI font');
  }
});

test('generated identity is accepted by the profile validator', () => {
  for (let index = 0; index < 40; index += 1) {
    const generated = generateChromiumIdentity(157);
    const profile = cleanProfile({ name: 'Generated', engine: 'chromium', ...generated }, undefined, manifest);
    assert.ok(profile.chromiumScreen, 'screen accepted');
    assert.ok(profile.chromiumScreen.availHeight < profile.chromiumScreen.height, 'taskbar reduces the usable area');
    assert.ok(profile.chromiumScreen.availHeight > profile.chromiumScreen.height * 0.7, 'usable area stays realistic');
    assert.equal(profile.chromiumScreen.availWidth, profile.chromiumScreen.width);
    assert.ok(profile.chromiumFonts.length >= 6, 'fonts accepted');
    assert.deepEqual(profile.chromiumMedia, { audioinput: 1, audiooutput: 1, videoinput: 1 });
    assert.match(profile.chromiumUserAgent, /Chrome\/157\.0\.\d+\.\d+ Safari\/537\.36$/);
    assert.equal(profile.chromiumDevice.deviceMemoryGb >= 8, true);
  }
});

test('generation follows the engine major version and rejects nonsense', () => {
  const userAgentText = userAgent(157, (min) => min);
  assert.match(userAgentText, /Chrome\/157\.0\.6000\.0 Safari/);
  assert.throws(() => generateChromiumIdentity(0), /мажорная версия/);
  assert.throws(() => generateChromiumIdentity('157'), /мажорная версия/);
  const deterministic = generateChromiumIdentity(157, () => 0);
  assert.equal(deterministic.chromiumScreen.width, SCREENS[0].width);
  assert.equal(deterministic.chromiumScreen.webglRenderer, GPUS[0].renderer);
  assert.deepEqual(deterministic.chromiumFonts, FONTSETS[0]);
});
