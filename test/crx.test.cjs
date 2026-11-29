const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCrx, verifyCrx, unpackCrx } = require('../src/crx.cjs');
const { buildCrx, writeFixture } = require('./helpers/crx-fixture.cjs');

test('a valid CRX3 archive is parsed, verified and unpacked', () => {
  const fixture = writeFixture({ marker: 'verified' });
  try {
    const parsed = parseCrx(fixture.buffer);
    assert.equal(parsed.version, 3);
    assert.ok(parsed.proofs.length >= 1);
    assert.equal(parsed.crxId.length, 16);
    const verified = verifyCrx(fixture.buffer);
    assert.equal(verified.storeId, fixture.storeId, 'store id derives from the signing key');
    assert.equal(verified.verifiedBy, 'rsa');
    const target = path.join(fixture.directory, 'unpacked');
    const result = unpackCrx(fixture.buffer, target);
    assert.equal(result.storeId, fixture.storeId);
    assert.equal(result.manifest.name, 'Orbit CRX Fixture');
    assert.equal(result.manifest.version, '1.2.3');
    assert.equal(result.manifest.manifestVersion, 3);
    assert.ok(fs.existsSync(path.join(target, 'manifest.json')));
    assert.ok(fs.readFileSync(path.join(target, 'marker.js'), 'utf8').includes('verified'));
  } finally { fs.rmSync(fixture.directory, { recursive: true, force: true }); }
});

test('tampered payloads and malformed archives are rejected', () => {
  // Changing the payload after signing must invalidate the signature.
  const signed = buildCrx();
  const tampered = Buffer.from(signed.buffer);
  tampered[tampered.length - 5] ^= 0xff;
  assert.throws(() => verifyCrx(tampered), /Подпись CRX недействительна/);

  assert.throws(() => verifyCrx(Buffer.from('not a crx file at all', 'latin1')), /не файл CRX|слишком мал/);

  const valid = buildCrx();
  const truncated = valid.buffer.subarray(0, 20);
  assert.throws(() => verifyCrx(truncated), /Повреждён заголовок CRX|размер больше файла/);

  const wrongVersion = Buffer.from(valid.buffer);
  wrongVersion.writeUInt32LE(2, 4);
  assert.throws(() => verifyCrx(wrongVersion), /только CRX3/);

});

test('unpacking replaces the previous contents of the target folder', () => {
  const first = writeFixture({ marker: 'one' });
  const second = writeFixture({ marker: 'two' });
  try {
    const target = path.join(first.directory, 'extension');
    unpackCrx(first.buffer, target);
    fs.writeFileSync(path.join(target, 'stale-file.txt'), 'stale');
    unpackCrx(second.buffer, target);
    assert.equal(fs.existsSync(path.join(target, 'stale-file.txt')), false, 'stale files removed');
    assert.ok(fs.readFileSync(path.join(target, 'marker.js'), 'utf8').includes('two'));
  } finally {
    fs.rmSync(first.directory, { recursive: true, force: true });
    fs.rmSync(second.directory, { recursive: true, force: true });
  }
});
