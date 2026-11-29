const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanMedia, mediaBase, applyMedia } = require('../src/media-devices.cjs');
const { cleanProfile, publicProfile } = require('../src/config.cjs');

test('media counts are bounded, mode is explicit, old profiles retain generated devices', () => {
  assert.equal(cleanMedia().mode, 'generated');
  const manual = { mode: 'manual', microphones: 2, cameras: 0, speakers: 5 };
  assert.deepEqual(cleanMedia(manual), manual);
  assert.deepEqual(cleanMedia(undefined, manual), manual);
  for (const bad of [null, [], { mode: 'unknown' }, { mode: 'manual', cameras: -1 },
    { mode: 'manual', cameras: 6 }, { mode: 'manual', cameras: 1.1 },
    { mode: 'manual', cameras: '2' }, { mode: 'real', unknown: true }]) assert.throws(() => cleanMedia(bad));
  const profile = cleanProfile({ name: 'Media', media: manual });
  assert.deepEqual(cleanProfile({ name: 'Edited' }, profile).media, manual);
  assert.deepEqual(publicProfile(profile).media, manual);
  assert.throws(() => cleanProfile({ name: 'Chrome', engine: 'chrome', media: manual }));
});

test('media mode changes preserve the original generated identity and never retain fake labels in real mode', () => {
  const original = { 'navigator.userAgent': 'unchanged', 'mediaDevices:enabled': true,
    'mediaDevices:micros': 2, 'mediaDevices:webcams': 1, 'mediaDevices:speakers': 1,
    'mediaDevices:microphoneLabels': ['first', 'second'], 'mediaDevices:microphoneGroups': ['a', 'b'] };
  const base = mediaBase(original);
  const manual = applyMedia(original, cleanMedia({ mode: 'manual', microphones: 1, cameras: 0, speakers: 0 }), base);
  assert.deepEqual(manual['mediaDevices:microphoneLabels'], ['first']);
  assert.equal(manual['mediaDevices:webcams'], 0);
  assert.equal(manual['navigator.userAgent'], 'unchanged');
  const real = applyMedia(manual, cleanMedia({ mode: 'real' }), base);
  assert.deepEqual(mediaBase(real), { 'mediaDevices:enabled': false });
  assert.deepEqual(applyMedia(real, cleanMedia(), base), original);
  assert.deepEqual(original['mediaDevices:microphoneLabels'], ['first', 'second']);
});
