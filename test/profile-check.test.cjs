const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compare, summarize, OBSERVE_SCRIPT, FONT_PROBES } = require('../src/profile-check.cjs');

const profile = {
  id: 'p1', name: 'Checked', engine: 'chromium', locale: 'ru-RU', timezone: 'Asia/Tokyo',
  chromiumScreen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24,
    scale: 1.25, webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, RTX 3060, D3D11)' },
  chromiumWebglLimits: { maxTextureSize: 8192, maxRenderbufferSize: 8192, maxCubeMapTextureSize: 4096 },
  chromiumFonts: ['Arial', 'Georgia'],
  chromiumMedia: { audioinput: 0, videoinput: 1 },
  chromiumDevice: { hardwareConcurrency: 8, deviceMemoryGb: 16 },
  chromiumUserAgent: 'Mozilla/5.0 Chrome/157.0.7000.50 Safari/537.36',
};

const observation = () => ({
  screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24,
    devicePixelRatio: 1.25, orientationType: 'landscape-primary', isExtended: false },
  webgl: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, RTX 3060, D3D11)',
    maxTextureSize: 8192, maxRenderbufferSize: 8192, maxCubeMapTextureSize: 4096 },
  fonts: { Arial: true, Consolas: true, Georgia: true, Verdana: false, Calibri: false },
  media: { audioinput: 0, audiooutput: 1, videoinput: 1, error: null },
  userAgent: 'Mozilla/5.0 Chrome/157.0.7000.50 Safari/537.36',
  language: 'ru-RU', timezone: 'Asia/Tokyo', cpu: 8, memory: 16, canvasStable: true,
});

test('the page script probes a fixed font list', () => {
  for (const family of FONT_PROBES) assert.ok(OBSERVE_SCRIPT.includes(family), family + ' is probed');
});

test('a matching profile reports every row as equal', () => {
  const rows = compare(profile, observation());
  assert.deepEqual(rows.filter(item => !item.ok), [], 'no mismatches expected');
  assert.deepEqual(summarize(rows), { total: rows.length, failed: 0, clamped: 0, passed: true });
  const names = rows.map(item => item.name);
  for (const expected of ['Ориентация', 'Один дисплей', 'Шрифт Arial', 'Шрифт Georgia',
    'Шрифт Verdana вне списка', 'Шрифт Calibri вне списка', 'Микрофоны',
    'Камеры', 'Потоки CPU', 'Память, ГБ',
    'User-Agent', 'Часовой пояс', 'Язык интерфейса', 'Повторяемость canvas']) {
    assert.ok(names.includes(expected), expected + ' row present');
  }
});

test('mismatches are reported with expected and observed values', () => {
  const observed = observation();
  observed.screen.devicePixelRatio = 1;
  observed.webgl.maxTextureSize = 16384;
  observed.media.audioinput = 2;
  observed.timezone = 'Europe/Moscow';
  observed.fonts.Verdana = true;
  const rows = compare(profile, observed);
  const failed = rows.filter(item => !item.ok);
  assert.equal(failed.length, 5);
  assert.deepEqual(failed.find(item => item.name === 'Масштаб').expected, 1.25);
  assert.equal(failed.find(item => item.name === 'Масштаб').actual, 1);
  assert.equal(failed.find(item => item.name === 'Лимит текстуры').actual, 16384);
  assert.equal(failed.find(item => item.name === 'Микрофоны').actual, 2);
  assert.equal(failed.find(item => item.name === 'Часовой пояс').actual, 'Europe/Moscow');
  assert.equal(failed.find(item => item.name === 'Шрифт Verdana вне списка').actual, true);
  assert.equal(summarize(rows).passed, false);
});

test('only declared channels are compared', () => {
  const minimal = { id: 'p2', engine: 'chromium', chromiumMedia: { videoinput: 0 } };
  const observed = observation();
  observed.media.videoinput = 0;
  const rows = compare(minimal, observed);
  assert.deepEqual(rows.map(item => item.name), ['Камеры', 'Повторяемость canvas']);
  assert.equal(rows[0].clamped, false, 'an exact match is not clamped');
  assert.equal(summarize(rows).clamped, 0);
  const clamped = compare({ id: 'p4', engine: 'chromium', chromiumMedia: { videoinput: 2 } }, observed);
  assert.equal(clamped[0].clamped, true, 'a lower observed count is reported as a system limit');
  assert.equal(clamped[0].ok, true, 'a system limit is not a profile error');
  assert.equal(summarize(clamped).clamped, 1);
  assert.equal(summarize(rows).passed, true);
});

test('generic targets never count as a leaked font', () => {
  // Consolas always passes through the filter, so a profile without it must not
  // be reported as leaking: only the non-generic probe is checked for hiding.
  const rows = compare({ id: 'p3', engine: 'chromium', chromiumFonts: ['Arial', 'Georgia'] }, observation());
  const hiddenRows = rows.filter(item => item.name.includes('вне списка'));
  assert.deepEqual(hiddenRows.map(item => item.name),
    ['Шрифт Calibri вне списка', 'Шрифт Verdana вне списка']);
  assert.ok(hiddenRows.every(item => item.ok));
  assert.equal(rows.filter(item => item.name === 'Шрифт Consolas').length, 0);
});

test('a raw ICE address is reported as a WebRTC leak', () => {
  const leaking = observation();
  leaking.webRTC = { supported: true, candidates: [
    'candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host',
    'candidate:2 1 udp 2122260223 fe80::1 54322 typ host',
  ] };
  const rows = compare({ id: 'p5', engine: 'chromium' }, leaking);
  const leakRow = rows.find(item => item.name === 'WebRTC: IP в кандидатах');
  assert.ok(leakRow, 'leak row present');
  assert.equal(leakRow.actual, true);
  assert.equal(leakRow.ok, false);

  const clean = observation();
  clean.webRTC = { supported: true, candidates: [
    'candidate:1 1 udp 2122260223 9a1b2c3d-4e5f-6789-abcd-ef0123456789.local 54321 typ host',
  ] };
  const cleanRow = compare({ id: 'p5', engine: 'chromium' }, clean)
    .find(item => item.name === 'WebRTC: IP в кандидатах');
  assert.equal(cleanRow.ok, true, 'mDNS candidates do not expose an address');

  const real = compare({ id: 'p6', engine: 'chromium', webrtc: 'real' }, leaking)
    .find(item => item.name === 'WebRTC: IP в кандидатах');
  assert.equal(real, undefined, 'a browser-like profile is allowed to use raw addresses');
});

test('a UA platform that contradicts the engine platform is reported', () => {
  const windowsProfile = { ...profile,
    chromiumUserAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/157.0.0.0 Safari/537.36' };
  const matching = observation();
  matching.platform = 'Win32';
  assert.equal(compare(windowsProfile, matching).find(item => item.name === 'Платформа соответствует UA').ok, true);

  const contradicting = observation();
  contradicting.platform = 'Linux x86_64';
  const row = compare(windowsProfile, contradicting).find(item => item.name === 'Платформа соответствует UA');
  assert.equal(row.ok, false);
  assert.equal(row.actual, false);
});
