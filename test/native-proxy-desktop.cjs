// Regression: the native engine must send traffic through the profile proxy.
// The fixture accepts one authenticated upstream and must receive the page
// request; without CONNECT support the engine's HTTPS checks stall the pipeline,
// so the fixture answers CONNECT too (this was the actual cause of a false
// "proxy is broken" diagnosis in the design review).
const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

async function run() {
  const root = path.resolve(__dirname, '..');
  const data = createResultsDirectory(path.join(root, 'test-results', 'native-proxy-'));
  const env = { ...process.env, ORBIT_DATA_DIR: data, ORBIT_DISABLE_LOCAL_PROVISION: '1' };
  delete env.ELECTRON_RUN_AS_NODE;

  const expectedAuth = `Basic ${Buffer.from('fixture:proxy-only').toString('base64')}`;
  const hits = [];
  const fixture = http.createServer((request, response) => {
    if (request.headers['proxy-authorization'] !== expectedAuth) {
      response.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="orbit-fixture"' });
      return response.end();
    }
    hits.push({ method: request.method, url: request.url });
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<title>Orbit proxy fixture</title><h1 id="marker">FIXTURE-OK</h1>');
  });
  fixture.on('connect', (request, socket) => {
    if (request.headers['proxy-authorization'] !== expectedAuth) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="orbit-fixture"\r\n\r\n');
      return;
    }
    hits.push({ method: 'CONNECT', url: request.url });
    socket.end('HTTP/1.1 200 Connection Established\r\n\r\n');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const port = fixture.address().port;

  let application;
  try {
    const executablePath = env.ORBIT_EXECUTABLE || undefined;
    application = await electron.launch({ args: executablePath ? [] : [root], executablePath, env, timeout: 30000 });
    const page = await application.firstWindow();
    await page.waitForSelector('#create');
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }, { channel, payload });

    const status = await api('engine-status');
    assert.equal(status.installed, true, 'Install the native engine first');

    const target = 'http://orbit-proxy-bulk.invalid/bulk-first';
    const saved = await api('save', { name: 'Native proxy ' + Date.now(), engine: 'native',
      autoGeo: false, startUrl: target });
    await api('proxy-catalog-import', { text: `http://fixture:proxy-only@127.0.0.1:${port}` });
    const catalog = await api('proxy-catalog-list');
    const proxyId = catalog.find(entry => entry.port === port).id;
    await api('profile-proxy', { ids: [saved.id], proxyId });

    await api('launch', saved.id);
    const deadline = Date.now() + 45000;
    while (!hits.some(hit => hit.method !== 'CONNECT') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const pageHit = hits.find(hit => hit.method !== 'CONNECT');
    assert.ok(pageHit, 'the page request must reach the upstream proxy');
    assert.equal(pageHit.url, target);

    const profile = (await api('list')).profiles.find(entry => entry.id === saved.id);
    assert.equal(profile.status, 'running');
    await api('stop', saved.id);
    fs.writeFileSync(path.join(data, 'native-proxy-result.json'),
      JSON.stringify({ passed: true, hits: hits.slice(0, 5) }, null, 2) + '\n');
    console.log('PASS native proxy: page request reached the authenticated upstream');
  } finally {
    if (application) await application.close().catch(() => {});
    fixture.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
