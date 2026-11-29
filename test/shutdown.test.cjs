const test = require('node:test');
const assert = require('node:assert/strict');
const { BrowserManager } = require('../src/browser.cjs');

test('process exit completes shutdown when the browser never acknowledges Browser.close', { timeout: 2000 }, async () => {
  const processClosed = Promise.withResolvers();
  const entry = {
    process: { exitCode: null, signalCode: null },
    processClosed: processClosed.promise,
    browser: {
      isConnected: () => true,
      newBrowserCDPSession: async () => ({
        send() {
          entry.process.exitCode = 0;
          processClosed.resolve();
          return new Promise(() => {});
        }
      }),
      close: async () => {}
    }
  };
  await BrowserManager.prototype.closeEntry(entry);
});

test('profile stays reserved until concurrent cleanup calls finish closing its bridge', async () => {
  const closing = Promise.withResolvers();
  let attempts = 0, closed = 0;
  const entry = { launched: true, bridge: { async close() { attempts++; await closing.promise; } } };
  const manager = Object.create(BrowserManager.prototype);
  manager.running = new Map([['profile', entry]]);
  manager.onChange = () => {};
  manager.onProfileClosed = () => { closed++; };
  const first = manager.cleanup('profile', entry);
  const second = manager.cleanup('profile', entry);
  assert.equal(manager.running.get('profile'), entry);
  await assert.rejects(manager.launch({ id: 'profile' }), /уже запущен/);
  let settled = false;
  second.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  closing.resolve();
  await Promise.all([first, second]);
  assert.equal(manager.running.size, 0);
  assert.equal(attempts, 1);
  assert.equal(closed, 1);
});

test('shutdown waits for every profile, including after one stop fails', async () => {
  const slow = Promise.withResolvers();
  const error = new Error('profile is still closing');
  const manager = Object.create(BrowserManager.prototype);
  manager.running = new Map([['first', {}], ['second', {}]]);
  manager.stop = async id => {
    if (id === 'first') throw error;
    await slow.promise;
  };
  let settled = false;
  const stopped = manager.stopAll().catch(reason => { settled = true; return reason; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  slow.resolve();
  assert.equal(await stopped, error);
});

test('overlapping stops wait for launch and share one close; a failed close is retryable', async () => {
  const launching = Promise.withResolvers();
  const manager = Object.create(BrowserManager.prototype);
  let attempts = 0;
  const entry = {
    launchFinished: launching.promise,
    context: { async close() { if (++attempts === 1) throw new Error('busy'); } }
  };
  manager.running = new Map([['profile', entry]]);
  manager.onChange = () => {};
  const stops = Promise.allSettled([manager.stop('profile'), manager.stop('profile')]);
  assert.equal(manager.status('profile'), 'stopping');
  assert.equal(attempts, 0);
  assert.equal(entry.stopping, true);
  launching.resolve();
  const results = await stops;
  assert.ok(results.every(result => result.status === 'rejected' && result.reason.message === 'busy'));
  assert.equal(attempts, 1);
  assert.equal(manager.running.get('profile'), entry);
  assert.equal(manager.status('profile'), 'close-failed');
  await manager.stop('profile');
  assert.equal(manager.status('profile'), 'stopped');
  assert.equal(attempts, 2);
  assert.equal(manager.running.size, 0);
});
