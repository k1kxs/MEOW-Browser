const { createResultsDirectory } = require('./helpers/results-directory.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { Server } = require('proxy-chain');
const { BrowserManager, findChrome } = require('../src/browser.cjs');
const { cleanProfile } = require('../src/config.cjs');

async function run() {
  const requests = new Map();
  let geoTunnels = 0;
  const origin = http.createServer((req, res) => {
    requests.set(req.url, requests.get(req.url) ?? req.headers['accept-language']);
    res.setHeader('Content-Type', 'text/html');
    res.end('<h1>Orbit Chromium location</h1>');
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  const port = origin.address().port;
  const upstream = new Server({
    host: '127.0.0.1', port: 0,
    prepareRequestFunction: ({ hostname, port: target, username, password, isHttp }) => {
      const authenticated = username === 'orbit-fixture' && password === 'geoip-fixture';
      const geoIp = !isHttp && hostname === 'api.ipify.org' && target === 443;
      if (authenticated && geoIp) geoTunnels++;
      return { requestAuthentication: !authenticated || !(geoIp || (hostname === '127.0.0.1' && target === port)) };
    },
  });
  const root = createResultsDirectory(path.resolve('test-results/chromium-proxy-location-'));
  const manager = new BrowserManager(path.join(root, 'profiles'), () => {}, () => {});
  try {
    await upstream.listen();
    // Use installed Chrome to check startup and routing before the custom build is available.
    const manifest = { id: 'stock-control-chromium' };
    manager.chromium.status = async () => ({ ready: true, id: manifest.id, version: 'stock-control',
      executable: findChrome(), capabilities: { device: false } });
    const testProfile = (route, autoGeo, password = 'geoip-fixture') => cleanProfile({
      name: route, engine: 'chromium', autoGeo, locale: 'ja-JP', timezone: 'Asia/Tokyo',
      proxy: { protocol: 'http', host: '127.0.0.1', port: upstream.port, username: 'orbit-fixture', password },
      startUrl: `http://127.0.0.1:${port}${route}`,
    }, undefined, manifest);
    const evidence = {};
    for (const autoGeo of [true, false]) {
      const route = autoGeo ? '/automatic' : '/manual';
      const profile = testProfile(route, autoGeo);
      await manager.launch(profile);
      const entry = manager.running.get(profile.id);
      const page = entry.browser.contexts()[0].pages()[0];
      await page.waitForSelector('h1');
      const observed = await page.evaluate(() => ({ locale: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
      assert.equal(Boolean(entry.effectiveLocation), autoGeo);
      const { locale, timezone } = entry.effectiveLocation ?? profile;
      assert.equal(requests.get(route)?.split(',')[0], locale);
      assert.equal(observed.locale, locale);
      const canonicalTimezone = tz => new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone;
      assert.equal(canonicalTimezone(observed.timezone), canonicalTimezone(timezone));
      assert.equal(geoTunnels, 1, 'Only automatic mode performs the exit IP lookup through the upstream');
      await manager.stop(profile.id);
      evidence[route] = { firstLanguage: requests.get(route), observed, expected: { locale, timezone } };
    }
    const rejected = testProfile('/rejected', true, 'wrong-password');
    await assert.rejects(manager.launch(rejected), /Проверка прокси не прошла/);
    assert.equal(requests.has('/rejected'), false);
    assert.equal(manager.running.size, 0);
    fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify({ executable: 'installed Chrome control', geoTunnels, rejectedProxy: true, ...evidence }, null, 2));
    console.log(`PASS automatic and manual proxy location, first request, authentication failure. Evidence: ${root}`);
  } finally {
    await manager.stopAll();
    await upstream.close(true);
    origin.closeAllConnections();
    await new Promise(resolve => origin.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
