const { BrowserManager } = require('../src/browser.cjs');
const { cleanProfile } = require('../src/config.cjs');
const runtime = require('./helpers/managed-runtime.cjs');
const { Server } = require('proxy-chain');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
async function run() {
  const root = path.resolve('test-results', `native-network-${Date.now()}`); fs.mkdirSync(root, { recursive: true });
  const profiles = new Map();
  const manager = new BrowserManager(root, () => {}, (id, identity) => { profiles.get(id).identity = identity; });
  runtime.configure(manager);
  let directHits = 0;
  const target = http.createServer((req, res) => { directHits++; res.end('<h1>DIRECT</h1>'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const observed = [];
  const upstream = http.createServer((req, res) => {
    observed.push({ url: req.url, auth: req.headers['proxy-authorization'], ua: req.headers['user-agent'], language: req.headers['accept-language'] });
    if (req.headers['proxy-authorization'] !== `Basic ${Buffer.from('orbit:secret').toString('base64')}`) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' }); return res.end(); }
    res.setHeader('Content-Type', 'text/html'); res.end('<title>UPSTREAM VERIFIED</title><h1>UPSTREAM</h1>');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const make = (name, proxy, startUrl) => { const p = cleanProfile({ name, proxy, startUrl, engine: 'native', autoGeo: false, locale: 'en-US', timezone: 'America/New_York', ...runtime.settings }); profiles.set(p.id, p); return p; };
  let socks, forwarding;
  try {
    const profile = make('Native HTTP', { protocol: 'http', host: '127.0.0.1', port: upstream.address().port, username: 'orbit', password: 'secret' }, 'http://orbit-dns-fixture.invalid/first');
    await manager.launch(profile); const context = manager.running.get(profile.id).context, page = context.pages()[0];
    await page.waitForFunction(() => document.title === 'UPSTREAM VERIFIED');
    const hit = observed.find(h => h.url.includes('orbit-dns-fixture.invalid'));
    assert.ok(hit, 'Unresolvable hostname must reach upstream without local target DNS');
    assert.equal(hit.ua, profile.identity.config['navigator.userAgent']); assert.match(hit.language, /^en-US/);
    await page.goto(`http://127.0.0.1:${target.address().port}/through-proxy`);
    assert.equal(directHits, 0, 'Loopback destinations must not bypass the configured upstream');
    upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve));
    let failedStatus;
    try { const response = await page.goto(`http://127.0.0.1:${target.address().port}/after-failure`, { timeout: 10000 }); failedStatus = response?.status(); }
    catch { failedStatus = 599; }
    assert.ok(failedStatus >= 500, `Expected proxy failure, received ${failedStatus}`);
    assert.equal(directHits, 0, 'Upstream failure must not switch to direct');
    await manager.stop(profile.id);
    let socksAuthenticated = false;
    socks = net.createServer(socket => {
      let stage = 0, buffer = Buffer.alloc(0);
      socket.on('data', data => {
        buffer = Buffer.concat([buffer, data]);
        if (stage === 0 && buffer.length >= 2 + buffer[1]) { buffer = buffer.subarray(2 + buffer[1]); socket.write(Buffer.from([5,2])); stage = 1; }
        if (stage === 1 && buffer.length >= 3 + buffer[1]) {
          const u = buffer[1], p = buffer[2 + u]; if (buffer.length < 3 + u + p) return;
          socksAuthenticated = buffer.subarray(2, 2+u).toString() === 'orbit' && buffer.subarray(3+u, 3+u+p).toString() === 'secret';
          buffer = buffer.subarray(3+u+p); socket.write(Buffer.from([1,socksAuthenticated ? 0 : 1])); stage = 2;
        }
        if (stage === 2 && buffer.length >= 10) { buffer = Buffer.alloc(0); socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,80])); stage = 3; }
        else if (stage === 3) { const html = '<title>SOCKS VERIFIED</title><h1>SOCKS</h1>'; socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${Buffer.byteLength(html)}\r\nConnection: close\r\n\r\n${html}`); buffer = Buffer.alloc(0); }
      });
    });
    await new Promise(resolve => socks.listen(0, '127.0.0.1', resolve));
    const socksProfile = make('Native SOCKS', { protocol: 'socks5', host: '127.0.0.1', port: socks.address().port, username: 'orbit', password: 'secret' }, 'http://127.0.0.1:80/socks');
    await manager.launch(socksProfile); const socksPage = manager.running.get(socksProfile.id).context.pages()[0];
    await socksPage.waitForFunction(() => document.title === 'SOCKS VERIFIED'); assert.equal(socksAuthenticated, true);
    await manager.stop(socksProfile.id);
    // Real TLS connection through a local HTTP forward proxy and the profile bridge.
    // No certificate verification bypasses are used.
    forwarding = new Server({ host: '127.0.0.1', port: 0 }); await forwarding.listen();
    const tlsProfile = make('Native TLS', { protocol: 'http', host: '127.0.0.1', port: forwarding.port }, 'https://example.com');
    await manager.launch(tlsProfile); const tlsPage = manager.running.get(tlsProfile.id).context.pages()[0];
    await tlsPage.waitForFunction(() => document.title === 'Example Domain', { timeout: 30000 });
    await manager.stop(tlsProfile.id);
    const geoProfile = make('Native automatic location', { protocol: 'http', host: '127.0.0.1', port: forwarding.port }, 'https://example.com');
    geoProfile.autoGeo = true;
    await manager.launch(geoProfile);
    const geoEntry = manager.running.get(geoProfile.id), geoPage = geoEntry.context.pages()[0];
    const expectedLocation = geoEntry.effectiveLocation;
    assert.ok(expectedLocation.timezone); assert.ok(expectedLocation.locale);
    assert.equal(await geoPage.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), expectedLocation.timezone);
    assert.equal(await geoPage.evaluate(() => navigator.language), expectedLocation.locale);
    await manager.stop(geoProfile.id);
    fs.writeFileSync(path.join(root, 'network-evidence.json'), JSON.stringify({ httpAuth: true, targetDnsAtProxy: true, loopbackUsesProxy: true, directHits, failClosed: true, socksAuth: socksAuthenticated, realTlsTunnel: true, httpIdentityHeaders: hit }, null, 2));
    const cancelled = make('Cancel startup', null, 'https://example.com');
    const launching = manager.launch(cancelled).then(() => ({ started: true }), error => ({ error }));
    await manager.stop(cancelled.id); const cancellation = await launching;
    assert.ok(cancellation.error); assert.equal(manager.running.has(cancelled.id), false);
    console.log('PASS native network: HTTP auth, SOCKS5 auth, HTTP identity headers, proxy target DNS, no loopback bypass, fail closed, real HTTPS CONNECT, automatic proxy location, cancelled startup cleanup.');
  } finally {
    await manager.stopAll();
    if (upstream.listening) { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); }
    if (socks) await new Promise(resolve => socks.close(resolve));
    if (forwarding) await forwarding.close(true);
    target.closeAllConnections(); await new Promise(resolve => target.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
