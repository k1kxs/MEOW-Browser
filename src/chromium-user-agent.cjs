// Per-profile Chrome User-Agent for Orbit Chromium and Chrome compatibility.
// The engine reports Windows x64 through User-Agent Client Hints, so only the
// Chrome version is configurable; a different platform token would contradict
// navigator.platform and Sec-CH-UA-Platform.
const WINDOWS_PREFIX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ';
const CHROME_SUFFIX = ' Safari/537.36';
const VERSION = /^(\d{1,4})\.(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/;

function formatUserAgent(version) {
  return `${WINDOWS_PREFIX}Chrome/${version}${CHROME_SUFFIX}`;
}

/**
 * Accepts either a full Chrome UA on the matching platform or a bare Chrome
 * version such as "157.0.0.0". The major version must equal the engine's
 * Chromium major version so userAgentData and the UA string agree.
 */
function cleanChromiumUserAgent(input, engineMajor) {
  if (input === null || input === undefined || input === '') return null;
  if (!Number.isInteger(engineMajor) || engineMajor < 1) {
    throw new Error('Неизвестна мажорная версия движка Chromium');
  }
  const raw = String(input).trim();
  if (raw.length > 512) throw new Error('Строка User-Agent длиннее 512 символов');
  const bare = VERSION.exec(raw);
  if (bare) {
    if (Number(bare[1]) !== engineMajor) {
      throw new Error(`Версия User-Agent должна совпадать с движком: Chrome/${engineMajor}`);
    }
    return formatUserAgent(raw);
  }
  if (!raw.startsWith(WINDOWS_PREFIX) || !raw.endsWith(CHROME_SUFFIX)) {
    throw new Error('Ожидается User-Agent Chrome для Windows x64 или версия вида 157.0.0.0');
  }
  const middle = raw.slice(WINDOWS_PREFIX.length, raw.length - CHROME_SUFFIX.length);
  const full = /^Chrome\/(\d{1,4})\.(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(middle);
  if (!full) throw new Error('В User-Agent ожидается один токен Chrome/версия');
  if (Number(full[1]) !== engineMajor) {
    throw new Error(`Версия User-Agent должна совпадать с движком: Chrome/${engineMajor}`);
  }
  return formatUserAgent(middle.slice('Chrome/'.length));
}

function chromiumUserAgentSwitch(userAgent) {
  return userAgent === null || userAgent === undefined ? null : `--user-agent=${userAgent}`;
}

module.exports = { WINDOWS_PREFIX, CHROME_SUFFIX, formatUserAgent, cleanChromiumUserAgent, chromiumUserAgentSwitch };
