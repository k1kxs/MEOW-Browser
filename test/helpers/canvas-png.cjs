const assert = require('node:assert/strict');
const zlib = require('node:zlib');

// Bounded decoder for small RGB8 and RGBA8 PNG fixtures, outside the engine
// under test so decoding cannot apply its Canvas transform a second time.
function decodePng(encoded) {
  const png = Buffer.from(encoded, 'base64');
  assert.ok(png.length <= 1024 * 1024, 'PNG fixture too large');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const compressed = [];
  let width, height, channels, ended = false;
  for (let offset = 8; offset < png.length;) {
    assert.ok(offset + 12 <= png.length, 'Truncated PNG chunk');
    const length = png.readUInt32BE(offset);
    assert.ok(length <= png.length - offset - 12, 'Truncated PNG data');
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (width === undefined) assert.equal(type, 'IHDR');
    if (type === 'IHDR') {
      assert.equal(width, undefined, 'Duplicate header');
      assert.equal(length, 13);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.ok(width > 0 && height > 0 && width * height <= 4096);
      assert.equal(data[8], 8);
      assert.ok(data[9] === 2 || data[9] === 6, 'Expected RGB or RGBA');
      assert.deepEqual([...data.subarray(10)], [0, 0, 0]);
      channels = data[9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      compressed.push(data);
    } else if (type === 'IEND') {
      assert.equal(length, 0);
      assert.equal(offset + 12, png.length);
      ended = true;
      break;
    } else {
      assert.notEqual(type, 'tRNS', 'Unsupported PNG color-key transparency');
      assert.ok(type[0] === type[0].toLowerCase(), 'Unsupported critical chunk');
    }
    offset += length + 12;
  }
  assert.ok(ended && compressed.length, 'Incomplete PNG');
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(compressed), {
    maxOutputLength: height * (stride + 1),
  });
  assert.equal(raw.length, height * (stride + 1));
  const pixels = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    assert.ok(filter <= 4, 'Unsupported PNG filter');
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= channels ? pixels[i - channels] : 0;
      const b = y ? pixels[i - stride] : 0;
      const c = y && x >= channels ? pixels[i - stride - channels] : 0;
      pixels[i] = (raw[y * (stride + 1) + 1 + x] +
        [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter]) & 255;
    }
  }
  const rgba = channels === 4 ? [...pixels] : [];
  if (channels === 3) for (let i = 0; i < pixels.length; i += channels) {
    rgba.push(pixels[i], pixels[i + 1], pixels[i + 2], 255);
  }
  return { width, height, pixels: rgba };
}

module.exports = { decodePng };
