const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium } = require('playwright-core');
const { chromiumIdentityEnvironment } = require('../src/native-identity.cjs');

async function run() {
  const executablePath = process.argv[2];
  const pageProbe = `<script>
    window.orbitLocation = new Promise(resolve => navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve([coords.latitude, coords.longitude, coords.accuracy]),
      error => resolve(error.code), { timeout: 5000 }));
  </script>`;
  let frameOrigin;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Permissions-Policy', `geolocation=(self "${frameOrigin}")`);
    const probe = req.url.includes('?check') ? pageProbe : '';
    res.end(req.url.startsWith('/frame') ? `<title>Frame</title>${probe}` :
      `<title>Orbit location</title>${probe}<iframe src="${frameOrigin}/frame${probe ? '?check' : ''}" allow="geolocation"></iframe>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  frameOrigin = `http://localhost:${port}`;
  const observe = target => target.evaluate(() => window.orbitLocation);
  const browsers = [];
  const open = async env => {
    const browser = await chromium.launch({
      executablePath, env, headless: true, chromiumSandbox: true, args: ['--site-per-process']
    });
    browsers.push(browser);
    return browser.newContext();
  };
  try {
    const system = chromiumIdentityEnvironment(undefined);
    const fixtures = [[35.68, 139.69], [-33.87, 151.21]];
    const contexts = await Promise.all(fixtures.map(([latitude, longitude]) =>
      open(chromiumIdentityEnvironment(undefined, system, undefined, undefined, { latitude, longitude }))));
    for (const [index, context] of contexts.entries()) {
      const baseline = [...fixtures[index], 50000];
      const page = await context.newPage();
      await page.goto(origin);
      assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state), 'prompt');
      const cdp = await context.browser().newBrowserCDPSession();
      const { browserContextIds: [browserContextId] } = await cdp.send('Target.getBrowserContexts');
      await cdp.send('Browser.setPermission', {
        permission: { name: 'geolocation' }, setting: 'denied', origin, browserContextId
      });
      await page.goto(`${origin}/?check`);
      assert.equal(await observe(page), 1, 'The site must not receive coordinates after permission is denied');
      await cdp.send('Browser.resetPermissions', { browserContextId });
      await cdp.detach();
      await context.grantPermissions(['geolocation'], { origin });
      await context.grantPermissions(['geolocation'], { origin: frameOrigin });
      await page.goto(`${origin}/?check`);
      assert.deepEqual(await observe(page), baseline);
      assert.deepEqual(await observe(page.frames()[1]), baseline);
      const [popup] = await Promise.all([
        page.waitForEvent('popup'),
        page.evaluate(url => { window.open(url, '_blank'); }, `${origin}/?check`)
      ]);
      await popup.waitForLoadState();
      assert.deepEqual(await observe(popup), baseline);
    }
    const invalid = await open({ ...system, ORBIT_GEO_LATITUDE: '999', ORBIT_GEO_LONGITUDE: '150' });
    await invalid.grantPermissions(['geolocation'], { origin });
    const page = await invalid.newPage();
    await page.goto(`${origin}/?check`);
    assert.equal(await observe(page), 2, 'Malformed coordinates must report position unavailable');
    console.log('PASS native geolocation: separate browsers, inline position, cross-site frames, new window, prompt, denied permission and malformed input');
  } finally {
    await Promise.allSettled(browsers.map(browser => browser.close()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
