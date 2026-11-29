const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanChromiumArgs, MAX_ARGS, MAX_LENGTH } = require('../src/chromium-args.cjs');
const { cleanProfile } = require('../src/config.cjs');

test('profile launch arguments are validated and deduplicated', () => {
  assert.deepEqual(cleanChromiumArgs(['--disable-features=Foo', ' --enable-features=Bar ']),
    ['--disable-features=Foo', '--enable-features=Bar']);
  assert.deepEqual(cleanChromiumArgs('--flag\n\n--other=1'), ['--flag', '--other=1']);
  assert.deepEqual(cleanChromiumArgs(['--flag', '--flag']), ['--flag']);
  assert.equal(cleanChromiumArgs([]), null);
  assert.equal(cleanChromiumArgs(''), null);
  assert.equal(cleanChromiumArgs(null), null);
  assert.throws(() => cleanChromiumArgs(['flag']), /начинаться/);
  assert.throws(() => cleanChromiumArgs(['--x'.padEnd(MAX_LENGTH + 2, 'y')]), /длиннее/);
  assert.throws(() => cleanChromiumArgs(['--flag\u0000value']), /управляющие/);
  assert.throws(() => cleanChromiumArgs([1]), /строкой/);
  assert.throws(() => cleanChromiumArgs(Array.from({ length: MAX_ARGS + 1 }, (_v, i) => `--flag${i}`)), /Не больше/);
});

test('Chromium profiles keep launch arguments across edits and export them', () => {
  const manifest = { id: 'orbit-chromium-test-build', version: '157.0.8103.51' };
  const saved = cleanProfile({ name: 'Args', engine: 'chromium', chromiumArgs: ['--disable-features=Foo'] },
    undefined, manifest);
  assert.deepEqual(saved.chromiumArgs, ['--disable-features=Foo']);
  const edited = cleanProfile({ name: 'Renamed' }, saved, manifest);
  assert.deepEqual(edited.chromiumArgs, ['--disable-features=Foo']);
  const cleared = cleanProfile({ name: 'Renamed', chromiumArgs: [] }, saved, manifest);
  assert.equal(cleared.chromiumArgs, null);
});
