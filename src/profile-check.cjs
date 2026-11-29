// Self-check of a launched profile: compares what the page actually observes
// with what the profile declares, so a user can see whether the platform
// applied every channel. Pure comparison logic lives here; the IPC handler
// launches the profile and collects the observation.

// Families the page can probe. Generic targets such as Consolas, Times New
// Roman and Segoe UI always pass through the font filter, so they are excluded
// from the "outside the list" check.
const FONT_PROBES = ['Arial', 'Calibri', 'Georgia', 'Verdana', 'Consolas'];
const GENERIC_TARGETS = ['Consolas', 'Times New Roman', 'Segoe UI', 'Courier New'];

// Page-side script: collects only values the profile is expected to control.
const OBSERVE_SCRIPT = `(async () => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl');
  const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
  const probe = document.createElement('canvas').getContext('2d');
  const measure = family => { probe.font = '72px ' + family; return probe.measureText('mmmmmmmmmmlli1WQ@#').width; };
  const generic = measure('monospace');
  const seen = name => measure('"' + name + '", monospace') !== generic;
  const counts = { audioinput: 0, audiooutput: 0, videoinput: 0 };
  let mediaError = null;
  try {
    for (const device of await navigator.mediaDevices.enumerateDevices()) {
      if (device.kind in counts) counts[device.kind] += 1;
    }
  } catch (error) { mediaError = error.name; }
  return {
    screen: {
      width: screen.width, height: screen.height,
      availWidth: screen.availWidth, availHeight: screen.availHeight,
      colorDepth: screen.colorDepth, devicePixelRatio: window.devicePixelRatio,
      orientationType: screen.orientation ? screen.orientation.type : null,
      isExtended: screen.isExtended,
    },
    webgl: info ? {
      vendor: gl.getParameter(info.UNMASKED_VENDOR_WEBGL),
      renderer: gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxCubeMapTextureSize: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE),
    } : null,
    fonts: Object.fromEntries(${JSON.stringify(FONT_PROBES)}.map(name => [name, seen(name)])),
    media: { ...counts, error: mediaError },
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    cpu: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory ?? null,
    canvasStable: (() => {
      const draw = () => {
        const c = document.createElement('canvas');
        c.width = 120; c.height = 40;
        const context = c.getContext('2d');
        context.fillStyle = '#123456';
        context.fillRect(0, 0, 120, 40);
        context.font = '16px Arial';
        context.fillStyle = '#fedcba';
        context.fillText('Orbit 0123', 4, 24);
        return c.toDataURL();
      };
      return draw() === draw();
    })(),
    // ICE candidates are collected to detect a direct-connection leak: a
    // candidate may only carry an IP when the profile explicitly allows real
    // WebRTC. mDNS names do not expose the local address and are not a leak.
    webRTC: await (async () => {
      if (typeof RTCPeerConnection !== 'function') return { supported: false, candidates: [] };
      try {
        const connection = new RTCPeerConnection({ iceServers: [] });
        const candidates = new Set();
        const finished = new Promise(resolve => {
          connection.onicecandidate = event => {
            if (!event.candidate) { resolve(); return; }
            candidates.add(event.candidate.candidate);
          };
          setTimeout(resolve, 1500);
        });
        connection.createDataChannel('orbit-probe');
        await connection.setLocalDescription(await connection.createOffer());
        await finished;
        connection.close();
        return { supported: true, candidates: [...candidates] };
      } catch (error) { return { supported: true, candidates: [], error: error.name }; }
    })(),
  };
})()`;

function row(name, expected, actual) {
  const normalize = value => (value === undefined || value === null ? null : value);
  const ok = JSON.stringify(normalize(expected)) === JSON.stringify(normalize(actual));
  return { name, expected: normalize(expected), actual: normalize(actual), ok };
}

const RAW_IPV4 = /(?:^|[^\d.])(\d{1,3}\.){3}\d{1,3}(?:[^\d.]|$)/;
const RAW_IPV6 = /\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/i;

function exposesRawIp(candidate) {
  return RAW_IPV4.test(candidate) || RAW_IPV6.test(candidate);
}

