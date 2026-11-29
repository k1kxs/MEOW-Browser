const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanProfile, publicProfile } = require('../src/config.cjs');
const { ORBIT_BUILD, cleanNativeNoise, nativeNoiseConfig, validateNativeConfig,
  chromiumIdentityEnvironment, cleanChromiumScreen, cleanChromiumFonts, cleanChromiumMedia } = require('../src/native-identity.cjs');
const { inspectProperties } = require('../src/engine-capabilities.cjs');

test('old native profiles keep the official runtime and cannot silently switch builds', () => {
  const previous = { id: 'existing', name: 'Old profile', engine: 'native',
    identity: { config: { secret: 'not public' }, settings: {}, engineVersion: 'pinned' } };
  const saved = cleanProfile({ name: 'Edited' }, previous);
  assert.equal(saved.nativeRuntime, 'official');
  assert.equal(saved.identity, previous.identity);
  assert.deepEqual(saved.nativeNoise, { canvas: false, geometry: false, webgl: false, audio: false });
  assert.throws(() => cleanProfile({ name: 'x', nativeRuntime: ORBIT_BUILD }, previous), /отдельный профиль/);
  assert.equal(publicProfile(saved).identity, undefined);
});

test('native controls reject unsupported runtimes, malformed flags and conflicting Canvas protection', () => {
  for (const nativeNoise of [null, [], { audio: 'yes' }, { unknown: true }]) {
    assert.throws(() => cleanNativeNoise(nativeNoise));
  }
  assert.throws(() => cleanProfile({ name: 'x', nativeNoise: { audio: true } }), /собственная сборка/);
  assert.throws(() => cleanProfile({ name: 'x', engine: 'chrome', nativeRuntime: ORBIT_BUILD,
    nativeNoise: { geometry: true } }), /собственная сборка/);
  assert.throws(() => cleanProfile({ name: 'x', nativeRuntime: 'unverified' }), /Неизвестная сборка/);
  // Stable canvas noise is the default mode; only the random placeholder
  // conflicts with it.
  const stableCanvas = cleanProfile({ name: 'x', nativeRuntime: ORBIT_BUILD,
    nativeNoise: { canvas: true } });
  assert.equal(stableCanvas.canvas, 'native');
  assert.throws(() => cleanProfile({ name: 'x', nativeRuntime: ORBIT_BUILD, canvas: 'protected',
    nativeNoise: { canvas: true } }), /несовместимо/);
  const valid = cleanProfile({ name: 'x', nativeRuntime: ORBIT_BUILD, canvas: 'native',
    nativeNoise: { canvas: true, geometry: true, webgl: true, audio: true } });
  assert.equal(valid.nativeRuntime, ORBIT_BUILD);
  assert.ok(Object.values(valid.nativeNoise).every(Boolean));
});

test('operation parameters are generated once, preserved on edits and validated before launch', () => {
  const enabled = cleanNativeNoise({ canvas: true, geometry: true, webgl: true, audio: true });
  const config = nativeNoiseConfig(enabled);
  validateNativeConfig(config);
  assert.deepEqual(nativeNoiseConfig(enabled, config), config);
  const disabled = nativeNoiseConfig(cleanNativeNoise({}), config);
  assert.equal(disabled['orbit.canvas.enabled'], false);
  assert.equal(disabled['orbit.canvas.delta'], config['orbit.canvas.delta']);
  assert.equal(disabled['orbit.audio.offset'], config['orbit.audio.offset']);
  assert.deepEqual(nativeNoiseConfig(enabled, disabled), config);
  for (const [key, value] of [
    ['orbit.audio.offset', Infinity], ['orbit.audio.offset', '1'],
    ['orbit.webgl.factor', 0], ['orbit.geometry.factor', 4.01],
    ['orbit.canvas.delta', 128], ['orbit.canvas.maxCandidates', 2 ** 32],
    ['orbit.canvas.startRow', 1.5], ['orbit.webgl.enabled', 'true'],
  ]) assert.throws(() => validateNativeConfig({ ...config, [key]: value }));
});

test('engine feature flags require every native property, not just an enable key', () => {
  const properties = [...require('../native/canvas/properties.json'), ...require('../native/identity-properties.json')];
  const capabilities = inspectProperties(properties);
  for (const key of ['orbitCanvas', 'orbitGeometry', 'orbitWebGL', 'orbitAudio']) assert.equal(capabilities[key], true);
  assert.equal(inspectProperties(properties.filter(entry => entry.property !== 'orbit.audio.offset')).orbitAudio, false);
  assert.equal(inspectProperties(properties.map(entry => entry.property === 'orbit.geometry.factor' ?
    { ...entry, removed: true } : entry)).orbitGeometry, false);
});

