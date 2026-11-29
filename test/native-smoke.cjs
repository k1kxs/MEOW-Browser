const { BrowserManager } = require('../src/browser.cjs');
const { cleanProfile } = require('../src/config.cjs');
const { identitySummary } = require('../src/native-engine.cjs');
const http = require('node:http');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const runtime = require('./helpers/managed-runtime.cjs');

// Read-only probe. It runs as ordinary website JavaScript, including in workers.
function readIdentity() {
  let gpu = null;
  try {
    const canvas = typeof document === 'object' ? document.createElement('canvas') : new OffscreenCanvas(16, 16);
    const gl = canvas.getContext('webgl');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = debug ? [gl.getParameter(debug.UNMASKED_VENDOR_WEBGL), gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)] : null;
  } catch {}
  const n = navigator;
  return { ua: n.userAgent, platform: n.platform, language: n.language, languages: [...n.languages],
    cores: n.hardwareConcurrency, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    gpu, webdriver: n.webdriver, rtc: typeof RTCPeerConnection,
    screen: typeof screen === 'object' ? [screen.width, screen.height, screen.colorDepth] : null,
    getter: Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n), 'userAgent')?.get?.toString() || '',
  };
}
async function run() {
  const root = path.resolve('test-results', `native-${Date.now()}`);
  fs.mkdirSync(root, { recursive: true });
  const reports = [];
  const handler = (req, res) => {
    if (req.url === '/worker.js' || req.url === '/shared.js' || req.url === '/service-worker.js') {
      res.setHeader('Content-Type', 'application/javascript');
      const script = req.url === '/service-worker.js' ? "self.addEventListener('message',e=>e.source.postMessage({kind:'service',identity:readIdentity()}));self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));" : req.url === '/shared.js' ? 'onconnect=e=>e.ports[0].postMessage(readIdentity())' : 'postMessage(readIdentity())';
      return res.end(`${readIdentity.toString()};${script}`);
    }
    if (req.url === '/report' && req.method === 'POST') {
      let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => { reports.push(JSON.parse(body)); res.end('ok'); }); return;
    }
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/frame') return res.end(`<script>${readIdentity.toString()};parent.postMessage({kind:'frame',identity:readIdentity()},'*')</script>`);
    res.end(`<title>Orbit native diagnostic</title><h1>Orbit Engine diagnostic</h1><script>
      ${readIdentity.toString()};
      async function run() {
        const worker=new Worker('/worker.js');const shared=new SharedWorker('/shared.js');
        const dedicated=new Promise(r=>worker.onmessage=e=>r(e.data));
        const sharedResult=new Promise(r=>shared.port.onmessage=e=>r(e.data));
        const frameResult=new Promise(r=>addEventListener('message', e=>{if(e.data?.kind==='frame')r(e.data.identity)}));
        const serviceResult=new Promise(async (resolve,reject)=>{try{navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.kind==='service')resolve(e.data.identity)});await navigator.serviceWorker.register('/service-worker.js');const registration=await navigator.serviceWorker.ready;registration.active.postMessage('probe')}catch(e){reject(e)}});
        const frame=document.createElement('iframe');frame.src='http://127.0.0.1:${secondary.address().port}/frame';document.body.append(frame);
        const canvas=document.createElement('canvas');canvas.width=250;canvas.height=70;const ctx=canvas.getContext('2d');ctx.fillStyle='#fa9';ctx.fillRect(3,5,150,50);ctx.fillStyle='#125';ctx.font='18px Arial';ctx.fillText('Orbit fingerprint 123',8,35);
        const a=canvas.toDataURL(),b=canvas.toDataURL();
        let audio=null;try {const ac=new OfflineAudioContext(1,4410,44100);const osc=ac.createOscillator();osc.type='triangle';osc.frequency.value=10000;osc.connect(ac.destination);osc.start();const buffer=await ac.startRendering();audio=Array.from(buffer.getChannelData(0)).reduce((sum,n)=>sum+Math.abs(n),0)}catch(e){audio=String(e)}
        const report={top:readIdentity(),worker:await dedicated,shared:await sharedResult,service:await serviceResult,frame:await frameResult,canvas:{first:a,second:b},audio,fonts:{arial:document.fonts.check('12px Arial'),wingdings:document.fonts.check('12px Wingdings')}};
        await fetch('/report',{method:'POST',body:JSON.stringify(report)});window.report=report;document.title='Diagnostic complete';
      } run().catch(e=>{document.title='ERROR '+e.message});</script>`);
  };
  const server = http.createServer(handler), secondary = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => secondary.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profiles = new Map();
  const manager = new BrowserManager(path.join(root, 'profiles'), () => {}, (id, identity) => { profiles.get(id).identity = identity; });
  runtime.configure(manager);
  const add = settings => { const p = cleanProfile({ name: 'Native test', engine: 'native', startUrl: origin, autoGeo: false, ...runtime.settings, ...settings }); profiles.set(p.id, p); return p; };
  const visit = async p => {
    const index = reports.length;
    await manager.launch(p);
    const context = manager.running.get(p.id).context;
    const page = context.pages()[0];
    page.on('pageerror', error => console.error('PROBE PAGE:', error.message));
    const deadline = Date.now() + 30000;
    while (reports.length === index) {
      if (Date.now() > deadline) throw new Error(`Probe timeout: ${await page.title()}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { context, page, report: reports[index] };
  };
  try {
    const a = add({ locale: 'en-US', timezone: 'America/New_York' });
    const b = add({ locale: 'de-DE', timezone: 'Europe/Berlin' });
    const one = await visit(a);
    for (const identity of [one.report.top, one.report.worker, one.report.shared, one.report.service, one.report.frame]) {
      assert.equal(identity.ua, a.identity.config['navigator.userAgent']);
      assert.equal(identity.platform, a.identity.config['navigator.platform']);
      assert.equal(identity.cores, a.identity.config['navigator.hardwareConcurrency']);
      assert.equal(identity.timezone, 'America/New_York');
      assert.equal(identity.language, 'en-US');
      assert.equal(identity.rtc, 'undefined');
      if (identity.gpu) assert.equal(identity.gpu[1], a.identity.config['webGl:renderer']);
      assert.match(identity.getter, /native code/);
    }
    assert.equal(one.report.top.webdriver, false);
    assert.deepEqual(one.report.top.screen.slice(0, 2), [a.identity.config['screen.width'], a.identity.config['screen.height']]);
    await one.context.addCookies([{ name: 'isolated', value: 'a', url: origin, expires: Math.floor(Date.now()/1000)+86400 }]);
    await one.page.evaluate(() => localStorage.setItem('isolated', 'a'));
    const firstHash = identitySummary(a.identity).hash;
    const two = await visit(b);
    assert.equal(two.report.top.timezone, 'Europe/Berlin'); assert.equal(two.report.top.language, 'de-DE');
    assert.equal((await two.context.cookies(origin)).find(c => c.name === 'isolated'), undefined);
    assert.equal(await two.page.evaluate(() => localStorage.getItem('isolated')), null);
    assert.notEqual(identitySummary(b.identity).hash, firstHash);
    await manager.stop(a.id);
    const restarted = await visit(a);
    assert.deepEqual(restarted.report.top, one.report.top);
    assert.equal(identitySummary(a.identity).hash, firstHash);
    assert.equal((await restarted.context.cookies(origin)).find(c => c.name === 'isolated')?.value, 'a');
    assert.equal(await restarted.page.evaluate(() => localStorage.getItem('isolated')), 'a');
    assert.equal(restarted.report.audio, one.report.audio);
    if (runtime.settings.nativeRuntime) {
      assert.equal(one.report.canvas.first, one.report.canvas.second);
      assert.deepEqual(restarted.report.canvas, one.report.canvas);
      assert.equal(a.identity.nativeRuntime, runtime.settings.nativeRuntime);
    }
    await manager.stop(a.id);
    const hardware = { ua: one.report.top.ua, gpu: one.report.top.gpu, screen: one.report.top.screen, cores: one.report.top.cores };
    a.locale = 'en-GB'; a.timezone = 'Europe/London';
    const changed = await visit(a);
    assert.equal(changed.report.top.language, 'en-GB'); assert.equal(changed.report.top.timezone, 'Europe/London');
    assert.deepEqual({ ua: changed.report.top.ua, gpu: changed.report.top.gpu, screen: changed.report.top.screen, cores: changed.report.top.cores }, hardware);
    fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify({ a: one.report, b: two.report, restarted: restarted.report, identities: [identitySummary(a.identity),identitySummary(b.identity)] }, null, 2));
    console.log('PASS native engine: persistent identity, top/frame/dedicated/shared/service workers, native getters, WebGL, WebRTC disabled, distinct profiles, cookies/localStorage persistence, audio stability, settings edits retain hardware.');
    console.log('Evidence:', path.join(root, 'evidence.json'));
  } finally { await manager.stopAll(); server.closeAllConnections(); secondary.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => secondary.close(resolve))]); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
