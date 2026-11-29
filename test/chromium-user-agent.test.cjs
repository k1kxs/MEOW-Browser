const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanChromiumUserAgent, chromiumUserAgentSwitch, formatUserAgent,
  WINDOWS_PREFIX, CHROME_SUFFIX } = require('../src/chromium-user-agent.cjs');

test('Chromium User-Agent accepts a matching version and rejects contradictions', () => {
  const expected = `${WINDOWS_PREFIX}Chrome/157.0.7000.50${CHROME_SUFFIX}`;
  assert.equal(cleanChromiumUserAgent('157.0.7000.50', 157), expected);
  assert.equal(cleanChromiumUserAgent(expected, 157), expected);
  assert.equal(cleanChromiumUserAgent('  157.0.7000.50  ', 157), expected);
  assert.equal(cleanChromiumUserAgent('', 157), null);
  assert.equal(cleanChromiumUserAgent(null, 157), null);
  assert.equal(cleanChromiumUserAgent(undefined, 157), null);

  // A different major version would contradict navigator.userAgentData.
  assert.throws(() => cleanChromiumUserAgent('156.0.0.0', 157), /совпадать с движком/);
  const foreignPlatform = expected.replace('Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7');
  assert.throws(() => cleanChromiumUserAgent(foreignPlatform, 157), /User-Agent Chrome для Windows/);
  assert.throws(() => cleanChromiumUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 157), /User-Agent Chrome/);
  assert.throws(() => cleanChromiumUserAgent(`${WINDOWS_PREFIX}Chrome/157.0.0.0 Edg/157.0.0.0${CHROME_SUFFIX}`, 157), /один токен Chrome/);
  assert.throws(() => cleanChromiumUserAgent('x'.repeat(600), 157), /512/);
  assert.throws(() => cleanChromiumUserAgent('157.0.0.0'), /мажорная версия/);

  assert.equal(chromiumUserAgentSwitch(expected), `--user-agent=${expected}`);
  assert.equal(chromiumUserAgentSwitch(null), null);
  assert.equal(formatUserAgent('158.1.2.3'), `${WINDOWS_PREFIX}Chrome/158.1.2.3${CHROME_SUFFIX}`);
});
