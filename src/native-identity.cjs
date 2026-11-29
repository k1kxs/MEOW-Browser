const { randomInt } = require('node:crypto');

const ORBIT_BUILD = 'orbit-0.5.0';
const NOISE_KEYS = Object.freeze(['canvas', 'geometry', 'webgl', 'audio']);
function cleanNativeNoise(input, previous) {
  const source = input === undefined ? previous || {} : input;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Некорректные нативные настройки');
  for (const [key, value] of Object.entries(source)) {
    if (!NOISE_KEYS.includes(key) || typeof value !== 'boolean') throw new Error('Некорректный параметр нативного отпечатка');
  }
  return Object.fromEntries(NOISE_KEYS.map(key => [key, source[key] === true]));
}
function validateNoiseRuntime(runtime, engine, canvas, noise) {
  if (!['official', ORBIT_BUILD].includes(runtime)) throw new Error('Неизвестная сборка движка');
  if (NOISE_KEYS.some(key => noise[key]) && engine !== 'chromium' && (engine !== 'native' || runtime !== ORBIT_BUILD)) {
    throw new Error('Для нативных преобразований нужна собственная сборка Orbit');
  }
  if (noise.canvas && canvas !== 'native') {
    throw new Error('Стабильное преобразование Canvas несовместимо со случайным защищённым чтением');
  }
}
function nativeNoiseConfig(noise, saved = {}) {
  const config = {};
  for (const key of NOISE_KEYS) config[`orbit.${key}.enabled`] = noise[key];
  // Keep the saved operation when toggling features or editing locale. Resetting
  // the fingerprint is the explicit operation that draws new parameters.
  const choose = (key, draw) => saved[key] === undefined ? draw() : saved[key];
  Object.assign(config, {
    'orbit.canvas.startRow': choose('orbit.canvas.startRow', () => randomInt(0, 4)),
    'orbit.canvas.startColumn': choose('orbit.canvas.startColumn', () => randomInt(0, 4)),
    'orbit.canvas.maxCandidates': choose('orbit.canvas.maxCandidates', () => randomInt(8, 33)),
    'orbit.canvas.delta': choose('orbit.canvas.delta', () => randomInt(0, 2) ? 1 : -1),
    'orbit.geometry.factor': choose('orbit.geometry.factor', () => 1 + (randomInt(0, 2) ? 1 : -1) * randomInt(1, 11) / 100000),
    'orbit.webgl.factor': choose('orbit.webgl.factor', () => 1 + (randomInt(0, 2) ? 1 : -1) * randomInt(1, 101) / 1000000),
    'orbit.audio.offset': choose('orbit.audio.offset', () => (randomInt(0, 2) ? 1 : -1) * randomInt(1, 101) / 100),
  });
  validateNativeConfig(config);
  return config;
}
function validateNativeConfig(config) {
  const number = (key, min, max, integer = false) => {
    const value = config[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
        (integer && !Number.isInteger(value))) throw new Error(`Повреждён параметр отпечатка: ${key}`);
  };
  for (const key of NOISE_KEYS) {
    if (typeof config[`orbit.${key}.enabled`] !== 'boolean') throw new Error(`Повреждена политика ${key}`);
  }
  for (const key of ['startRow', 'startColumn', 'maxCandidates']) number(`orbit.canvas.${key}`, 0, 0xffffffff, true);
  number('orbit.canvas.delta', -128, 127, true);
  number('orbit.geometry.factor', 0.000001, 4);
  number('orbit.webgl.factor', 0.000001, 4);
  number('orbit.audio.offset', -100, 100);
}

