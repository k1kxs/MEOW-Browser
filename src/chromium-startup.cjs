const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);

async function chromiumUserDataPath(directory) {
  if (process.platform !== 'win32') return directory;
  // Cache Storage nests several generated names under the profile. Some
  // Chromium disk-cache operations still fail on long Windows paths.
  if (process.env.LOCALAPPDATA) {
    const target = fs.realpathSync.native(directory);
    const key = createHash('sha256').update(target).digest('hex').slice(0, 32);
    const root = path.join(process.env.LOCALAPPDATA, 'Orbit', 'Paths');
    const alias = path.join(root, key);
    if (alias.length < target.length) {
      try {
        fs.mkdirSync(root, {recursive: true});
        if (!fs.existsSync(alias)) fs.symlinkSync(target, alias, 'junction');
        if (fs.lstatSync(alias).isSymbolicLink() && fs.realpathSync.native(alias) === target) return alias;
      } catch { /* Try the volume's existing short name if a junction is unavailable. */ }
    }
  }
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:ORBIT_PROFILE_DIRECTORY).ShortPath';
    const { stdout } = await execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 5000, env: { ...process.env, ORBIT_PROFILE_DIRECTORY: directory }
    });
    const shortPath = stdout.trim();
    if (shortPath.length < directory.length && path.isAbsolute(shortPath) &&
        fs.realpathSync.native(shortPath) === fs.realpathSync.native(directory)) return shortPath;
  } catch { /* Volumes without short names can still use the ordinary path. */ }
  return directory;
}

function prepareChromiumProfile(directory, locale, webrtc = 'proxy') {
  const profile = path.join(directory, 'Default');
  fs.mkdirSync(profile, { recursive: true });
  const preferences = path.join(profile, 'Preferences');
  const value = fs.existsSync(preferences) ? JSON.parse(fs.readFileSync(preferences, 'utf8')) : {};
  const object = input => input !== null && typeof input === 'object' && !Array.isArray(input);
  if (!object(value) || (value.webrtc !== undefined && !object(value.webrtc)) ||
      (locale !== undefined && value.intl !== undefined && !object(value.intl))) {
    throw new Error('Повреждены настройки Chromium. Исходный файл сохранён.');
  }
  // This is the native profile preference consumed by Chrome's renderer
  // preferences. The similarly named command-line switch alone did not stop
  // real STUN UDP sends in our Chrome 157 NetLog/UDP fixture.
  if (webrtc === 'real') {
    // Match a stock browser: no Orbit override, Chromium's own default policy.
    value.webrtc = { ...value.webrtc, ip_handling_policy: 'default', ip_handling_url: [] };
  } else if (webrtc === 'proxy') {
    value.webrtc = { ...value.webrtc, ip_handling_policy: 'disable_non_proxied_udp', ip_handling_url: [] };
  } else {
    throw new Error('Неизвестный режим WebRTC');
  }
  if (locale !== undefined) {
    const [language] = Intl.getCanonicalLocales(locale);
    if (!language) throw new Error('Неверный язык профиля Chromium');
    // Chromium derives the network preference from selected languages.
    // Seed both so network and renderer start from the same value.
    value.intl = { ...value.intl, selected_languages: language, accept_languages: language };
  }
  const temporary = preferences + '.orbit-tmp';
  fs.writeFileSync(temporary, JSON.stringify(value));
  fs.renameSync(temporary, preferences);
}

module.exports = { prepareChromiumProfile, chromiumUserDataPath };