// A profile that keeps WebRTC off or proxied must not expose a raw address in
// ICE candidates; a "browser-like" profile is allowed to.
function webRtcRows(profile, observed) {
  if (!observed.webRTC || observed.webRTC.supported === false) return [];
  if (profile.webrtc === 'real') return [];
  const candidates = Array.isArray(observed.webRTC.candidates) ? observed.webRTC.candidates : [];
  const leaking = candidates.filter(exposesRawIp);
  return [row('WebRTC: IP в кандидатах', false, leaking.length > 0)];
}

function compare(profile, observed) {
  const rows = [];
  const screen = profile.chromiumScreen;
  if (screen) {
    rows.push(row('Ширина экрана', screen.width, observed.screen.width));
    rows.push(row('Высота экрана', screen.height, observed.screen.height));
    rows.push(row('Доступная ширина', screen.availWidth ?? screen.width, observed.screen.availWidth));
    rows.push(row('Доступная высота', screen.availHeight ?? screen.height, observed.screen.availHeight));
    rows.push(row('Глубина цвета', screen.colorDepth, observed.screen.colorDepth));
    rows.push(row('Масштаб', screen.scale, observed.screen.devicePixelRatio));
    rows.push(row('Ориентация', screen.width >= screen.height ? 'landscape-primary' : 'portrait-primary',
      observed.screen.orientationType));
    // Firefox has no screen.isExtended; the row is compared only where the API exists.
    if (observed.screen.isExtended !== null && observed.screen.isExtended !== undefined) {
      rows.push(row('Один дисплей', false, observed.screen.isExtended));
    }
    if (observed.webgl) {
      rows.push(row('Производитель WebGL', screen.webglVendor, observed.webgl.vendor));
      rows.push(row('Рендерер WebGL', screen.webglRenderer, observed.webgl.renderer));
    }
  }
  const limits = profile.chromiumWebglLimits;
  if (limits && observed.webgl) {
    if (limits.maxTextureSize) rows.push(row('Лимит текстуры', limits.maxTextureSize, observed.webgl.maxTextureSize));
    if (limits.maxRenderbufferSize) rows.push(row('Лимит renderbuffer', limits.maxRenderbufferSize,
      observed.webgl.maxRenderbufferSize));
    if (limits.maxCubeMapTextureSize) rows.push(row('Лимит кубической текстуры', limits.maxCubeMapTextureSize,
      observed.webgl.maxCubeMapTextureSize));
  }
  const declaredFonts = Array.isArray(profile.chromiumFonts) ? profile.chromiumFonts : [];
  if (declaredFonts.length) {
    // Generic targets always pass through the filter and cannot be detected by
    // width comparison, so only ordinary families are asserted as visible.
    for (const name of declaredFonts.filter(family =>
      FONT_PROBES.includes(family) && !GENERIC_TARGETS.includes(family))) {
      rows.push(row('Шрифт ' + name, true, observed.fonts[name] ?? false));
    }
    for (const name of FONT_PROBES.filter(family =>
      !declaredFonts.includes(family) && !GENERIC_TARGETS.includes(family))) {
      rows.push(row('Шрифт ' + name + ' вне списка', false, observed.fonts[name] ?? false));
    }
  }
  if (profile.chromiumMedia) {
    for (const [key, label] of [['audioinput', 'Микрофоны'], ['audiooutput', 'Динамики'],
      ['videoinput', 'Камеры']]) {
      const declared = profile.chromiumMedia[key];
      if (declared === undefined) continue;
      // Counts above the number of real devices are clamped, so the check
      // verifies the upper bound instead of an exact match.
      const actual = observed.media[key];
      // Neither engine invents devices beyond the host, so a lower number is a
      // system limit rather than a profile error; it is reported as such.
      rows.push({ name: label, expected: declared, actual,
        ok: actual === null ? false : actual <= declared,
        clamped: actual !== null && actual < declared,
        note: actual !== null && actual < declared ? 'ограничено системой' : null });
    }
  }
  const device = profile.chromiumDevice;
  if (device) {
    rows.push(row('Потоки CPU', device.hardwareConcurrency, observed.cpu));
    rows.push(row('Память, ГБ', device.deviceMemoryGb, observed.memory));
  }
  if (profile.chromiumUserAgent) {
    rows.push(row('User-Agent', profile.chromiumUserAgent, observed.userAgent));
    // A profile must not claim a platform in its UA that contradicts the
    // platform the engine actually reports.
    const uaWindows = /Windows/i.test(profile.chromiumUserAgent);
    const platformWindows = typeof observed.platform === 'string' && /^Win/i.test(observed.platform);
    rows.push(row('Платформа соответствует UA', true, uaWindows === platformWindows));
  }
  if (profile.timezone) rows.push(row('Часовой пояс', profile.timezone, observed.timezone));
  if (profile.locale) rows.push(row('Язык интерфейса', profile.locale, observed.language));
  rows.push(...webRtcRows(profile, observed));
  rows.push(row('Повторяемость canvas', true, observed.canvasStable));
  return rows;
}

