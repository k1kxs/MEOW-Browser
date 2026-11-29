const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanChromiumWebglLimits, chromiumIdentityEnvironment } = require('../src/native-identity.cjs');
const { cleanProfile } = require('../src/config.cjs');
const { generateChromiumIdentity, GPUS } = require('../src/chromium-catalog.cjs');

const manifest = {
  id: 'orbit-chromium-test-build',
  version: '157.0.8103.51',
  devicePatchSha256: 'a'.repeat(64),
  screenPatchSha256: 'b'.repeat(64),
  fontsPatchSha256: 'c'.repeat(64),
  mediaPatchSha256: 'd'.repeat(64),
  webglLimitsPatchSha256: 'e'.repeat(64),
};

test('WebGL limits are validated and carried in their own environment variable', () => {
  assert.deepEqual(cleanChromiumWebglLimits({ maxTextureSize: 16384, maxRenderbufferSize: 16384 }),
    { maxTextureSize: 16384, maxRenderbufferSize: 16384 });
  assert.equal(cleanChromiumWebglLimits({}), null);
  assert.equal(cleanChromiumWebglLimits(null), null);
  assert.throws(() => cleanChromiumWebglLimits({ maxTextureSize: 1024 }), /от 4096 до 32768/);
  assert.throws(() => cleanChromiumWebglLimits({ maxCubeMapTextureSize: 32768 }), /от 2048 до 16384/);
  assert.throws(() => cleanChromiumWebglLimits({ maxTextureSize: 16384.5 }), /целое число/);
  assert.throws(() => cleanChromiumWebglLimits('limits'), /Некорректные лимиты/);
  const env = chromiumIdentityEnvironment(undefined, { Path: 'x' }, undefined, undefined, undefined,
    undefined, undefined, undefined, { maxTextureSize: 8192, maxCubeMapTextureSize: 4096 });
  assert.deepEqual(JSON.parse(env.ORBIT_CHROMIUM_WEBGL_LIMITS),
    { maxTextureSize: 8192, maxCubeMapTextureSize: 4096 });
  assert.equal(env.ORBIT_CHROMIUM_IDENTITY, undefined, 'limits do not touch the identity payload');
});

test('profiles keep limits, and builds without the patch reject them', () => {
  const saved = cleanProfile({ name: 'Limits', engine: 'chromium',
    chromiumWebglLimits: { maxTextureSize: 8192 } }, undefined, manifest);
  assert.deepEqual(saved.chromiumWebglLimits, { maxTextureSize: 8192 });
  const edited = cleanProfile({ name: 'Renamed' }, saved, manifest);
  assert.deepEqual(edited.chromiumWebglLimits, { maxTextureSize: 8192 });
  assert.equal(cleanProfile({ name: 'Renamed', chromiumWebglLimits: null }, saved, manifest)
    .chromiumWebglLimits, null);
  const outdated = { id: manifest.id, version: manifest.version, screenPatchSha256: manifest.screenPatchSha256 };
  assert.throws(() => cleanProfile({ name: 'Limits', engine: 'chromium',
    chromiumWebglLimits: { maxTextureSize: 8192 } }, undefined, outdated), /не поддерживает переопределение/);
});

test('every catalog GPU carries coherent capability numbers', () => {
  for (const gpu of GPUS) {
    assert.equal(gpu.maxTextureSize, 16384, 'D3D11 caps texture size at 16384');
    assert.equal(gpu.maxRenderbufferSize, 16384);
    assert.equal(gpu.maxCubeMapTextureSize, 16384);
  }
  const generated = generateChromiumIdentity(157, () => 0);
  assert.deepEqual(generated.chromiumWebglLimits,
    { maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 });
  const accepted = cleanProfile({ name: 'Generated', engine: 'chromium', ...generated }, undefined, manifest);
  assert.deepEqual(accepted.chromiumWebglLimits, generated.chromiumWebglLimits);
});
