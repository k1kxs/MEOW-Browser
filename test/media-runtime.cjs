const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const { BrowserManager } = require('../src/browser.cjs');
const { cleanProfile } = require('../src/config.cjs');
const { mediaBase } = require('../src/media-devices.cjs');
const runtime = require('./helpers/managed-runtime.cjs');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

async function run() {
  const directory = createResultsDirectory(path.resolve('test-results/media-'));
  const server = http.createServer((req, res) => res.end('<title>Orbit media fixture</title>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profiles = new Map();
  const manager = new BrowserManager(path.join(directory, 'profiles'), () => {}, (id, identity) => {
    // Firefox's Playwright transport does not implement camera/microphone
    // grantPermissions. Auto-grant only this fixture's synthetic backend.
    if (identity.config['mediaDevices:enabled'] === true) Object.assign(identity.prefs, {
      'media.navigator.permission.disabled': true, 'media.navigator.permission.fake': true,
    });
    profiles.get(id).identity = identity;
  });
  runtime.configure(manager);
  const add = media => {
    const profile = cleanProfile({ name: 'Media diagnostic', engine: 'native', startUrl: origin, autoGeo: false, ...runtime.settings, media });
    profiles.set(profile.id, profile); return profile;
  };
  const result = { passed: false, observations: [] };
  async function inspect(profile, grant = false) {
    await manager.launch(profile);
    const context = manager.running.get(profile.id).context;
    const page = context.pages()[0];
    await page.waitForURL(origin + '/', { waitUntil: 'domcontentloaded' });
    if (grant) {
      assert.equal(profile.identity.config['mediaDevices:enabled'], true, 'Never grant capture permissions to a real-device profile');
    }
    const value = await page.evaluate(async grant => {
      const serialize = devices => devices.map(device => ({ kind: device.kind, label: device.label, deviceId: device.deviceId, groupId: device.groupId }));
      const before = serialize(await navigator.mediaDevices.enumerateDevices());
      let tracks = [];
      let captureError = null;
      if (grant) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        tracks = stream.getTracks().map(track => ({ kind: track.kind, label: track.label, settings: track.getSettings() }));
        stream.getTracks().forEach(track => track.stop());
      } else {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
          stream.getTracks().forEach(track => track.stop());
          captureError = 'unexpected-success';
        } catch (error) { captureError = error.name; }
      }
      const after = serialize(await navigator.mediaDevices.enumerateDevices());
      return { before, after, tracks, captureError, method: navigator.mediaDevices.enumerateDevices.toString() };
    }, grant);
    result.observations.push({ mode: profile.media, value });
    await manager.stop(profile.id);
    return value;
  }
  try {
    const profile = add({ mode: 'manual', microphones: 2, cameras: 3, speakers: 4 });
    const first = await inspect(profile, true);
    const restarted = await inspect(profile, true);
    const stable = devices => devices.map(({ groupId, ...device }) => device);
    assert.deepEqual(stable(restarted.after), stable(first.after));
    // W3C Media Capture, groupId: uniquely generated for each document.
    // Preserve grouping relationships, not the document-specific identifier.
    // https://www.w3.org/TR/mediacapture-streams/#dom-mediadeviceinfo-groupid
    const grouping = devices => devices.map(a => devices.map(b => a.groupId === b.groupId));
    assert.deepEqual(grouping(restarted.after), grouping(first.after));
    for (const [kind, count] of [['audioinput', 2], ['videoinput', 3], ['audiooutput', 4]]) {
      assert.equal(first.after.filter(device => device.kind === kind).length, count);
    }
    assert.deepEqual(first.tracks.map(track => track.kind).sort(), ['audio', 'video']);
    for (const track of first.tracks) assert.ok(first.after.some(device =>
      device.deviceId === track.settings.deviceId && device.label === track.label));
    assert.match(first.method, /native code/);
    const original = profile.identity.mediaBase;
    profile.media = { mode: 'real', microphones: 1, cameras: 1, speakers: 1 };
    // Do not enumerate/capture actual hardware. Inspect only native launch configuration.
    await manager.launch(profile);
    assert.deepEqual(mediaBase(profile.identity.config), { 'mediaDevices:enabled': false });
    await manager.stop(profile.id);
    profile.media = { mode: 'generated', microphones: 1, cameras: 1, speakers: 1 };
    await manager.launch(profile);
    assert.deepEqual(mediaBase(profile.identity.config), original);
    await manager.stop(profile.id);
    profile.media = { mode: 'manual', microphones: 0, cameras: 0, speakers: 0 };
    const empty = await inspect(profile);
    assert.deepEqual(empty.after, []);
    assert.equal(empty.captureError, 'NotFoundError');
    result.passed = true;
  } catch (error) { result.error = error.stack; throw error; }
  finally {
    await manager.stopAll();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(result, null, 2));
    console.log('Media evidence:', path.join(directory, 'evidence.json'));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
