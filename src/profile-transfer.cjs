const { cleanProfile } = require('./config.cjs');

const FORMAT = 'orbit-profile-settings';
const LIMIT = 100;
const MAX_BYTES = 4 * 1024 * 1024;

function profileSettings(profile) {
  const { name, locale, timezone, startUrl, canvas, nativeRuntime, nativeNoise, chromiumRuntime,
    chromiumDevice, chromiumScreen, chromiumUserAgent, chromiumFonts, chromiumMedia, chromiumArgs, chromiumExtensions, chromiumWebglLimits, storagePolicy, media, webrtc, autoGeo, tags, notes } = profile;
  return { name, locale, timezone, startUrl, extraStartUrls: profile.extraStartUrls, engine: profile.engine || 'chrome', canvas, nativeRuntime,
    nativeNoise, chromiumRuntime, chromiumDevice, chromiumScreen, chromiumUserAgent, chromiumFonts, chromiumMedia, chromiumArgs, chromiumExtensions, chromiumWebglLimits, storagePolicy, media, webrtc, autoGeo, tags, notes };
}

function exportSettings(profiles) {
  if (!profiles.length || profiles.length > LIMIT) throw new Error('Выберите от 1 до 100 профилей');
  const content = JSON.stringify({ format: FORMAT, version: 1, profiles: profiles.map(profileSettings) }, null, 2);
  if (Buffer.byteLength(content) > MAX_BYTES) throw new Error('Файл настроек превышает 4 МБ');
  return content;
}

function importSettings(bytes, chromiumManifestFor, folderId) {
  if (bytes.length > MAX_BYTES) throw new Error('Файл настроек превышает 4 МБ');
  let document;
  try { document = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('Файл содержит некорректный JSON'); }
  if (document?.format !== FORMAT || document.version !== 1 || !Array.isArray(document.profiles)) {
    throw new Error('Выберите файл настроек Orbit');
  }
  if (!document.profiles.length || document.profiles.length > LIMIT) throw new Error('В файле должно быть от 1 до 100 профилей');
  return document.profiles.map((input, index) => {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Некорректный профиль');
      const profile = profileSettings(input);
      const chromiumManifest = profile.engine === 'chromium' ? chromiumManifestFor(profile.chromiumRuntime) : undefined;
      if (profile.engine === 'chromium' && profile.chromiumRuntime !== chromiumManifest?.id) {
        throw new Error('Для профиля нужна другая проверенная сборка Chromium');
      }
      return { ...cleanProfile(profile, undefined, chromiumManifest), folderId };
    } catch (error) {
      throw new Error(`Профиль ${index + 1}. ${error.message}`);
    }
  });
}

module.exports = { MAX_BYTES, exportSettings, importSettings, profileSettings };
