const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

async function run() {
  const root = path.resolve(__dirname, '..');
  const archive = process.env.ORBIT_TEST_CHROMIUM_ARCHIVE;
  assert.ok(archive, 'Set ORBIT_TEST_CHROMIUM_ARCHIVE to the verified runtime ZIP');
  const archivePath = path.resolve(archive);
  assert.ok(fs.statSync(archivePath).isFile(), 'Expected an existing runtime ZIP');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'orbit-chromium-manifest.json'), 'utf8'));
  assert.ok(manifest.devicePatchSha256, 'The desktop test requires the CPU/memory extension');
  const results = path.join(root, 'test-results');
  fs.mkdirSync(results, { recursive: true });
  const evidenceDir = fs.mkdtempSync(path.join(results, 'managed-chromium-desktop-'));
  const data = evidenceDir;
  const corruptArchive = path.join(data, 'corrupt-fixture.zip');
  fs.writeFileSync(corruptArchive, 'Invalid Chromium ZIP fixture');

  const observations = [];
  const navigations = [];
  const additionalPages = [];
  const firstHeaders = new Map();
  const checkFrameTimezone = Boolean(manifest.timezonePatchSha256);
  let frameOrigin;
  const server = http.createServer((req, res) => {
    res.setHeader('Accept-CH', 'Sec-CH-Device-Memory');
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/second/a' || req.url === '/second/b') {
      additionalPages.push(req.url);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<title>Second startup page</title>');
    }
    if (req.url === '/observation' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const observed = JSON.parse(body);
          observations.push({ ...observed, hint: req.headers['sec-ch-device-memory'],
            acceptLanguage: firstHeaders.get(observed.url) });
        }
        catch { res.writeHead(400); return res.end(); }
        res.end('ok');
      });
      return;
    }
    if (req.url === '/a' || req.url === '/b') {
      navigations.push(req.url);
      firstHeaders.set(req.url, req.headers['accept-language']);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url === '/timezone-frame') {
      return res.end('<!doctype html><script>parent.postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone, "*")</script>');
    }
    res.end(`<!doctype html><script>
      const node=document.createElement('div');
      const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      node.style.cssText='position:fixed;left:32.5px;top:12px;width:100px;height:40px';
      async function recordProfileStorage() {
        const key='orbit-fixture-profile';
        const cookie=document.cookie.split('; ').find(value=>value.startsWith(key+'='));
        const local=localStorage.getItem(key);
        document.cookie=key+'='+location.pathname+'; Path=/; Max-Age=3600; SameSite=Strict';
        localStorage.setItem(key,location.pathname);
        const idb=await new Promise((resolve,reject)=>{
          const open=indexedDB.open(key,1);
          open.onupgradeneeded=()=>open.result.createObjectStore('profile');
          open.onerror=()=>reject(open.error);
          open.onblocked=()=>reject(new Error('IndexedDB fixture is blocked'));
          open.onsuccess=()=>{
            const db=open.result;
            const tx=db.transaction('profile','readwrite');
            const store=tx.objectStore('profile');
            const get=store.get(key);
            get.onsuccess=()=>store.put(location.pathname,key);
            tx.oncomplete=()=>{db.close();resolve(get.result??null)};
            tx.onabort=()=>{db.close();reject(tx.error)};
          };
        });
        const cache = await caches.open(key);
        const cacheKey = new URL('/shared-cache-key', location.origin);
        const previous = await cache.match(cacheKey);
        const cached = previous ? await previous.text() : null;
        await cache.put(cacheKey, new Response(location.pathname));
        const directory = await navigator.storage.getDirectory();
        let fileContents = null;
        try {
          const existing = await directory.getFileHandle('session.txt');
          fileContents = await (await existing.getFile()).text();
        } catch (error) {
          if (error.name !== 'NotFoundError') throw error;
        }
        const handle = await directory.getFileHandle('session.txt', {create:true});
        const writer = await handle.createWritable();
        await writer.write(location.pathname);
        await writer.close();
        return {cookie:cookie?.slice(key.length+1)??null,local,idb,cached,fileContents};
      }
      addEventListener('DOMContentLoaded',()=>report().catch(error=>fetch('/observation',{
        method:'POST',body:JSON.stringify({url:location.pathname,error:String(error)})
      })));
      async function report() {
        document.body.append(node);
        const rect=node.getBoundingClientRect();
        const frameTimezone=${checkFrameTimezone} ? await new Promise(resolve=>{
          const frame=document.createElement('iframe');
          const frameOrigin=${JSON.stringify(frameOrigin)};
          function onMessage(event) {
            if(event.source!==frame.contentWindow || event.origin!==frameOrigin)return;
            removeEventListener('message',onMessage);
            resolve(event.data);
          }
          addEventListener('message',onMessage);
          frame.src=frameOrigin+'/timezone-frame';
          document.body.append(frame);
        }) : null;
        const storage=await recordProfileStorage();
        fetch('/observation',{method:'POST',body:JSON.stringify({url:location.pathname,
          cpu:navigator.hardwareConcurrency,memory:navigator.deviceMemory,geometry:rect.toJSON(),language:navigator.language,
          screen:{width:screen.width,height:screen.height,availWidth:screen.availWidth,availHeight:screen.availHeight,colorDepth:screen.colorDepth,devicePixelRatio:window.devicePixelRatio,
            orientationType:screen.orientation.type,orientationAngle:screen.orientation.angle,isExtended:screen.isExtended},
          webgl:(()=>{const canvas=document.createElement('canvas');const gl=canvas.getContext('webgl');
            const info=gl&&gl.getExtension('WEBGL_debug_renderer_info');
            return info?{vendor:gl.getParameter(info.UNMASKED_VENDOR_WEBGL),renderer:gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
              maxTextureSize:gl.getParameter(gl.MAX_TEXTURE_SIZE),extensions:gl.getSupportedExtensions().length}:null})(),
          userAgent:navigator.userAgent,timezone,frameTimezone,storage,
          fonts:(()=>{const probe=document.createElement('canvas').getContext('2d');
            const sample='mmmmmmmmmmlli1WQ@#';
            const measure=family=>{probe.font='72px '+family;return probe.measureText(sample).width};
            const generic=measure('monospace');
            const detected=name=>measure('"'+name+'", monospace')!==generic;
            return {arial:detected('Arial'),georgia:detected('Georgia'),verdana:detected('Verdana'),
              checkVerdana:document.fonts.check('12px "Verdana"'),checkArial:document.fonts.check('12px "Arial"')}})(),
          media:await (async()=>{const counts={audioinput:0,audiooutput:0,videoinput:0};
            for (const device of await navigator.mediaDevices.enumerateDevices()) {
              if (device.kind in counts) counts[device.kind]+=1;
            }
            return counts})()})});
      }
    </script><body></body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  frameOrigin = `http://localhost:${server.address().port}`;
  const env = { ...process.env, ORBIT_DISABLE_LOCAL_PROVISION: '1', ORBIT_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  let installedFromDesktop = false;
  let rejectedInvalidArchive = false;
  let profileStorageVerified = false;
  let cloneVerified = false;
  const open = async () => {
    app = await electron.launch({ args: process.env.ORBIT_EXECUTABLE ? [] : [root],
      executablePath: process.env.ORBIT_EXECUTABLE || undefined, env, timeout: 30000 });
    return app.firstWindow();
  };
  const api = (page, channel, payload) => page.evaluate(async ({ channel, payload }) => {
    const result = await window.orbit.call(channel, payload);
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }, { channel, payload });
  const observe = async index => {
    const deadline = Date.now() + 45000;
    while (observations.length <= index && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(observations[index], `Missing browser report ${index + 1}. Navigations: ${navigations.join(', ')}`);
    assert.ok(!observations[index].error, observations[index].error);
    return observations[index];
  };
  const installedRuntime = async page => {
    const state = await page.waitForFunction(() => {
      if (document.querySelector('#chromium-status').textContent.includes('Chromium ·')) return { ready: true };
      const error = document.querySelector('#toast.error:not([hidden])');
      return error ? { error: error.textContent } : false;
    }, undefined, { timeout: 150000 });
    const result = await state.jsonValue();
    assert.ok(result.ready, result.error);
    const { chromium } = await api(page, 'engine-status');
    assert.equal(chromium.ready, true);
    assert.equal(chromium.id, manifest.id);
    assert.ok(chromium.capabilities.device);
    assert.equal(chromium.capabilities.timezone, checkFrameTimezone);
    assert.equal(chromium.capabilities.screen, Boolean(manifest.screenPatchSha256));
    assert.equal(chromium.capabilities.geolocation, Boolean(manifest.geolocationPatchSha256));
  };
  try {
    let page = await open();
    const initialStatus = await api(page, 'engine-status');
    assert.equal(initialStatus.chromium.available, true);
    assert.equal(initialStatus.chromium.ready, false);
    // Replace only the native file picker so the app still verifies, extracts, and installs the selected ZIP.
    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async (_window, options) => {
        if (options.title !== 'Установить Chromium Orbit из ZIP') throw new Error('Unexpected install dialog');
        const file = files.shift();
        if (!file) throw new Error('Unexpected extra install dialog');
        return { canceled: false, filePaths: [file] };
      };
    }, [corruptArchive, archivePath]);
    await page.click('#engine-menu');
    await page.click('#install-chromium');
    const invalidResult = page.locator('#toast.error', { hasText: 'Архив не соответствует проверенной сборке Orbit' });
    await invalidResult.waitFor({ state: 'visible' });
    assert.equal((await api(page, 'engine-status')).chromium.ready, false);
    rejectedInvalidArchive = true;
    await invalidResult.waitFor({ state: 'hidden' });
    await page.click('#install-chromium');
    await installedRuntime(page);
    assert.ok(await page.locator('#install-chromium').isHidden());
    installedFromDesktop = true;
    const checkScreen = Boolean(manifest.screenPatchSha256);
    const checkFonts = Boolean(manifest.fontsPatchSha256);
    const checkMedia = Boolean(manifest.mediaPatchSha256);
    const userAgentVersion = '157.0.7000.50';
    const create = async (name, cpu, memory, locale, timezone, url, screen, userAgent, fonts, media) => {
      await page.click('#create');
      await page.fill('[name=name]', name);
      await page.fill('[name=startUrl]', [origin + url, origin + '/second' + url].join('\n'));
      await page.fill('[name=tags]', 'chromium');
      await page.fill('[name=notes]', 'Заметка исходного профиля');
      await page.selectOption('[name=engine]', 'chromium');
      await page.click('[data-tab=environment]');
      await page.selectOption('[name=locale]', locale);
      await page.fill('[name=timezone]', timezone);
      await page.check('[name=chromium-device]');
      await page.fill('[name=chromium-cpu]', String(cpu));
      await page.selectOption('[name=chromium-memory]', String(memory));
      if (checkScreen) {
        await page.check('[name=chromium-screen]');
        await page.fill('[name=chromium-screen-width]', String(screen.width));
        await page.fill('[name=chromium-screen-height]', String(screen.height));
        await page.selectOption('[name=chromium-screen-scale]', String(screen.scale ?? 1));
        await page.fill('[name=chromium-webgl-vendor]', screen.webglVendor);
        await page.fill('[name=chromium-webgl-renderer]', screen.webglRenderer);
      }
      if (userAgent) await page.fill('[name=chromium-user-agent]', userAgent);
      if (fonts) await page.fill('[name=chromium-fonts]', fonts.join('\n'));
      if (media) {
        for (const [field, key] of [['chromium-media-audioinput', 'audioinput'], ['chromium-media-audiooutput', 'audiooutput'], ['chromium-media-videoinput', 'videoinput']]) {
          if (media[key] !== undefined) await page.selectOption(`[name=${field}]`, String(media[key]));
        }
      }
      await page.click('#save');
      await page.waitForSelector('#editor', { state: 'hidden' });
      const profile = (await api(page, 'list')).profiles.find(item => item.name === name);
      assert.equal(profile.chromiumRuntime, manifest.id);
      if (userAgent) assert.match(profile.chromiumUserAgent, /Chrome\/157\.0\.7000\.50/);
      if (checkScreen) {
        assert.equal(profile.chromiumScreen.width, screen.width);
        assert.equal(profile.chromiumScreen.height, screen.height);
        assert.equal(profile.chromiumScreen.availHeight, screen.height - 40);
        assert.equal(profile.chromiumScreen.scale, screen.scale ?? 1);
        assert.equal(profile.chromiumScreen.webglRenderer, screen.webglRenderer);
      }
      assert.deepEqual(profile.extraStartUrls, [origin + '/second' + url]);
      return profile.id;
    };
    const screenA = { width: 1920, height: 1080, scale: 1.25,
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' };
    const screenB = { width: 2560, height: 1440, scale: 1.5,
      webglVendor: 'Google Inc. (AMD)',
      webglRenderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)' };
    const a = await create('Chromium A', 6, 4, 'ru-RU', 'Asia/Tokyo', '/a', screenA, userAgentVersion, checkFonts ? ['Arial', 'Georgia'] : undefined,
      checkMedia ? { audioinput: 0 } : undefined);
    const b = await create('Chromium B', 12, 8, 'es-ES', 'America/New_York', '/b', screenB);
    await api(page, 'launch', a);
    const first = await observe(0);
    await api(page, 'launch', b);
    const concurrent = await observe(1);
    for (const observation of [first, concurrent]) {
      assert.deepEqual(observation.storage, { cookie: null, local: null, idb: null, cached: null, fileContents: null });
    }
    const active = (await api(page, 'list')).profiles.find(item => item.id === a);
    assert.ok(active.fingerprint.hash);
    assert.equal(active.fingerprint.cores, 6);
    await assert.rejects(api(page, 'save', { id: a, name: active.name }), /Закройте профиль/);
    const folder = await api(page, 'folder-save', { name: 'Проверка перезапуска' });
    await api(page, 'profile-move', { id: a, folderId: folder.id });
    const row = page.locator(`tr[data-id="${a}"]`);
    const templateForm = '#template-form-dialog';
    await row.getByRole('button', { name: 'Действия профиля' }).click();
    await row.getByRole('button', { name: 'Сохранить как шаблон' }).click();
    await page.fill(`${templateForm} [name=name]`, 'Шаблон Chromium');
    await page.click('#submit-template');
    await page.locator(templateForm).waitFor({ state: 'hidden' });
    await assert.rejects(api(page, 'template-save', { sourceId: a, name: 'шаблон chromium' }), /уже есть/);
    await api(page, 'stop', b);
    await api(page, 'stop', a);
    await api(page, 'delete', a);
    await app.close();
    app = null;
    page = await open();
    await installedRuntime(page);
    const reopenedStore = await api(page, 'list');
    assert.deepEqual(reopenedStore.folders, [folder]);
    assert.equal(reopenedStore.templates[0].name, 'Шаблон Chromium');
    assert.deepEqual(reopenedStore.trash.map(profile => profile.id), [a]);
    await assert.rejects(api(page, 'launch', a), /Профиль не найден/);
    await api(page, 'restore', a);
    await api(page, 'launch', a);
    const reopenedA = await observe(2);
    await api(page, 'launch', b);
    const reopenedB = await observe(3);
    assert.deepEqual(reopenedA.storage, { cookie: '/a', local: '/a', idb: '/a', cached: '/a', fileContents: '/a' });
    assert.deepEqual(reopenedB.storage, { cookie: '/b', local: '/b', idb: '/b', cached: '/b', fileContents: '/b' });
    profileStorageVerified = true;
    assert.deepEqual([first.url, first.cpu, first.memory, first.hint], ['/a', 6, 4, '4']);
    assert.deepEqual([concurrent.url, concurrent.cpu, concurrent.memory, concurrent.hint], ['/b', 12, 8, '8']);
    if (checkScreen) {
      assert.deepEqual([first.screen.width, first.screen.height, first.screen.availHeight],
        [screenA.width, screenA.height, screenA.height - 40]);
      assert.deepEqual([concurrent.screen.width, concurrent.screen.height, concurrent.screen.availHeight],
        [screenB.width, screenB.height, screenB.height - 40]);
      assert.equal(first.screen.colorDepth, 24);
      assert.equal(first.screen.devicePixelRatio, screenA.scale);
      assert.equal(concurrent.screen.devicePixelRatio, screenB.scale);
      assert.ok(first.webgl.maxTextureSize >= 8192, 'WebGL texture limit looks like hardware');
      assert.ok(first.webgl.extensions >= 20, 'WebGL exposes a hardware extension list');
      assert.equal(first.screen.orientationType, 'landscape-primary');
      assert.equal(first.screen.orientationAngle, 0);
      assert.equal(first.screen.isExtended, false);
      assert.equal(first.webgl.renderer, screenA.webglRenderer);
      assert.equal(first.webgl.vendor, screenA.webglVendor);
      assert.match(first.userAgent, /Chrome\/157\.0\.7000\.50/);
      assert.doesNotMatch(concurrent.userAgent, /Chrome\/157\.0\.7000\.50/);
      if (checkFonts) {
        assert.equal(first.fonts.arial, true, 'allowed Arial stays visible');
        assert.equal(first.fonts.georgia, true, 'allowed Georgia stays visible');
        assert.equal(first.fonts.verdana, false, 'fonts outside the profile list are hidden');
        assert.equal(first.fonts.checkArial, true, 'document.fonts.check reports declared faces, not installed families');
        assert.equal(concurrent.fonts.verdana, true, 'unfiltered profile keeps system fonts');
    }
    if (checkMedia) {
      assert.equal(first.media.audioinput, 0, 'microphones hidden by the profile');
      assert.ok(concurrent.media.audioinput >= 1, 'unfiltered profile keeps microphones');
      }
      assert.equal(concurrent.webgl.renderer, screenB.webglRenderer);
      assert.notEqual(first.webgl.renderer, concurrent.webgl.renderer);
    }
    assert.equal(first.language, 'ru-RU');
    assert.equal(concurrent.language, 'es-ES');
    assert.deepEqual([first.timezone, concurrent.timezone], ['Asia/Tokyo', 'America/New_York']);
    if (checkFrameTimezone) assert.deepEqual([first.frameTimezone, concurrent.frameTimezone], ['Asia/Tokyo', 'America/New_York']);
    assert.match(first.acceptLanguage, /^ru-RU(?:,|$)/);
    assert.match(concurrent.acceptLanguage, /^es-ES(?:,|$)/);
    assert.notEqual(first.geometry.width, 100);
    assert.notEqual(concurrent.geometry.width, 100);
    assert.deepEqual(reopenedA, { ...first, storage: reopenedA.storage });
    assert.deepEqual(reopenedB, { ...concurrent, storage: reopenedB.storage });
    const reopened = (await api(page, 'list')).profiles.find(item => item.id === a);
    assert.equal(reopened.fingerprint.hash, active.fingerprint.hash);
    assert.equal(reopened.folderId, folder.id);
    const sourceRow = page.locator(`tr[data-id="${a}"]`);
    await sourceRow.getByRole('button', { name: 'Действия профиля' }).click();
    await sourceRow.getByRole('button', { name: 'Клонировать профиль' }).click();
    await page.getByText('Chromium A (копия)', { exact: true }).waitFor();
    const copied = (await api(page, 'list')).profiles.find(item => item.name === 'Chromium A (копия)');
    assert.notEqual(copied.id, a);
    assert.equal(copied.status, 'stopped');
    assert.equal(copied.notes, '');
    assert.equal(reopened.notes, 'Заметка исходного профиля');
    assert.equal(copied.tags, 'chromium');
    assert.equal(copied.folderId, folder.id);
    assert.equal(copied.chromiumRuntime, manifest.id);
    assert.deepEqual(copied.fingerprint, reopened.fingerprint);
    assert.equal(fs.existsSync(path.join(data, 'browser-profiles', copied.id)), false);
    await api(page, 'launch', copied.id);
    assert.deepEqual(await observe(4), { ...first, storage: { cookie: null, local: null, idb: null, cached: null, fileContents: null } });
    await api(page, 'stop', copied.id);
    cloneVerified = true;
    await api(page, 'stop', a);
    await api(page, 'stop', b);
    await page.click('#templates-button');
    await page.getByRole('button', { name: 'Настройки шаблона Шаблон Chromium' }).click();
    await page.fill(`${templateForm} [name=name]`, 'Рабочая настройка');
    await page.click('#submit-template');
    await page.getByRole('button', { name: 'Создать профиль из шаблона Рабочая настройка' }).click();
    await page.fill(`${templateForm} [name=name]`, 'Профиль из шаблона');
    await page.click('#submit-template');
    await page.locator(templateForm).waitFor({ state: 'hidden' });
    const generated = (await api(page, 'list')).profiles.find(item => item.name === 'Профиль из шаблона');
    assert.notEqual(generated.id, a);
    assert.equal(generated.folderId, folder.id);
    assert.equal(generated.tags, reopened.tags);
    assert.equal(generated.notes, reopened.notes);
    assert.equal(generated.chromiumRuntime, manifest.id);
    assert.deepEqual(generated.extraStartUrls, [origin + '/second/a']);
    assert.equal(generated.fingerprint, null);
    if (checkScreen) {
      assert.equal(generated.chromiumScreen.width, screenA.width);
      assert.equal(generated.chromiumScreen.height, screenA.height);
      assert.equal(generated.chromiumScreen.webglRenderer, screenA.webglRenderer);
    }
    assert.equal(fs.existsSync(path.join(data, 'browser-profiles', generated.id)), false);
    await page.getByRole('button', { name: 'Настройки шаблона Рабочая настройка' }).click();
    await page.click('#remove-template');
    await page.locator('#templates-empty').waitFor();
    await page.click('#close-templates');
    await api(page, 'launch', generated.id);
    const newSession = await observe(5);
    assert.deepEqual(newSession.storage, { cookie: null, local: null, idb: null, cached: null, fileContents: null });
    assert.deepEqual([newSession.cpu, newSession.memory, newSession.timezone], [6, 4, 'Asia/Tokyo']);
    if (checkScreen) {
      assert.equal(newSession.screen.width, screenA.width);
      assert.equal(newSession.screen.height, screenA.height);
      assert.equal(newSession.webgl.renderer, screenA.webglRenderer);
    }
    const started = (await api(page, 'list')).profiles.find(item => item.id === generated.id);
    assert.notEqual(started.fingerprint.hash, reopened.fingerprint.hash);
    const secondPageDeadline = Date.now() + 10000;
    while (additionalPages.length < 6 && Date.now() < secondPageDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual([...additionalPages].sort(), ['/second/a','/second/a','/second/a','/second/a','/second/b','/second/b']);
    await api(page, 'stop', generated.id);
    fs.writeFileSync(path.join(evidenceDir, 'evidence.json'), JSON.stringify({ passed: true, data, runtime: manifest.id, installedFromDesktop, rejectedInvalidArchive,
      fingerprint: reopened.fingerprint.hash, profileStorageVerified, cloneVerified, templateVerified: true, navigations, additionalPages, observations }, null, 2));
    console.log('PASS managed Chromium: ZIP, profiles, restored session, clone, template persistence and independent new session. Evidence:', evidenceDir);
  } catch (error) {
    fs.writeFileSync(path.join(evidenceDir, 'evidence.json'), JSON.stringify({ passed: false, data, runtime: manifest.id, installedFromDesktop, rejectedInvalidArchive,
      error: error.message, profileStorageVerified, cloneVerified, navigations, observations }, null, 2));
    throw error;
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
