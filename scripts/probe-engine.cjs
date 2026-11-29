const fs = require('node:fs');
const path = require('node:path');
async function run() {
  const { Camoufox, launchOptions } = await import('camoufox');
  const options = await launchOptions({ os: 'windows', headless: false, locale: 'en-US', config: { timezone: 'America/New_York' },
    block_webrtc: true, enable_cache: true, exclude_addons: ['UBO'], window: [1200, 800] });
  const configText = Object.keys(options.env).filter(k => /^CAMOU_CONFIG_\d+$/.test(k)).sort((a,b) => +a.split('_').at(-1) - +b.split('_').at(-1)).map(k => options.env[k]).join('');
  const config = JSON.parse(configText);
  console.log('ENGINE', options.executablePath);
  console.log('IDENTITY', JSON.stringify({ ua: config['navigator.userAgent'], screen: [config['screen.width'],config['screen.height']], gpu: config['webGl:renderer'], audio: config['audio:seed'], timezone: config.timezone, keys: Object.keys(config).length }));
  const dataDir = path.resolve('test-results', `native-probe-${Date.now()}`); fs.mkdirSync(dataDir, { recursive: true });
  const context = await Camoufox({ from_options: { ...options, user_data_dir: dataDir, viewport: null }, persistent_context: true });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto('http://example.com');
    console.log('OBSERVED', await page.evaluate(() => ({ ua: navigator.userAgent, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, screen: [screen.width, screen.height], cores: navigator.hardwareConcurrency, rtc: typeof RTCPeerConnection, webdriver: navigator.webdriver })));
    await page.screenshot({ path: 'test-results/native-probe.png' });
    fs.writeFileSync('test-results/native-launch-options.json', JSON.stringify({ config, prefs: options.firefoxUserPrefs }, null, 2));
  } finally { await context.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