test('Chromium receives only explicit identity settings even with mixed-case inherited keys', () => {
  const inherited = { Path: 'example', orbit_chromium_identity: 'ambient', ORBIT_CHROMIUM_IDENTITY: 'stale',
    Orbit_Chromium_Device_Identity: 'another profile', orbit_Chromium_Timezone: 'Europe/Moscow',
    orbit_geo_latitude: '59', Orbit_Geo_Longitude: '30' };
  assert.deepEqual(chromiumIdentityEnvironment(undefined, inherited), { Path: 'example' });
  const config = { ...nativeNoiseConfig(cleanNativeNoise({ audio: true })), 'navigator.userAgent': 'do not forward' };
  const env = chromiumIdentityEnvironment(config, inherited);
  assert.deepEqual(Object.keys(env), ['Path', 'ORBIT_CHROMIUM_IDENTITY']);
  const wire = JSON.parse(env.ORBIT_CHROMIUM_IDENTITY);
  assert.equal(Object.keys(wire).length, 11);
  assert.equal(wire['audio.enabled'], true);
  assert.equal(wire['audio.offset'], config['orbit.audio.offset']);
  assert.equal(wire['navigator.userAgent'], undefined);
  assert.throws(() => chromiumIdentityEnvironment({ ...config, 'orbit.canvas.delta': NaN }, inherited));
  const device = { hardwareConcurrency: 6, deviceMemoryGb: 4 };
  const supplied = chromiumIdentityEnvironment(config, inherited, { ...device, privateField: 'not forwarded' });
  assert.deepEqual(JSON.parse(supplied.ORBIT_CHROMIUM_DEVICE_IDENTITY), device);
  assert.equal(supplied.ORBIT_CHROMIUM_IDENTITY, env.ORBIT_CHROMIUM_IDENTITY);
  assert.equal(chromiumIdentityEnvironment(undefined, inherited, undefined, 'Asia/Tokyo').ORBIT_CHROMIUM_TIMEZONE, 'Asia/Tokyo');
  assert.equal(chromiumIdentityEnvironment(undefined, inherited, undefined, '+05:30').ORBIT_CHROMIUM_TIMEZONE, 'GMT+05:30');
  assert.throws(() => chromiumIdentityEnvironment(undefined, inherited, undefined, 'Orbit/Invalid'), RangeError);
  assert.deepEqual(chromiumIdentityEnvironment(undefined, inherited, undefined, undefined, { latitude: 0, longitude: -180 }),
    { Path: 'example', ORBIT_GEO_LATITUDE: '0', ORBIT_GEO_LONGITUDE: '-180' });
  for (const location of [{ latitude: 91, longitude: 0 }, { latitude: '0', longitude: 1 }, { latitude: 1, longitude: Infinity }]) {
    assert.throws(() => chromiumIdentityEnvironment(undefined, inherited, undefined, undefined, location), /GeoIP/);
  }
  for (const invalid of [null, { ...device, hardwareConcurrency: 0 }, { ...device, hardwareConcurrency: 1.5 },
    { ...device, hardwareConcurrency: 257 }, { ...device, deviceMemoryGb: 3 }, { ...device, deviceMemoryGb: '4' }]) {
    assert.throws(() => chromiumIdentityEnvironment(config, inherited, invalid));
  }
});

test('Chromium font list is normalised, deduplicated and gated by the runtime patch', () => {
  assert.deepEqual(cleanChromiumFonts(['Arial', ' arial ', 'Segoe UI']), ['Arial', 'Segoe UI']);
  assert.deepEqual(cleanChromiumFonts('Arial\n\nSegoe UI\n'), ['Arial', 'Segoe UI']);
  assert.equal(cleanChromiumFonts([]), null);
  assert.equal(cleanChromiumFonts(''), null);
  assert.equal(cleanChromiumFonts(undefined), null);
  assert.throws(() => cleanChromiumFonts(['x'.repeat(120)]), /96/);
  assert.throws(() => cleanChromiumFonts([1]), /строкой/);
  assert.throws(() => cleanChromiumFonts(Array.from({ length: 300 }, (_value, index) => `Font ${index}`)), /256/);
  const withFonts = { id: 'orbit-chromium-test-build', version: '157.0.8103.51',
    devicePatchSha256: 'a'.repeat(64), screenPatchSha256: 'b'.repeat(64), fontsPatchSha256: 'c'.repeat(64) };
  const saved = cleanProfile({ name: 'Fonts', engine: 'chromium', chromiumFonts: ['Arial'] }, undefined, withFonts);
  assert.deepEqual(saved.chromiumFonts, ['Arial']);
  const withoutPatch = { id: withFonts.id, version: withFonts.version };
  assert.throws(() => cleanProfile({ name: 'Fonts', engine: 'chromium', chromiumFonts: ['Arial'] }, undefined, withoutPatch),
    /не поддерживает набор шрифтов/);
});

