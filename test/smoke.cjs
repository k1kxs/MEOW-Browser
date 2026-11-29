const { _electron: electron, chromium } = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const dgram = require('node:dgram');
async function run() {
  const root = path.resolve(__dirname, '..');
  const dataDir = path.join(root, 'test-results', `session-${Date.now()}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const navigations = [];
  const target = http.createServer((req, res) => {
    if (req.url === '/locale-worker.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end('postMessage(navigator.language)');
    }
    if (req.url === '/') navigations.push(req.headers['accept-language']);
    res.setHeader('Content-Type', 'text/html'); res.end('<title>Orbit browser test</title><h1>Profile isolation</h1>');
  });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${target.address().port}`;
  const env = { ...process.env, ORBIT_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
  const open = () => electron.launch({ args: process.env.ORBIT_EXECUTABLE ? [] : [root], executablePath: process.env.ORBIT_EXECUTABLE || undefined, env, timeout: 30000 });
  let application;
  const errors = [];
  try {
    application = await open();
    let page = await application.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    await page.waitForSelector('#create');
    const api = (channel, payload) => page.evaluate(async ({ channel, payload }) => {
      const result = await window.orbit.call(channel, payload); if (!result.ok) throw new Error(result.error); return result.data;
    }, { channel, payload });
    const engineStatus = await api('engine-status');
    if (!engineStatus.chromium.ready) {
      assert.equal(await page.locator('[name=engine] option[value=chromium]').getAttribute('hidden'), '');
      if (!engineStatus.chromium.available) {
        await assert.rejects(api('save', { name: 'Unavailable Chromium', engine: 'chromium' }), /недоступна/);
      }
    }
    await page.click('#create'); await page.fill('[name=name]', 'YouTube · Основной');
    await page.selectOption('[name=engine]', 'chrome');
    await page.fill('[name=tags]', 'YouTube, обзоры'); await page.fill('[name=startUrl]', origin);
    await page.click('#save'); await page.waitForSelector('#editor', { state: 'hidden' });
    const a = (await api('list')).profiles[0];
    const b = await api('save', { name: 'YouTube · Второй', engine: 'chrome', startUrl: origin, timezone: 'America/New_York', locale: 'es-MX' });
    await page.locator(`tr[data-id="${b.id}"] [data-action="edit"]`).click();
    assert.equal(await page.locator('[name=locale]').inputValue(), 'es-MX');
    await page.click('#save');
    await page.waitForSelector('#editor', { state: 'hidden' });
    assert.equal((await api('list')).profiles.find(profile => profile.id === b.id).locale, 'es-MX');
    const connect = async profile => {
      const [port, endpoint] = fs.readFileSync(path.join(dataDir, 'browser-profiles', profile.id, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
      return chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`);
    };
    await api('launch', a.id); const browserA = await connect(a); const contextA = browserA.contexts()[0];
    await contextA.pages()[0].waitForURL(`${origin}/`);
    await contextA.pages()[0].evaluate(() => localStorage.setItem('workspace', 'profile-a'));
    await contextA.addCookies([{ name: 'isolation', value: 'only-a', url: origin, expires: Math.floor(Date.now() / 1000) + 86400 }]);
    await api('launch', b.id); const browserB = await connect(b); const contextB = browserB.contexts()[0];
    await contextB.pages()[0].waitForURL(`${origin}/`);
    assert.equal(await contextB.pages()[0].evaluate(() => localStorage.getItem('workspace')), null);
    await contextB.pages()[0].evaluate(() => localStorage.setItem('workspace', 'profile-b'));
    assert.equal(await contextA.pages()[0].evaluate(() => localStorage.getItem('workspace')), 'profile-a');
    assert.equal((await contextB.cookies(origin)).find(c => c.name === 'isolation'), undefined);
    assert.equal(await contextB.pages()[0].evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), 'America/New_York');
    assert.equal(await contextB.pages()[0].evaluate(() => navigator.language), 'es-MX');
    assert.match(navigations.at(-1), /^es-MX(?:,|$)/);
    const workerLocale = await contextB.pages()[0].evaluate(() => new Promise((resolve, reject) => {
      const worker = new Worker('/locale-worker.js');
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessage = event => { worker.terminate(); resolve(event.data); };
    }));
    assert.equal(workerLocale, 'es-MX');
    assert.equal(await contextB.pages()[0].evaluate(() => typeof window.orbit), 'undefined');
    const blocked = await page.evaluate(id => window.orbit.call('save', { id, name: 'changed' }), a.id); assert.equal(blocked.ok, false);
    await page.screenshot({ path: path.join(root, 'test-results', 'profiles.png') });
    await api('stop', a.id);
    assert.equal((await api('profile-history', a.id)).closes.length, 1);
    const clientB = await browserB.newBrowserCDPSession();
    await clientB.send('Browser.close');
    await page.locator(`tr[data-id="${b.id}"] [data-action="launch"][title="Запустить профиль"]`)
      .waitFor({ timeout: 30000 });
    await api('stop', b.id);
    assert.equal((await api('profile-history', b.id)).closes.length, 1);
    await api('launch', a.id); const reopened = await connect(a);
    const reopenedPage = reopened.contexts()[0].pages()[0];
    await reopenedPage.waitForURL(`${origin}/`);
    assert.equal(await reopenedPage.evaluate(() => localStorage.getItem('workspace')), 'profile-a');
    assert.equal((await reopened.contexts()[0].cookies(origin)).find(c => c.name === 'isolation')?.value, 'only-a');
    await api('stop', a.id);
    let upstreamAuth;
    const upstream = http.createServer((req, res) => {
      upstreamAuth = req.headers['proxy-authorization'];
      res.setHeader('Content-Type', 'text/html'); res.end('<title>Proxied page</title><h1>UPSTREAM VERIFIED</h1>');
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const stun = dgram.createSocket('udp4'); let stunPackets = 0;
    stun.on('message', () => stunPackets++);
    await new Promise(resolve => stun.bind(0, '127.0.0.1', resolve));
    try {
      const proxyLine = `127.0.0.1:${upstream.address().port}:test-user:test-password`;
      await page.click('#proxy-catalog');
      await page.fill('#proxy-catalog-form textarea', proxyLine + '\ninvalid input');
      await page.click('#proxy-catalog-form button[type=submit]');
      await page.waitForFunction(() => document.querySelector('#proxy-catalog-error').textContent.includes('2'));
      assert.deepEqual(await api('proxy-catalog-list'), []);
      await page.fill('#proxy-catalog-form textarea', proxyLine + '\n' + proxyLine);
      await page.click('#proxy-catalog-form button[type=submit]');
      await page.waitForSelector('#proxy-catalog-list button');
      const catalog = await api('proxy-catalog-list');
      assert.equal(catalog.length, 1);
      assert.deepEqual(Object.keys(catalog[0]), ['id', 'protocol', 'host', 'port', 'authenticated']);
      assert.equal(fs.readFileSync(path.join(dataDir, 'proxies.enc')).includes(Buffer.from('test-password')), false);
      await page.click('#proxy-catalog-close');
      await page.click('#create');
      await page.fill('[name=name]', 'Proxy integration');
      await page.selectOption('[name=engine]', 'chrome');
      await page.fill('[name=startUrl]', origin);
      await page.click('[data-tab=proxy]');
      await page.selectOption('[name=catalogProxyId]', catalog[0].id);
      await page.click('#save');
      await page.waitForSelector('#editor', { state: 'hidden' });
      const p = (await api('list')).profiles.find(profile => profile.name === 'Proxy integration');
      await page.click('#proxy-catalog');
      await page.click('#proxy-catalog-list button');
      await page.waitForFunction(() => !document.querySelector('#proxy-catalog-list button'));
      await page.click('#proxy-catalog-close');
      await api('launch', p.id); const proxyBrowser = await connect(p); const proxyPage = proxyBrowser.contexts()[0].pages()[0];
      await proxyPage.waitForURL(`${origin}/`); await proxyPage.waitForSelector('h1');
      assert.equal(await proxyPage.locator('h1').textContent(), 'UPSTREAM VERIFIED');
      assert.equal(upstreamAuth, `Basic ${Buffer.from('test-user:test-password').toString('base64')}`);
      const ice = await proxyPage.evaluate(async port => {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
        const candidates = []; pc.onicecandidate = event => { if (event.candidate) candidates.push(event.candidate.candidate); };
        try {
          pc.createDataChannel('routing-check'); await pc.setLocalDescription(await pc.createOffer());
          await new Promise(resolve => setTimeout(resolve, 2500)); return candidates;
        } finally { pc.close(); }
      }, stun.address().port);
      assert.equal(stunPackets, 0, 'Managed Chrome profile must not send direct STUN UDP');
      fs.writeFileSync(path.join(dataDir, 'webrtc-routing.json'), JSON.stringify({ directStunPackets: stunPackets, candidates: ice }, null, 2));
      await api('stop', p.id);
    } finally { stun.close(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); }
    assert.deepEqual(errors, []);
    const expectedIds = (await api('list')).profiles.map(profile => profile.id).sort();
    await Promise.all([api('launch', a.id), api('launch', b.id)]);
    const closed = application.waitForEvent('close', {timeout: 60000});
    await application.evaluate(({ app }) => {
      setImmediate(() => { app.quit(); app.quit(); });
    });
    await closed;
    application = null;

    // Model interruption between writing the first encrypted catalog and publishing its filename.
    const catalogPath = path.join(dataDir, 'profiles.enc');
    const encrypted = fs.readFileSync(catalogPath);
    assert.equal(encrypted.includes(Buffer.from('YouTube')), false);
    fs.renameSync(catalogPath, catalogPath + '.tmp');
    application = await open();
    page = await application.firstWindow();
    await page.waitForSelector('#create');
    const recovered = (await api('list')).profiles;
    assert.deepEqual(recovered.map(profile => profile.id).sort(), expectedIds);
    assert.ok(recovered.every(profile => profile.status === 'stopped'));
    assert.ok(recovered.every(profile => Number.isFinite(Date.parse(profile.lastStartedAt))));
    const history = await api('profile-history', a.id);
    assert.ok(history.launches.length >= 2);
    assert.equal(history.closes.length, history.launches.length);
    assert.deepEqual(history.launches, [...history.launches].sort().reverse());
    assert.deepEqual(fs.readFileSync(catalogPath), encrypted);
    assert.equal(fs.existsSync(catalogPath + '.tmp'), false);
    const copied = await api('clone', a.id);
    assert.deepEqual((await api('profile-history', copied.id)).launches, []);
    assert.deepEqual((await api('profile-history', copied.id)).closes, []);
    for (const [profile, marker] of [[a, 'profile-a'], [b, 'profile-b']]) {
      await api('launch', profile.id);
      const browser = await connect(profile);
      const tab = browser.contexts()[0].pages()[0];
      await tab.waitForURL(`${origin}/`);
      assert.equal(await tab.evaluate(() => localStorage.getItem('workspace')), marker);
      await api('stop', profile.id);
    }
    console.log(`PASS: UI, proxy catalog, profile isolation, repeated quit with two open browsers, encrypted catalog recovery and persisted site data. Evidence: ${dataDir}`);
  } finally { if (application) await application.close(); await new Promise(resolve => target.close(resolve)); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
