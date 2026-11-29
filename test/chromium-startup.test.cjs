const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareChromiumProfile } = require('../src/chromium-startup.cjs');

test('Chromium native WebRTC startup policy preserves settings and fails closed on corrupt preferences', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-chromium-prefs-'));
  try {
    const profile = path.join(directory, 'Default'); fs.mkdirSync(profile);
    const file = path.join(profile, 'Preferences');
    fs.writeFileSync(file, JSON.stringify({ profile: { name: 'Existing profile' }, intl: { other: true },
      webrtc: { ip_handling_policy: 'default', ip_handling_url: [{ url: '*', handling: 'default' }], other: 42 } }));
    prepareChromiumProfile(directory, 'es-mx');
    const saved = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(saved.profile, { name: 'Existing profile' });
    assert.equal(saved.webrtc.other, 42);
    assert.equal(saved.webrtc.ip_handling_policy, 'disable_non_proxied_udp');
    assert.deepEqual(saved.webrtc.ip_handling_url, []);
    assert.deepEqual(saved.intl, { other: true, selected_languages: 'es-MX', accept_languages: 'es-MX' });
    // The real-browser mode must clear the Orbit override instead of keeping it.
    prepareChromiumProfile(directory, 'es-mx', 'real');
    const real = JSON.parse(fs.readFileSync(file));
    assert.equal(real.webrtc.ip_handling_policy, 'default');
    assert.deepEqual(real.webrtc.ip_handling_url, []);
    assert.equal(real.webrtc.other, 42);
    assert.throws(() => prepareChromiumProfile(directory, 'es-mx', 'manual'), /Неизвестный режим WebRTC/);
    for (const broken of ['{broken', '[]', '{"webrtc":[]}', '{"intl":[]}']) {
      fs.writeFileSync(file, broken);
      assert.throws(() => prepareChromiumProfile(directory, 'de-DE'));
      assert.equal(fs.readFileSync(file, 'utf8'), broken);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
