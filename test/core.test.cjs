const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const https = require('node:https');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { cleanProfile, publicProfile, proxyUrl } = require('../src/config.cjs');
const { Store } = require('../src/store.cjs');

test('profile locale is canonical and invalid language tags fail before save', () => {
  assert.equal(cleanProfile({name: 'Language', locale: 'EN-us'}).locale, 'en-US');
  assert.throws(() => cleanProfile({name: 'Language', locale: 'en-12'}), /Неверный язык/);
});
const { startProxy } = require('../src/proxy.cjs');
const { startupProxyPrefs } = require('../src/native-engine.cjs');
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));
function request(url, target) { return new Promise((resolve, reject) => { const req = http.get(url, { path: target }, res => { let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, body })); }); req.on('error', reject); req.setTimeout(5000, () => req.destroy(new Error('timeout'))); }); }
test('validates profiles and never discloses stored proxy passwords', () => {
  const p = cleanProfile({ name: 'Канал', proxy: { protocol: 'socks5', host: '127.0.0.1', port: 1080, username: 'a@b', password: 'secret:@' } });
  assert.equal(publicProfile(p).proxy.password, undefined);
  assert.equal(publicProfile(p).proxy.hasPassword, true);
  assert.equal(new URL(proxyUrl(p.proxy)).password, 'secret%3A%40');
  assert.equal(cleanProfile({ ...p, proxy: { ...p.proxy, password: undefined } }, p).proxy.password, 'secret:@');
  for (const input of [{ name: '' }, { name: 'x', startUrl: 'file:///c:/Windows' }, { name: 'x', timezone: 'Invalid/Zone' }, { name: 'x', proxy: { protocol: 'http', host: 'evil/path', port: 80 } }]) assert.throws(() => cleanProfile(input));
});
test('blank startup, saved URL and explicit clearing survive settings edits', () => {
  const blank = cleanProfile({ name: 'Profile' });
  assert.equal(blank.startUrl, 'about:blank');
  assert.equal(cleanProfile(blank).startUrl, 'about:blank');
  const existing = cleanProfile({ ...blank, startUrl: 'example.com' });
  assert.equal(cleanProfile({ name: 'Rename' }, existing).startUrl, 'https://example.com/');
  assert.equal(cleanProfile({ name: 'Clear', startUrl: '   ' }, existing).startUrl, 'about:blank');
  assert.throws(() => cleanProfile({ name: 'Invalid', startUrl: 'about:config' }));
});
test('native startup routing covers both HTTP and HTTPS before automation attaches', () => {
  const prefs = startupProxyPrefs({ url: 'http://127.0.0.1:12345' });
  assert.equal(prefs['network.proxy.type'], 1);
  assert.equal(prefs['network.proxy.http_port'], 12345);
  assert.equal(prefs['network.proxy.ssl_port'], 12345);
  assert.equal(prefs['network.proxy.no_proxies_on'], '');
  assert.equal(prefs['network.proxy.failover_direct'], false);
  assert.equal(startupProxyPrefs(null)['network.proxy.type'], 0);
  for (const url of ['http://external.example:1234', 'https://127.0.0.1:1234', 'http://user:pass@127.0.0.1:1234']) assert.throws(() => startupProxyPrefs({url}));
});
test('store round trips and rolls back changes if encryption fails', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-'));
  const crypto = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  try {
    const store = new Store(directory, crypto); store.load(); const p = cleanProfile({ name: 'x' }); store.put(p);
    const reloaded = new Store(directory, crypto); reloaded.load(); assert.deepEqual(reloaded.profiles, [p]);
    assert.deepEqual(reloaded.folders, []);
    const folder = { id: 'fixture-folder', name: 'Обзоры' };
    const assigned = { ...p, folderId: folder.id };
    store.commit([assigned], [folder]);
    reloaded.load();
    assert.deepEqual(reloaded.profiles, [assigned]);
    assert.deepEqual(reloaded.folders, [folder]);
    crypto.isEncryptionAvailable = () => false;
    assert.throws(() => store.remove(p.id)); assert.equal(store.profiles.length, 1);
    assert.throws(() => store.put(cleanProfile({ name: 'y' }))); assert.equal(store.profiles.length, 1);
    assert.throws(() => store.commit([p], []));
    assert.deepEqual(store.profiles, [assigned]);
    assert.deepEqual(store.folders, [folder]);
    reloaded.load();
    assert.deepEqual(reloaded.profiles, [assigned]);
    assert.deepEqual(reloaded.folders, [folder]);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
test('HTTP proxy bridge authenticates upstream and never falls back when upstream dies', async () => {
  let auth;
  const target = http.createServer((req, res) => res.end('DIRECT-TARGET'));
  const upstream = http.createServer((req, res) => { auth = req.headers['proxy-authorization']; res.end('UPSTREAM'); });
  await listen(target); await listen(upstream);
  const proxy = await startProxy({ protocol: 'http', host: '127.0.0.1', port: upstream.address().port, username: 'user', password: 'pass' });
  try {
    const targetUrl = `http://127.0.0.1:${target.address().port}/`;
    assert.equal((await request(proxy.url, targetUrl)).body, 'UPSTREAM');
    assert.equal(auth, `Basic ${Buffer.from('user:pass').toString('base64')}`);
    upstream.closeAllConnections(); await close(upstream);
    const failed = await request(proxy.url, targetUrl);
    assert.ok(failed.status >= 500); assert.notEqual(failed.body, 'DIRECT-TARGET');
  } finally { await proxy.close(); if (upstream.listening) await close(upstream); await close(target); }
});
test('SOCKS5 bridge negotiates username/password authentication', async () => {
  let authenticated = false;
  const socks = net.createServer(socket => {
    let stage = 0, buffer = Buffer.alloc(0);
    socket.on('data', data => {
      buffer = Buffer.concat([buffer, data]);
      if (stage === 0 && buffer.length >= 2 + buffer[1]) { buffer = buffer.subarray(2 + buffer[1]); socket.write(Buffer.from([5, 2])); stage = 1; }
      if (stage === 1 && buffer.length >= 3 + buffer[1]) {
        const userLength = buffer[1], passLength = buffer[2 + userLength];
        if (buffer.length < 3 + userLength + passLength) return;
        authenticated = buffer.subarray(2, 2 + userLength).toString() === 'user' && buffer.subarray(3 + userLength, 3 + userLength + passLength).toString() === 'pass';
        buffer = buffer.subarray(3 + userLength + passLength); socket.write(Buffer.from([1, authenticated ? 0 : 1])); stage = 2;
      }
      if (stage === 2 && buffer.length >= 10) { buffer = Buffer.alloc(0); socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80])); stage = 3; }
      else if (stage === 3) { socket.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nSOCKS'); buffer = Buffer.alloc(0); }
    });
  });
  await listen(socks);
  const proxy = await startProxy({ protocol: 'socks5', host: '127.0.0.1', port: socks.address().port, username: 'user', password: 'pass' });
  try { assert.equal((await request(proxy.url, 'http://127.0.0.1:80/')).body, 'SOCKS'); assert.equal(authenticated, true); }
  finally { await proxy.close(); await close(socks); }
});
test('HTTP CONNECT tunnels bytes with upstream credentials', { timeout: 10000 }, async () => {
  let auth;
  const upstream = http.createServer();
  const sockets = new Set();
  upstream.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  upstream.on('connect', (req, socket, head) => {
    auth = req.headers['proxy-authorization'];
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) socket.write(head);
    socket.on('data', data => socket.write(data));
  });
  await listen(upstream);
  const proxy = await startProxy({ protocol: 'http', host: '127.0.0.1', port: upstream.address().port, username: 'user', password: 'pass' });
  let tunnel;
  try {
    tunnel = await new Promise((resolve, reject) => {
      const req = http.request(proxy.url, { method: 'CONNECT', path: 'example.com:443' });
      req.on('connect', (res, socket) => { assert.equal(res.statusCode, 200); resolve(socket); }); req.on('error', reject); req.end();
    });
    const response = new Promise((resolve, reject) => { tunnel.once('data', resolve); tunnel.once('error', reject); tunnel.setTimeout(5000, () => reject(new Error('timeout'))); });
    tunnel.write('tunnel-payload'); assert.equal((await response).toString(), 'tunnel-payload');
    assert.equal(auth, `Basic ${Buffer.from('user:pass').toString('base64')}`);
  } finally { tunnel?.destroy(); await proxy.close(); for (const socket of sockets) socket.destroy(); await close(upstream); }
});
test('HTTPS upstream authenticates and verifies its TLS certificate', { timeout: 15000 }, async () => {
  // This deliberately public test key is never used outside the local fixture.
  const ca = path.join(__dirname, 'fixture-proxy-ca.pem');
  let auth;
  const upstream = https.createServer({ key: fs.readFileSync(path.join(__dirname, 'fixture-proxy-key.pem')), cert: fs.readFileSync(ca) }, (req, res) => {
    auth = req.headers['proxy-authorization']; res.end('TLS-UPSTREAM');
  });
  await listen(upstream);
  const child = trusted => promisify(execFile)(process.execPath, [path.join(__dirname, 'https-client.cjs'), String(upstream.address().port)],
    { env: { ...process.env, NODE_EXTRA_CA_CERTS: trusted ? ca : '' }, timeout: 8000 });
  try {
    const accepted = JSON.parse((await child(true)).stdout);
    assert.equal(accepted.status, 200); assert.equal(accepted.body, 'TLS-UPSTREAM');
    assert.equal(auth, `Basic ${Buffer.from('user:pass').toString('base64')}`);
    const rejected = JSON.parse((await child(false)).stdout);
    assert.ok(rejected.status >= 500); assert.notEqual(rejected.body, 'TLS-UPSTREAM');
  } finally { upstream.closeAllConnections(); await close(upstream); }
});
test('IPv6 upstream routes HTTP requests with credentials', async t => {
  let auth;
  const upstream = http.createServer((req,res) => { auth = req.headers['proxy-authorization']; res.end('IPV6-UPSTREAM'); });
  try {
    await new Promise((resolve,reject) => { upstream.once('error',reject); upstream.listen(0,'::1',resolve); });
  } catch(error) {
    if (['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(error.code)) return t.skip('IPv6 loopback unavailable on this host');
    throw error;
  }
  let proxy;
  try {
    proxy = await startProxy({protocol:'http',host:'::1',port:upstream.address().port,username:'user',password:'pass'});
    const result = await request(proxy.url,'http://target-only.invalid/ipv6');
    assert.equal(result.body,'IPV6-UPSTREAM');
    assert.equal(auth,`Basic ${Buffer.from('user:pass').toString('base64')}`);
  } finally { await proxy?.close(); upstream.closeAllConnections(); await close(upstream); }
});
