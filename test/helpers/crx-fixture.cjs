// Builds a valid CRX3 archive for tests: a signed extension whose content
// script writes a DOM marker, so end-to-end checks can prove it ran.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');

function varint(value) {
  const bytes = [];
  let current = value;
  while (current >= 0x80) {
    bytes.push((current & 0x7f) | 0x80);
    current >>>= 7;
  }
  bytes.push(current);
  return Buffer.from(bytes);
}

function lengthDelimited(fieldNumber, payload) {
  return Buffer.concat([varint((fieldNumber << 3) | 2), varint(payload.length), payload]);
}

function buildZip(marker) {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    manifest_version: 3, name: 'Orbit CRX Fixture', version: '1.2.3',
    content_scripts: [{ matches: ['<all_urls>'], js: ['marker.js'], run_at: 'document_start' }],
  }, null, 2)));
  zip.addFile('marker.js', Buffer.from(`document.documentElement.dataset.orbitExt = '${marker}';`));
  return zip.toBuffer();
}

function extensionIdFromKey(publicKey) {
  const digest = crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 32);
  return digest.split('').map(character => String.fromCharCode(97 + parseInt(character, 16))).join('');
}

function buildCrx({ marker = 'crx', publicKey = null, tamper = false } = {}) {
  const { publicKey: key, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyDer = key.export({ format: 'der', type: 'spki' });
  const zipBuffer = buildZip(marker);
  const crxId = crypto.createHash('sha256').update(keyDer).digest().subarray(0, 16);
  const signedHeaderData = lengthDelimited(1, crxId);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedHeaderData.length, 0);
  const payload = tamper ? Buffer.concat([zipBuffer, Buffer.from([0])]) : zipBuffer;
  const signedData = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), length,
    signedHeaderData, payload]);
  const signature = crypto.sign('sha256', signedData, privateKey);
  const proof = Buffer.concat([lengthDelimited(1, keyDer), lengthDelimited(2, signature)]);
  const header = Buffer.concat([lengthDelimited(2, proof), lengthDelimited(10000, signedHeaderData)]);
  const headerSize = Buffer.alloc(4);
  headerSize.writeUInt32LE(header.length, 0);
  const crx = Buffer.concat([Buffer.from('Cr24', 'latin1'), Buffer.from([3, 0, 0, 0]), headerSize, header, payload]);
  return { buffer: crx, storeId: extensionIdFromKey(keyDer), marker, zipBuffer };
}

function writeFixture(options) {
  const built = buildCrx(options);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-crx-'));
  const file = path.join(directory, 'fixture.crx');
  fs.writeFileSync(file, built.buffer);
  return { ...built, file, directory };
}

module.exports = { buildCrx, writeFixture, extensionIdFromKey, buildZip };