function summarize(rows) {
  const failed = rows.filter(item => !item.ok);
  const clamped = rows.filter(item => item.clamped).length;
  return { total: rows.length, failed: failed.length, clamped, passed: failed.length === 0 };
}

// Orbit Engine keeps its declared values in the saved identity config, which
// uses Camoufox keys such as "screen.width" and "navigator.userAgent".
function compareNative(profile, observed) {
  const config = profile.identity?.config || {};
  const rows = [];
  if (config['screen.width']) {
    rows.push(row('Ширина экрана', config['screen.width'], observed.screen.width));
    rows.push(row('Высота экрана', config['screen.height'], observed.screen.height));
    rows.push(row('Ориентация',
      config['screen.width'] >= config['screen.height'] ? 'landscape-primary' : 'portrait-primary',
      observed.screen.orientationType));
    // Firefox has no screen.isExtended; the row is compared only where the API exists.
    if (observed.screen.isExtended !== null && observed.screen.isExtended !== undefined) {
      rows.push(row('Один дисплей', false, observed.screen.isExtended));
    }
  }
  if (config['navigator.hardwareConcurrency']) {
    rows.push(row('Потоки CPU', config['navigator.hardwareConcurrency'], observed.cpu));
  }
  if (config['navigator.userAgent']) {
    rows.push(row('User-Agent', config['navigator.userAgent'], observed.userAgent));
  }
  if (config['navigator.platform']) {
    rows.push(row('Платформа', config['navigator.platform'], observed.platform));
  }
  if (config.timezone) rows.push(row('Часовой пояс', config.timezone, observed.timezone));
  const language = [config['locale:language'], config['locale:region']].filter(Boolean).join('-');
  if (language) rows.push(row('Язык интерфейса', language, observed.language));
  if (config['webGl:renderer'] && observed.webgl) {
    rows.push(row('Рендерер WebGL', config['webGl:renderer'], observed.webgl.renderer));
  }
  const media = { audioinput: config['mediaDevices:micros'], audiooutput: config['mediaDevices:speakers'],
    videoinput: config['mediaDevices:webcams'] };
  for (const [key, label] of [['audioinput', 'Микрофоны'], ['audiooutput', 'Динамики'],
    ['videoinput', 'Камеры']]) {
    const declared = media[key];
    if (declared === undefined || declared === null) continue;
    const actual = observed.media[key];
    rows.push({ name: label, expected: declared, actual,
      ok: actual === null ? false : actual <= declared,
      clamped: actual !== null && actual < declared,
      note: actual !== null && actual < declared ? 'ограничено системой' : null });
  }
  // Orbit Engine randomizes canvas noise on every read, so identical draws
  // differ. The row is reported as measured instead of being hidden.
  rows.push(row('Стабильность canvas', 'совпадает', observed.canvasStable ? 'совпадает' : 'различается'));
  rows.push(...webRtcRows(profile, observed));
  return rows;
}

module.exports = { OBSERVE_SCRIPT, compare, compareNative, summarize, row, FONT_PROBES, GENERIC_TARGETS };