test('Chromium media limits are validated, sent through the environment and gated', () => {
  assert.deepEqual(cleanChromiumMedia({ audioinput: 0, videoinput: 2 }), { audioinput: 0, videoinput: 2 });
  assert.deepEqual(cleanChromiumMedia({ audioinput: 1, audiooutput: 1, videoinput: 1 }),
    { audioinput: 1, audiooutput: 1, videoinput: 1 });
  assert.equal(cleanChromiumMedia(null), null);
  assert.equal(cleanChromiumMedia({}), null);
  assert.throws(() => cleanChromiumMedia({ audioinput: 6 }), /от 0 до 5/);
  assert.throws(() => cleanChromiumMedia({ videoinput: 1.5 }), /от 0 до 5/);
  assert.throws(() => cleanChromiumMedia('media'), /Некорректные параметры/);
  const withMedia = { id: 'orbit-chromium-test-build', version: '157.0.8103.51',
    devicePatchSha256: 'a'.repeat(64), mediaPatchSha256: 'd'.repeat(64) };
  const saved = cleanProfile({ name: 'Media', engine: 'chromium', chromiumMedia: { videoinput: 0 } }, undefined, withMedia);
  assert.deepEqual(saved.chromiumMedia, { videoinput: 0 });
  const withoutPatch = { id: withMedia.id, version: withMedia.version };
  assert.throws(() => cleanProfile({ name: 'Media', engine: 'chromium', chromiumMedia: { videoinput: 0 } }, undefined, withoutPatch),
    /не поддерживает ограничение медиаустройств/);
  const inherited = { Path: 'example', ORBIT_CHROMIUM_MEDIA: 'stale' };
  const env = chromiumIdentityEnvironment(undefined, inherited, undefined, undefined, undefined, undefined, undefined,
    { audioinput: 0, videoinput: 1 });
  assert.deepEqual(Object.keys(env), ['Path', 'ORBIT_CHROMIUM_MEDIA']);
  assert.deepEqual(JSON.parse(env.ORBIT_CHROMIUM_MEDIA), { audioinput: 0, videoinput: 1 });
});
test('Chromium profiles pin their installed runtime and preserve explicit CPU and memory settings', () => {
  const manifest = { id: 'orbit-chromium-test-build', devicePatchSha256: 'a'.repeat(64),
    screenPatchSha256: 'b'.repeat(64) };
  const data = { name: 'Chromium profile', engine: 'chromium', nativeNoise: { geometry: true },
    chromiumDevice: { hardwareConcurrency: 6, deviceMemoryGb: 4, extra: 'discard' } };
  assert.throws(() => cleanProfile(data), /недоступна/);
  assert.throws(() => cleanProfile(data, undefined, { id: manifest.id }), /не поддерживает/);
  const profile = cleanProfile(data, undefined, manifest);
  assert.equal(profile.chromiumRuntime, manifest.id);
  assert.equal(profile.canvas, 'native');
  assert.deepEqual(profile.chromiumDevice, { hardwareConcurrency: 6, deviceMemoryGb: 4 });
  const edited = cleanProfile({ name: 'Renamed' }, profile, manifest);
  assert.deepEqual(edited.chromiumDevice, profile.chromiumDevice);
  assert.equal(edited.nativeNoise.geometry, true);
  assert.throws(() => cleanProfile({ name: 'Renamed' }, profile, { ...manifest, id: 'another-build' }), /недоступна/);
  assert.throws(() => cleanProfile({ name: 'Renamed', engine: 'chrome' }, profile, manifest), /отдельный профиль/);
});