function cleanChromiumDevice(device) {
  if (device == null) return null;
  const concurrency = device.hardwareConcurrency;
  const memory = device.deviceMemoryGb;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 256) {
    throw new Error('Число потоков CPU должно быть целым числом от 1 до 256');
  }
  if (![2, 4, 8, 16, 32].includes(memory)) {
    throw new Error('Объём памяти должен быть 2, 4, 8, 16 или 32 ГБ');
  }
  return { hardwareConcurrency: concurrency, deviceMemoryGb: memory };
}
function cleanChromiumScreen(screen) {
  if (screen == null) return null;
  if (!screen || typeof screen !== 'object' || Array.isArray(screen)) throw new Error('Некорректные параметры экрана');
  const { width, height, availWidth, availHeight, colorDepth, webglVendor, webglRenderer, scale } = screen;
  const dimension = (value, name) => {
    if (!Number.isInteger(value) || value < 1 || value > 16384) {
      throw new Error(`${name} должен быть целым числом от 1 до 16384`);
    }
    return value;
  };
  const result = {
    width: dimension(width, 'Ширина экрана'),
    height: dimension(height, 'Высота экрана'),
    availWidth: dimension(availWidth ?? width, 'Доступная ширина'),
    availHeight: dimension(availHeight ?? height, 'Доступная высота'),
    colorDepth: colorDepth ?? 24,
    // The scale is applied with --force-device-scale-factor, so screen.width
    // stays in the CSS pixels the profile declares.
    scale: scale === undefined || scale === null ? 1 : Number(scale),
    webglVendor: String(webglVendor ?? '').trim(),
    webglRenderer: String(webglRenderer ?? '').trim(),
  };
  if (![1, 1.25, 1.5, 1.75, 2, 2.5, 3].includes(result.scale)) {
    throw new Error('Масштаб экрана должен быть 1; 1,25; 1,5; 1,75; 2; 2,5 или 3');
  }
  if (result.availWidth > result.width || result.availHeight > result.height) {
    throw new Error('Доступная область экрана не может превышать разрешение');
  }
  if (![24, 30, 32].includes(result.colorDepth)) throw new Error('Глубина цвета должна быть 24, 30 или 32');
  if (!result.webglVendor || result.webglVendor.length > 256) throw new Error('Укажите строку производителя WebGL до 256 символов');
  if (!result.webglRenderer || result.webglRenderer.length > 512) throw new Error('Укажите строку рендерера WebGL до 512 символов');
  return result;
}
function cleanChromiumFonts(input) {
  if (input === null || input === undefined) return null;
  const list = Array.isArray(input) ? input
    : String(input).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const result = [];
  const seen = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('Название шрифта должно быть строкой');
    const name = entry.trim();
    if (!name) continue;
    if (name.length > 96) throw new Error('Название шрифта длиннее 96 символов');
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  if (!result.length) return null;
  if (result.length > 256) throw new Error('В списке шрифтов не больше 256 названий');
  return result;
}
function cleanChromiumMedia(input) {
  if (input === null || input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Некорректные параметры медиаустройств');
  const read = (key, label) => {
    const value = input[key];
    if (value === undefined || value === null) return undefined;
    if (!Number.isInteger(value) || value < 0 || value > 5) {
      throw new Error(`${label}: допустимо целое число от 0 до 5`);
    }
    return value;
  };
  const result = {
    audioinput: read('audioinput', 'Микрофоны'),
    audiooutput: read('audiooutput', 'Динамики'),
    videoinput: read('videoinput', 'Камеры'),
  };
  const cleaned = Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
  return Object.keys(cleaned).length ? cleaned : null;
}
function cleanChromiumWebglLimits(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('Некорректные лимиты WebGL');
  const read = (key, label, minimum, maximum) => {
    const value = input[key];
    if (value === undefined || value === null) return undefined;
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new Error(`${label}: допустимо целое число от ${minimum} до ${maximum}`);
    }
    return value;
  };
  const result = {
    maxTextureSize: read('maxTextureSize', 'Максимальный размер текстуры', 4096, 32768),
    maxRenderbufferSize: read('maxRenderbufferSize', 'Максимальный размер renderbuffer', 4096, 32768),
    maxCubeMapTextureSize: read('maxCubeMapTextureSize', 'Максимальный размер кубической текстуры', 2048, 16384),
  };
  const cleaned = Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
  return Object.keys(cleaned).length ? cleaned : null;
}
function chromiumIdentityEnvironment(config, inherited = process.env, device, timezone, position, screen, fonts, media, webglLimits) {
  const identityVariable = 'ORBIT_CHROMIUM_IDENTITY';
  const deviceVariable = 'ORBIT_CHROMIUM_DEVICE_IDENTITY';
  const timezoneVariable = 'ORBIT_CHROMIUM_TIMEZONE';
  const latitudeVariable = 'ORBIT_GEO_LATITUDE';
  const longitudeVariable = 'ORBIT_GEO_LONGITUDE';
  const screenVariable = 'ORBIT_CHROMIUM_SCREEN';
  const fontsVariable = 'ORBIT_CHROMIUM_FONTS';
  const mediaVariable = 'ORBIT_CHROMIUM_MEDIA';
  const webglLimitsVariable = 'ORBIT_CHROMIUM_WEBGL_LIMITS';
  const privateVariables = new Set([identityVariable, deviceVariable, timezoneVariable, latitudeVariable,
    longitudeVariable, screenVariable, fontsVariable, mediaVariable, webglLimitsVariable]);
  // Windows treats environment keys as case insensitive. Remove inherited
  // variants so a child receives only settings from the intended profile.
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => !privateVariables.has(key.toUpperCase())));
  const cleanedScreen = screen === undefined || screen === null ? null : cleanChromiumScreen(screen);
  if (screen !== undefined && screen !== null && !cleanedScreen) throw new Error('Некорректные параметры экрана Chromium');
  // A screen setting still needs the full document, so fall back to the
  // disabled noise configuration instead of rejecting the launch.
  const effectiveConfig = config === undefined && cleanedScreen
    ? nativeNoiseConfig(cleanNativeNoise({})) : config;
  if (effectiveConfig !== undefined) {
    validateNativeConfig(effectiveConfig);
    const fields = ['canvas.enabled', 'canvas.startRow', 'canvas.startColumn',
      'canvas.maxCandidates', 'canvas.delta', 'geometry.enabled', 'geometry.factor',
      'webgl.enabled', 'webgl.factor', 'audio.enabled', 'audio.offset'];
    const wire = Object.fromEntries(fields.map(key => [key, effectiveConfig[`orbit.${key}`]]));
    if (cleanedScreen) {
      // Screen identity travels in the same document as the noise settings:
      // this channel is the one measured to reach sandboxed renderers.
      Object.assign(wire, {
        'screen.width': cleanedScreen.width, 'screen.height': cleanedScreen.height,
        'screen.availWidth': cleanedScreen.availWidth, 'screen.availHeight': cleanedScreen.availHeight,
        'screen.colorDepth': cleanedScreen.colorDepth,
        'webgl.vendor': cleanedScreen.webglVendor, 'webgl.renderer': cleanedScreen.webglRenderer,
      });
    }
    env[identityVariable] = JSON.stringify(wire);
  }
  if (device !== undefined) {
    if (device === null) throw new Error('Некорректные параметры CPU и памяти');
    env[deviceVariable] = JSON.stringify(cleanChromiumDevice(device));
  }
  if (timezone !== undefined) {
    if (typeof timezone !== 'string' || !timezone) throw new Error('Неверный часовой пояс Chromium');
    const canonical = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
    env[timezoneVariable] = /^[+-]/.test(canonical) ? `GMT${canonical}` : canonical;
  }
  if (position !== undefined) {
    const { latitude, longitude } = position;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
      throw new Error('GeoIP не вернул допустимые координаты. Выберите окружение вручную.');
    }
    env[latitudeVariable] = String(latitude);
    env[longitudeVariable] = String(longitude);
  }
  if (fonts !== undefined && fonts !== null) {
    const cleaned = cleanChromiumFonts(fonts);
    if (!cleaned) throw new Error('Некорректный набор шрифтов Chromium');
    env[fontsVariable] = JSON.stringify(cleaned);
  }
  if (media !== undefined && media !== null) {
    const cleaned = cleanChromiumMedia(media);
    if (!cleaned) throw new Error('Некорректные параметры медиаустройств Chromium');
    env[mediaVariable] = JSON.stringify(cleaned);
  }
  if (webglLimits !== undefined && webglLimits !== null) {
    const cleaned = cleanChromiumWebglLimits(webglLimits);
    if (!cleaned) throw new Error('Некорректные лимиты WebGL Chromium');
    env[webglLimitsVariable] = JSON.stringify(cleaned);
  }
  return env;
}
module.exports = { ORBIT_BUILD, NOISE_KEYS, cleanNativeNoise, validateNoiseRuntime, nativeNoiseConfig,
  validateNativeConfig, cleanChromiumDevice, cleanChromiumScreen, cleanChromiumFonts, cleanChromiumMedia, cleanChromiumWebglLimits, chromiumIdentityEnvironment };
