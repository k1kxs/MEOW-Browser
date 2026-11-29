const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const dgram = require('node:dgram');
const { chromium } = require('playwright-core');
const { startProxy } = require('../src/proxy.cjs');
const { findChrome } = require('../src/browser.cjs');
const { prepareChromiumProfile } = require('../src/chromium-startup.cjs');

// Capture only our fresh test browser. NetLog is evidence of Chromium network
// operations, not an OS packet capture or evidence about other applications.
async function run() {
  const stockControl = process.argv.includes('--stock-control');
  const flagOnly = process.argv.includes('--flag-only');
  assert.ok(stockControl || process.argv[2], 'Pass chrome.exe or --stock-control');
  const executable = stockControl ? findChrome() : path.resolve(process.argv[2]);
  const directory = fs.mkdtempSync(path.resolve('test-results/chromium-network-'));
  const report = { passed: false, stockControl, flagOnly, executable, checks: [], requests: [],
    scope: 'Fresh Chromium browser NetLog and local HTTP/STUN fixtures, including background network events',
    limitations: ['Not an OS packet capture', 'Does not capture the Node proxy bridge network stack',
      'No SOCKS, TLS, DNS-over-HTTPS or live external STUN coverage in this fixture'] };
  const check = (name, action) => {
    try { action(); report.checks.push({ name, passed: true }); }
    catch (error) { report.checks.push({ name, passed: false, error: error.message }); }
  };
  let directHits = 0, stunPackets = 0, browser, bridge;
  const sockets = new Set();
  const target = http.createServer((req, res) => { directHits++; res.end('DIRECT'); });
  const upstream = http.createServer((req, res) => {
    report.requests.push({ url: req.url, authenticated: req.headers['proxy-authorization'] ===
      `Basic ${Buffer.from('orbit:fixture-secret').toString('base64')}` });
    if (!report.requests.at(-1).authenticated) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="orbit-fixture"' }); return res.end();
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>ORBIT PROXY NETWORK FIXTURE</title>');
  });
  upstream.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  // Background HTTPS requests must receive a proxy rejection, not a tunnel.
  upstream.on('connect', (req, socket) => {
    report.requests.push({ url: req.url, method: 'CONNECT' });
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
  });
  const stun = dgram.createSocket('udp4');
  stun.on('message', () => stunPackets++);
  const logFile = path.join(directory, 'netlog.json');
  try {
    await Promise.all([new Promise(resolve => target.listen(0, '127.0.0.1', resolve)),
      new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve)),
      new Promise(resolve => stun.bind(0, '127.0.0.1', resolve))]);
    bridge = await startProxy({ protocol: 'http', host: '127.0.0.1', port: upstream.address().port,
      username: 'orbit', password: 'fixture-secret' });
    const bridgeAddress = new URL(bridge.url);
    report.bridge = { host: bridgeAddress.hostname, port: Number(bridgeAddress.port) };
    const profileDirectory = path.join(directory, 'profile');
    if (!flagOnly) prepareChromiumProfile(profileDirectory);
    browser = await chromium.launchPersistentContext(profileDirectory, { executablePath: executable, headless: true,
      args: [`--proxy-server=${bridge.url}`, '--proxy-bypass-list=<-loopback>', '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        `--log-net-log=${logFile}`, '--net-log-capture-mode=Everything'],
    });
    report.version = browser.browser().version();
    const page = browser.pages()[0] || await browser.newPage();
    await page.goto('http://orbit-network-fixture.invalid/remote-dns');
    check('authenticated-upstream-with-unresolvable-host', () => {
      assert.equal(report.requests.find(item => item.url.includes('orbit-network-fixture.invalid'))?.authenticated, true);
    });
    await page.goto(`http://127.0.0.1:${target.address().port}/loopback-through-proxy`);
    check('loopback-does-not-bypass-upstream', () => assert.equal(directHits, 0));
    report.ice = await page.evaluate(async port => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
      const candidates = [];
      pc.onicecandidate = event => { if (event.candidate) candidates.push(event.candidate.candidate); };
      pc.createDataChannel('orbit-fixture');
      try {
        await pc.setLocalDescription(await pc.createOffer());
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 2500);
          pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } };
        });
        return { gatheringState: pc.iceGatheringState, candidates };
      } finally { pc.close(); }
    }, stun.address().port);
    check('no-direct-stun-packets', () => assert.equal(stunPackets, 0));
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => upstream.close(resolve));
    let failure;
    try { const response = await page.goto(`http://127.0.0.1:${target.address().port}/after-upstream-failure`, { timeout: 10000 }); failure = response?.status(); }
    catch { failure = 599; }
    check('proxy-failure-is-fail-closed', () => { assert.ok(failure >= 500); assert.equal(directHits, 0); });
    await browser.close(); browser = null;
    const netlog = JSON.parse(fs.readFileSync(logFile, 'utf8'));
    const eventNames = Object.fromEntries(Object.entries(netlog.constants.logEventTypes).map(([name, id]) => [id, name]));
    report.netlogEvents = netlog.events.length;
    report.connections = netlog.events.filter(event => eventNames[event.type] === 'TCP_CONNECT_ATTEMPT' && event.params?.address)
      .map(event => ({ address: event.params.address, source: event.source.id }));
    report.udpEvents = netlog.events.filter(event => /^(UDP_|QUIC_)/.test(eventNames[event.type] || ''))
      .map(event => ({ name: eventNames[event.type], params: event.params }));
    report.resolverEvents = netlog.events.filter(event => /^(HOST_RESOLVER_|DNS_TRANSACTION)/.test(eventNames[event.type] || ''))
      .map(event => ({ name: eventNames[event.type], params: event.params }));
    const targetDns = report.resolverEvents.filter(event =>
      /^(HOST_RESOLVER_SYSTEM_TASK|DNS_TRANSACTION)/.test(event.name) &&
      JSON.stringify(event.params || {}).includes('orbit-network-fixture.invalid'));
    check('netlog-has-real-tcp-observations', () => assert.ok(report.connections.length > 0));
    check('browser-tcp-only-to-profile-bridge', () => {
      for (const connection of report.connections) assert.equal(connection.address, `${report.bridge.host}:${report.bridge.port}`);
    });
    check('no-target-system-dns-or-dns-transaction', () => assert.deepEqual(targetDns, []));
    check('no-browser-udp-send', () => assert.deepEqual(report.udpEvents.filter(event => /BYTES_SENT|PACKET_SENT/.test(event.name)), []));
    report.passed = report.checks.every(item => item.passed);
  } catch (error) { report.error = error.stack; }
  finally {
    if (browser) await browser.close().catch(() => {});
    await bridge?.close().catch(() => {});
    for (const socket of sockets) socket.destroy();
    for (const server of [upstream, target]) if (server.listening) {
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
    stun.close();
    report.directHits = directHits; report.stunPackets = stunPackets;
    fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, checks: report.checks,
    report: path.join(directory, 'evidence.json') }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