test('Chromium screen identity is validated, persisted and refuses unsupported builds', () => {
  const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, scale: 1.25,
    webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' };
  assert.deepEqual(cleanChromiumScreen(screen), screen);
  assert.equal(cleanChromiumScreen({ ...screen, scale: undefined }).scale, 1);
  assert.throws(() => cleanChromiumScreen({ ...screen, scale: 1.1 }), /Масштаб экрана/);
  assert.equal(cleanChromiumScreen(undefined), null);
  // Available area may not exceed the resolution, and bounds are enforced.
  for (const invalid of [{ ...screen, availWidth: 2560 }, { ...screen, width: 0 },
    { ...screen, height: 1.5 }, { ...screen, width: 20000 }, { ...screen, colorDepth: 16 },
    { ...screen, webglVendor: '' }, { ...screen, webglRenderer: '  ' },
    { ...screen, webglRenderer: 'x'.repeat(600) }, 'screen', []]) {
    assert.throws(() => cleanChromiumScreen(invalid));
  }
  const full = { id: 'orbit-chromium-test-build', version: '157.0.8103.51',
    devicePatchSha256: 'a'.repeat(64), screenPatchSha256: 'b'.repeat(64) };
  const saved = cleanProfile({ name: 'Screen profile', engine: 'chromium', chromiumScreen: screen }, undefined, full);
  assert.deepEqual(saved.chromiumScreen, screen);
  const edited = cleanProfile({ name: 'Renamed' }, saved, full);
  assert.deepEqual(edited.chromiumScreen, screen);
  const cleared = cleanProfile({ name: 'Renamed', chromiumScreen: null }, saved, full);
  assert.equal(cleared.chromiumScreen, null);
  // A runtime without the screen patch must reject the setting instead of silently ignoring it.
  const legacy = { id: full.id, devicePatchSha256: full.devicePatchSha256 };
  assert.throws(() => cleanProfile({ name: 'Screen profile', engine: 'chromium', chromiumScreen: screen }, undefined, legacy),
    /не поддерживает настройки экрана/);
  // The environment carries one validated document; screen identity joins the
  // noise settings there because that channel reaches sandboxed renderers.
  const inherited = { Path: 'example', orbit_chromium_screen: 'stale', ORBIT_CHROMIUM_SCREEN: 'stale' };
  const env = chromiumIdentityEnvironment(undefined, inherited, undefined, undefined, undefined, screen);
  assert.deepEqual(Object.keys(env), ['Path', 'ORBIT_CHROMIUM_IDENTITY']);
  const wire = JSON.parse(env.ORBIT_CHROMIUM_IDENTITY);
  assert.equal(Object.keys(wire).length, 18);
  assert.equal(wire['screen.width'], screen.width);
  assert.equal(wire['screen.availHeight'], screen.availHeight);
  assert.equal(wire['screen.colorDepth'], screen.colorDepth);
  assert.equal(wire['webgl.vendor'], screen.webglVendor);
  assert.equal(wire['webgl.renderer'], screen.webglRenderer);
  assert.equal(env.ORBIT_CHROMIUM_SCREEN, undefined);
  // Without a screen setting the legacy 11-key document is preserved.
  const base = chromiumIdentityEnvironment(nativeNoiseConfig(cleanNativeNoise({})), inherited);
  assert.equal(Object.keys(JSON.parse(base.ORBIT_CHROMIUM_IDENTITY)).length, 11);
  assert.throws(() => chromiumIdentityEnvironment(undefined, inherited, undefined, undefined, undefined, { width: 0 }));
  // The font list travels as its own environment variable because Chromium does
  // not forward custom switches to renderer processes.
  const fontEnv = chromiumIdentityEnvironment(nativeNoiseConfig(cleanNativeNoise({})), inherited,
    undefined, undefined, undefined, undefined, ['Arial', 'Segoe UI']);
  assert.deepEqual(JSON.parse(fontEnv.ORBIT_CHROMIUM_FONTS), ['Arial', 'Segoe UI']);
  assert.equal(chromiumIdentityEnvironment(nativeNoiseConfig(cleanNativeNoise({})), inherited).ORBIT_CHROMIUM_FONTS, undefined);
  // The UA major version is pinned to the manifest's engine version.
  const withUa = cleanProfile({ name: 'UA profile', engine: 'chromium', chromiumUserAgent: '157.0.7000.50' }, undefined, full);
  assert.match(withUa.chromiumUserAgent, /Chrome\/157\.0\.7000\.50/);
  assert.equal(cleanProfile({ name: 'UA profile', engine: 'chromium' }, undefined, full).chromiumUserAgent, null);
  assert.throws(() => cleanProfile({ name: 'UA', engine: 'chromium', chromiumUserAgent: '156.0.0.0' }, undefined, full),
    /совпадать с движком/);
});
