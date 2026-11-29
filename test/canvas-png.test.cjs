const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { decodePng } = require('./helpers/canvas-png.cjs');

// CRCs are not consumed by the fixture decoder (not a general PNG validator).
function chunk(type, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  data.copy(result, 8);
  return result;
}

function fixture(filter = 0, channels = 4) {
  const width = 3, height = 2, stride = width * channels;
  const rgba = [0, 25, 250, 0, 255, 128, 64, 127, 40, 90, 80, 255,
    255, 0, 80, 35, 5, 200, 50, 90, 20, 250, 110, 120];
  const pixels = Buffer.from(channels === 4 ? rgba : rgba.filter((_, i) => i % 4 !== 3));
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= channels ? pixels[i - channels] : 0;
      const b = y ? pixels[i - stride] : 0;
      const c = y && x >= channels ? pixels[i - stride - channels] : 0;
      const distances = [a, b, c].map(value => Math.abs(a + b - c - value));
      const paeth = [a, b, c][distances.indexOf(Math.min(...distances))];
      raw[y * (stride + 1) + 1 + x] = (pixels[i] -
        [0, a, b, Math.floor((a + b) / 2), paeth][filter]) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const compressed = zlib.deflateSync(raw);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header), chunk('IDAT', compressed.subarray(0, 5)),
    chunk('IDAT', compressed.subarray(5)), chunk('IEND', Buffer.alloc(0))]);
  return { png, pixels: rgba.map((value, i) => channels === 3 && i % 4 === 3 ? 255 : value) };
}

test('Canvas fixture decoder reconstructs RGB and RGBA using all five PNG filters', () => {
  for (const channels of [3, 4]) for (let filter = 0; filter <= 4; filter++) {
    const { png, pixels } = fixture(filter, channels);
    assert.deepEqual(decodePng(png.toString('base64')), { width: 3, height: 2, pixels });
  }
});

test('Canvas fixture decoder rejects truncated, oversized and unsupported PNGs', () => {
  const { png } = fixture();
  assert.throws(() => decodePng(png.subarray(0, -1).toString('base64')));
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(4097, 16);
  assert.throws(() => decodePng(oversized.toString('base64')));
  const grayscale = Buffer.from(png);
  grayscale[25] = 0;
  assert.throws(() => decodePng(grayscale.toString('base64')));
  const invalidLength = Buffer.from(png);
  invalidLength.writeUInt32BE(0xffffffff, 8);
  assert.throws(() => decodePng(invalidLength.toString('base64')));
});
