// Curated catalog for generating a coherent Chromium identity, matching the
// "generate fingerprint" flow of Octo. Values describe common Windows machines:
// the resolution and the GPU strings a real user of that machine would report.
const { randomInt } = require('node:crypto');

const SCREENS = [
  { width: 1920, height: 1080, scale: 1 },
  { width: 1920, height: 1080, scale: 1.25 },
  { width: 2560, height: 1440, scale: 1 },
  { width: 2560, height: 1440, scale: 1.25 },
  { width: 1366, height: 768, scale: 1 },
  { width: 1536, height: 864, scale: 1.25 },
  { width: 1600, height: 900, scale: 1 },
  { width: 1680, height: 1050, scale: 1 },
  { width: 2880, height: 1620, scale: 1.5 },
  { width: 2560, height: 1600, scale: 2 },
  { width: 3840, height: 2160, scale: 1.5 },
  { width: 3840, height: 2160, scale: 2 },
  { width: 1920, height: 1200, scale: 1 },
  { width: 2560, height: 1080, scale: 1 },
  { width: 3440, height: 1440, scale: 1 },
  { width: 2880, height: 1800, scale: 2 },
];

// WebGL strings in the exact ANGLE form Chromium exposes on Windows. The
// capability numbers are what ANGLE's D3D11 backend reports for such a GPU.
const GPUS = [
  { vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 12, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER (0x000021C4) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 8, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 16, memory: 32, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon RX 6600 (0x00000073) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 8, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 8, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 4, memory: 8, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 8, memory: 8, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 12, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },

  { vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 12, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 6, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon RX 7600 (0x00007480) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 8, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },
  { vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056C0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    cpu: 12, memory: 16, maxTextureSize: 16384, maxRenderbufferSize: 16384, maxCubeMapTextureSize: 16384 },];

// Font sets that a clean Windows install usually has; Cyrillic coverage included.
const FONTSETS = [
  ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia', 'Segoe UI', 'Tahoma',
    'Times New Roman', 'Trebuchet MS', 'Verdana'],
  ['Arial', 'Calibri', 'Consolas', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Verdana'],
  ['Arial', 'Calibri', 'Cambria', 'Candara', 'Consolas', 'Constantia', 'Corbel', 'Georgia',
    'Segoe UI', 'Tahoma', 'Times New Roman', 'Verdana'],
  ['Arial', 'Consolas', 'Courier New', 'Segoe UI', 'Tahoma', 'Times New Roman'],

  ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Segoe UI', 'Tahoma', 'Times New Roman',
    'Verdana', 'Trebuchet MS', 'Candara'],];

function pick(list, random) {
  return list[random(0, list.length)];
}

function userAgent(engineMajor, random) {
  const build = random(6000, 7300);
  const patch = random(0, 120);
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${engineMajor}.0.${build}.${patch} Safari/537.36`;
}

function generateChromiumIdentity(engineMajor, random = randomInt) {
  if (!Number.isInteger(engineMajor) || engineMajor < 100) throw new Error('Неизвестная мажорная версия движка');
  const screen = pick(SCREENS, random);
  const gpu = pick(GPUS, random);
  const fonts = pick(FONTSETS, random);
  // A Windows taskbar takes 40 physical pixels; the screen API reports CSS pixels.
  const availHeight = Math.max(Math.round(screen.height * 0.75), screen.height - Math.round(40 / screen.scale));
  return {
    chromiumScreen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.width,
      availHeight,
      colorDepth: 24,
      scale: screen.scale,
      webglVendor: gpu.vendor,
      webglRenderer: gpu.renderer,
    },
    chromiumDevice: { hardwareConcurrency: gpu.cpu, deviceMemoryGb: gpu.memory },
    chromiumWebglLimits: {
      maxTextureSize: gpu.maxTextureSize,
      maxRenderbufferSize: gpu.maxRenderbufferSize,
      maxCubeMapTextureSize: gpu.maxCubeMapTextureSize,
    },
    chromiumFonts: [...fonts],
    chromiumMedia: { audioinput: 1, audiooutput: 1, videoinput: 1 },
    chromiumUserAgent: userAgent(engineMajor, random),
  };
}

module.exports = { SCREENS, GPUS, FONTSETS, generateChromiumIdentity, userAgent };
