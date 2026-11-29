// CRX3 parsing, signature verification and unpacking.
//
// Chromium no longer installs CRX files outside the Web Store flow, so the app
// verifies the archive signature itself, unpacks it and loads the result as an
// unpacked extension. The reported identifier is the Web Store one; the unpacked
// folder gets its own identifier, which is how Chromium treats unpacked
// extensions.
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');

const MAGIC = 'Cr24';
const CRX3_VERSION = 3;

function readVarint(buffer, offset) {
  let value = 0;
  let shift = 0;
  let position = offset;
  while (position < buffer.length) {
    const byte = buffer[position];
    position += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset: position };
    shift += 7;
    if (shift > 35) break;
  }
  throw new Error('Повреждён заголовок CRX: некорректный varint');
}

function readFields(buffer) {
  const fields = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    offset = key.offset;
    const fieldNumber = key.value >>> 3;
    const wireType = key.value & 0x7;
    let value;
    if (wireType === 2) {
      const length = readVarint(buffer, offset);
      offset = length.offset;
      value = buffer.subarray(offset, offset + length.value);
      offset += length.value;
    } else if (wireType === 0) {
      const read = readVarint(buffer, offset);
      offset = read.offset;
      value = read.value;
    } else {
      throw new Error('Повреждён заголовок CRX: неизвестный тип поля');
    }
    const list = fields.get(fieldNumber) || [];
    list.push(value);
    fields.set(fieldNumber, list);
  }
  return fields;
}

function extensionIdFromKey(publicKey) {
  const digest = crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 32);
  return digest.split('').map(character => String.fromCharCode(97 + parseInt(character, 16))).join('');
}

function parseCrx(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw new Error('Файл слишком мал для CRX');
  if (buffer.subarray(0, 4).toString('latin1') !== MAGIC) throw new Error('Это не файл CRX');
  const version = buffer.readUInt32LE(4);
  if (version !== CRX3_VERSION) {
    throw new Error(`Поддерживается только CRX3, а файл версии ${version}`);
  }
  const headerSize = buffer.readUInt32LE(8);
  const headerStart = 12;
  const headerEnd = headerStart + headerSize;
  if (headerEnd > buffer.length) throw new Error('Повреждён заголовок CRX: размер больше файла');
  const header = readFields(buffer.subarray(headerStart, headerEnd));
  const proofs = [];
  for (const [field, algorithm] of [[2, 'rsa'], [3, 'ecdsa']]) {
    for (const entry of header.get(field) || []) {
      const proof = readFields(entry);
      const publicKey = (proof.get(1) || [])[0];
      const signature = (proof.get(2) || [])[0];
      if (!publicKey || !signature) throw new Error('Повреждён заголовок CRX: неполная подпись');
      proofs.push({ algorithm, publicKey, signature });
    }
  }
  if (!proofs.length) throw new Error('В CRX нет подписи');
  const signedHeaderData = (header.get(10000) || [])[0];
  if (!signedHeaderData) throw new Error('В CRX нет подписанного заголовка');
  const crxId = (readFields(signedHeaderData).get(1) || [])[0];
  if (!crxId || crxId.length !== 16) throw new Error('В CRX нет идентификатора расширения');
  return { version, proofs, crxId, signedHeaderData, payload: buffer.subarray(headerEnd) };
}

function verifyCrx(buffer) {
  const parsed = parseCrx(buffer);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(parsed.signedHeaderData.length, 0);
  const signedData = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), length,
    parsed.signedHeaderData, parsed.payload]);
  const failures = [];
  let verifiedBy = null;
  for (const proof of parsed.proofs) {
    try {
      const key = proof.algorithm === 'rsa'
        ? { key: proof.publicKey, format: 'der', type: 'spki' }
        : { key: proof.publicKey, format: 'der', type: 'spki' };
      const verifier = crypto.createVerify(proof.algorithm === 'rsa' ? 'sha256' : 'sha256');
      verifier.update(signedData);
      if (verifier.verify(key, proof.signature)) { verifiedBy = proof.algorithm; break; }
      failures.push(proof.algorithm + ': подпись не совпала');
    } catch (error) {
      failures.push(proof.algorithm + ': ' + error.message);
    }
  }
  if (!verifiedBy) throw new Error('Подпись CRX недействительна (' + failures.join('; ') + ')');
  const storeId = extensionIdFromKey(parsed.proofs[0].publicKey);
  const headerId = parsed.crxId.toString('hex').split('').map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  if (storeId !== headerId) throw new Error('Идентификатор в заголовке не совпадает с ключом подписи');
  return { parsed, storeId, verifiedBy };
}

function readManifest(payload) {
  let zip;
  try {
    zip = new AdmZip(payload);
  } catch {
    throw new Error('Полезная нагрузка CRX не является ZIP-архивом');
  }
  const entry = zip.getEntry('manifest.json');
  if (!entry) throw new Error('В расширении нет manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(zip.readAsText(entry));
  } catch {
    throw new Error('manifest.json внутри CRX повреждён');
  }
  if (!manifest || typeof manifest !== 'object' || ![2, 3].includes(manifest.manifest_version)) {
    throw new Error('Неизвестная версия манифеста расширения');
  }
  if (typeof manifest.name !== 'string' || !manifest.name) throw new Error('В манифесте нет имени');
  return { zip, manifest };
}

// Verifies the archive and unpacks it; returns the store id and manifest info.
function unpackCrx(buffer, targetDirectory) {
  const { parsed, storeId, verifiedBy } = verifyCrx(buffer);
  const { zip, manifest } = readManifest(parsed.payload);
  const fs = require('node:fs');
  const path = require('node:path');
  fs.rmSync(targetDirectory, { recursive: true, force: true });
  fs.mkdirSync(targetDirectory, { recursive: true });
  zip.extractAllTo(targetDirectory, true);
  if (!fs.existsSync(path.join(targetDirectory, 'manifest.json'))) {
    throw new Error('После распаковки нет manifest.json');
  }
  return { storeId, verifiedBy, manifest: { name: manifest.name, version: manifest.version,
    manifestVersion: manifest.manifest_version }, directory: targetDirectory };
}

module.exports = { parseCrx, verifyCrx, unpackCrx, extensionIdFromKey, readVarint, readFields };
