const { BrowserManager } = require('../src/browser.cjs');
const { cleanProfile } = require('../src/config.cjs');
const path = require('node:path');
const profile = cleanProfile({ name: 'Orbit native preview', engine: 'native', startUrl: 'https://example.com', locale: 'ru-RU', timezone: 'Europe/Moscow' });
const manager = new BrowserManager(path.resolve('test-results', `preview-${Date.now()}`), () => {}, (id, identity) => { profile.identity = identity; });
manager.launch(profile).then(() => console.log('Native browser ready. Close its window to end preview.')).catch(error => { console.error(error); process.exitCode = 1; });
