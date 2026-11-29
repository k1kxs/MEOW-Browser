const fs = require('node:fs');
const path = require('node:path');
const REQUIRED = ['navigator.userAgent', 'navigator.platform', 'navigator.hardwareConcurrency',
  'screen.width', 'screen.height', 'webGl:vendor', 'webGl:renderer', 'timezone', 'locale:language', 'fonts'];
function inspectProperties(properties) {
  if (!Array.isArray(properties) || properties.some(p => !p || typeof p.property !== 'string')) throw new Error('Некорректный манифест движка');
  const supported = new Set(properties.filter(p => !p.removed).map(p => p.property));
  const complete = keys => keys.every(key => supported.has(key));
  return { missing: REQUIRED.filter(key => !supported.has(key)),
    nativeNavigator: supported.has('navigator.userAgent') && supported.has('navigator.platform'),
    nativeScreen: supported.has('screen.width') && supported.has('screen.height'),
    nativeWebGL: supported.has('webGl:vendor') && supported.has('webGl:renderer'),
    nativeFonts: supported.has('fonts'), nativeLocale: supported.has('timezone') && supported.has('locale:language'),
    mediaDevices: supported.has('mediaDevices:enabled'),
    nativeMediaCounts: complete(['mediaDevices:enabled', 'mediaDevices:micros', 'mediaDevices:webcams', 'mediaDevices:speakers']),
    canvasSeed: supported.has('canvas:seed'), audioSeed: supported.has('audio:seed'),
    orbitCanvas: complete(['orbit.canvas.enabled', 'orbit.canvas.startRow', 'orbit.canvas.startColumn', 'orbit.canvas.maxCandidates', 'orbit.canvas.delta']),
    orbitGeometry: complete(['orbit.geometry.enabled', 'orbit.geometry.factor']),
    orbitWebGL: complete(['orbit.webgl.enabled', 'orbit.webgl.factor']),
    orbitAudio: complete(['orbit.audio.enabled', 'orbit.audio.offset']),
  };
}
function readCapabilities(executable) {
  const properties = JSON.parse(fs.readFileSync(path.join(path.dirname(executable), 'properties.json'), 'utf8'));
  return inspectProperties(properties);
}
module.exports = { readCapabilities, inspectProperties };
