const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, screen } = require('electron');
const { writeFileSync, renameSync } = require('node:fs');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { Store } = require('./store.cjs');
const { BrowserManager } = require('./browser.cjs');
const { cleanProfile, cloneProfile, publicProfile, recentLaunches, recentTimes } = require('./config.cjs');
const { checkProxy } = require('./proxy.cjs');
const { parseProxy } = require('./proxy-config.cjs');
const { importProxies, publicProxies } = require('./proxy-catalog.cjs');
const { generateChromiumIdentity } = require('./chromium-catalog.cjs');
const { provisionChromium } = require('./local-engine.cjs');
const { findLocalChromiumArchive } = require('./local-engine.cjs');
const { requestedImportFile, runStartupImport } = require('./startup-import.cjs');
const { OBSERVE_SCRIPT, compare, compareNative, summarize } = require('./profile-check.cjs');
const { verifyCrx, unpackCrx } = require('./crx.cjs');
const { MAX_BYTES, exportSettings, importSettings, profileSettings } = require('./profile-transfer.cjs');
const diagnosticMode = process.argv.includes('--verify-install');
if (diagnosticMode && !process.env.ORBIT_DATA_DIR) {
  throw new Error('--verify-install requires a separate ORBIT_DATA_DIR');
}
if (process.env.ORBIT_DATA_DIR) app.setPath('userData', path.resolve(process.env.ORBIT_DATA_DIR));
let win, store, manager, shutdown = 'idle';
const uiFile = path.join(__dirname, '../ui/index.html');
const uiUrl = pathToFileURL(uiFile).href;
const notify = () => { if (win && !win.isDestroyed()) win.webContents.send('profiles-changed'); };
const get = id => { const p = store.profiles.find(p => p.id === id); if (!p) throw new Error('Профиль не найден'); return p; };
const getFolder = id => {
  const folder = store.folders.find(item => item.id === id);
  if (!folder) throw new Error('Папка не найдена');
  return folder;
};
const getSelected = ids => {
  if (!Array.isArray(ids) || !ids.length || ids.length > store.profiles.length) throw new Error('Выберите профили');
  return new Set([...new Set(ids)].map(id => get(id).id));
};
const getStoppedSelection = ids => {
  const selected = getSelected(ids);
  if ([...selected].some(id => manager.running.has(id))) throw new Error('Сначала остановите выбранные профили');
  return selected;
};
const tagKey = label => label.normalize().toLowerCase();
const splitTags = value => value.split(',').map(tag => tag.trim()).filter(Boolean);
function handle(channel, callback) {
  ipcMain.handle(channel, async (event, data) => {
    const senderFrame = event.senderFrame;
    if (!senderFrame || event.sender !== win?.webContents ||
        senderFrame !== event.sender.mainFrame || senderFrame.url !== uiUrl) {
      throw new Error('Доступ запрещён');
    }
    try { return { ok: true, data: await callback(data) }; }
    catch (error) { return { ok: false, error: error.message, startPageLine: error.startPageLine }; }
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed() || shutdown !== 'idle') return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(async () => {
    store = new Store(app.getPath('userData'), safeStorage);
    const proxies = new Store(app.getPath('userData'), safeStorage, 'proxies.enc');
    const templates = new Store(app.getPath('userData'), safeStorage, 'templates.enc');
    try { store.load(); } catch { dialog.showErrorBox('MEOW Browser — ошибка хранилища', 'Не удалось расшифровать профили. Исходный файл сохранён. Запустите приложение из той же учётной записи Windows.'); app.quit(); return; }
    try { proxies.load(); } catch { dialog.showErrorBox('MEOW Browser — ошибка хранилища', 'Не удалось открыть каталог прокси. Исходный файл сохранён.'); app.quit(); return; }
    try { templates.load(); } catch {
      dialog.showErrorBox('MEOW Browser — ошибка хранилища', 'Не удалось открыть шаблоны профилей. Исходный файл сохранён.');
      app.quit(); return;
    }
    const getTemplate = id => {
      const template = templates.profiles.find(item => item.id === id);
      if (!template) throw new Error('Шаблон не найден');
      return template;
    };
    const getProxy = id => {
      const entry = proxies.profiles.find(item => item.id === id);
      if (!entry) throw new Error('Прокси в каталоге не найден. Выберите другой адрес.');
      return entry.proxy;
    };
    manager = new BrowserManager(path.join(app.getPath('userData'), 'browser-profiles'), notify, (id, identity) => {
      const profile = get(id); store.put({ ...profile, identity }); notify();
    }, id => {
      const profile = store.profiles.find(entry => entry.id === id);
      if (!profile) return;
      try { store.put({ ...profile, closeHistory: [...recentTimes(profile.closeHistory || []), new Date().toISOString()] }); }
      catch (error) { console.warn('Could not save profile close time:', error.code || error.name); }
    });
    // Self-contained first run: install the pinned engine from a local archive.
    // ORBIT_DISABLE_LOCAL_PROVISION keeps the engine uninstalled for tests.
    const provisioning = { status: 'pending', reason: null };
    let preparation;
    function prepareChromium() {
      if (preparation) return preparation;
      Object.assign(provisioning, { status: 'pending', reason: null });
      notify();
      preparation = (process.env.ORBIT_DISABLE_LOCAL_PROVISION ? Promise.resolve({ skipped: 'disabled' })
        : provisionChromium(manager, { app })).then(result => {
        if (result.installed) {
          provisioning.status = 'installed';
        } else if (result.error) {
          Object.assign(provisioning, { status: 'failed', reason: result.error });
        } else {
          provisioning.status = result.skipped === 'ready' ? 'ready' : 'missing';
        }
      }).catch(error => {
        Object.assign(provisioning, { status: 'failed', reason: error.message });
      }).finally(() => {
        preparation = null;
        notify();
      });
      return preparation;
    }
    prepareChromium();
    // Shared settings file: imported once per content hash. The same unchanged
    // file is a no-op on later runs, so no copies pile up.
    const startupImport = { status: "none", file: null };
    {
      const requested = requestedImportFile(process.argv, process.env);
      if (requested) {
        Object.assign(startupImport, runStartupImport({
          directory: app.getPath("userData"),
          file: requested,
          maxBytes: MAX_BYTES,
          committedState: store.startupImport,
          adoptState: receipt => store.putAll([], receipt),
          apply: (bytes, receipt) => {
            const profiles = importSettings(bytes, id => manager.chromium.getManifest(id), null);
            store.putAll(profiles, { ...receipt, imported: profiles.length });
            notify();
            return profiles.length;
          },
        }));
        if (startupImport.status === "failed") {
          console.warn("Orbit: settings import failed:", startupImport.reason);
          if (!process.env.ORBIT_IMPORT_QUIET) {
            try { dialog.showErrorBox("Импорт настроек при запуске", String(startupImport.reason)); } catch { /* window may be destroyed */ }
          }
        } else if (startupImport.status === "imported") {
          console.log("Orbit: imported", startupImport.imported, "profiles from", startupImport.file);
        }
      }
    }
    handle("startup-import-status", () => startupImport);
    handle('list', () => ({ profiles: store.profiles.map(p => ({ ...publicProfile(p),
      effectiveLocation: manager.running.get(p.id)?.effectiveLocation || null,
      status: manager.status(p.id) })),
      folders: store.folders,
      templates: templates.profiles.map(({ id, name, settings }) => ({
        id, name, profileName: settings.name, engine: settings.engine, nativeRuntime: settings.nativeRuntime, tags: settings.tags,
        folderName: store.folders.find(folder => folder.id === settings.folderId)?.name
      })),
      trash: store.trash.map(({ profile, deletedAt }) => ({ id: profile.id, name: profile.name, deletedAt })),
      versions: process.versions, appVersion: app.getVersion() }));
    handle('save', async input => {
      const previous = input.id ? get(input.id) : undefined;
      if (!previous && !input.engine) {
        await preparation;
        // A self-contained install has the Chromium engine provisioned; only
        // fall back to engines that do not need extra downloads.
        const [chromium, native] = await Promise.all([
          manager.chromium.status().catch(() => null),
          manager.native.status().catch(() => null),
        ]);
        input.engine = chromium?.ready ? 'chromium' : native?.installed ? 'native' : 'chrome';
      }
      // A profile created without any identity fields (quick create or API)
      // receives a full generated fingerprint, so no extra steps are needed.
      if (!previous && input.engine === 'chromium' &&
          input.chromiumScreen === undefined && input.chromiumDevice === undefined &&
          input.chromiumFonts === undefined && input.chromiumUserAgent === undefined &&
          input.chromiumMedia === undefined) {
        const manifest = manager.chromium.getManifest();
        if (manifest) {
          Object.assign(input, generateChromiumIdentity(Number(String(manifest.version).split('.')[0])));
        }
      }
      if (previous && manager.running.has(previous.id)) throw new Error('Закройте профиль перед изменением настроек');
      const proxy = input.catalogProxyId ? getProxy(input.catalogProxyId) : input.proxy;
      const chromiumManifest = (input.engine || previous?.engine) === 'chromium' ?
        manager.chromium.getManifest(previous?.chromiumRuntime) : undefined;
      const profile = cleanProfile({ ...input, proxy }, previous, chromiumManifest);
      const folderId = input.folderId === undefined ? previous?.folderId : input.folderId;
      profile.folderId = folderId ? getFolder(folderId).id : null;
      store.put(profile); notify(); return publicProfile(profile);
    });
    handle('profile-migrate-engine', id => {
      const source = get(id);
      if (source.engine !== 'native') throw new Error('Перенос доступен для профилей Orbit Engine');
      if (manager.running.has(id)) throw new Error('Сначала остановите профиль');
      const manifest = manager.chromium.getManifest();
      if (!manifest) throw new Error('Проверенная сборка Chromium недоступна');
      const generated = generateChromiumIdentity(Number(String(manifest.version).split('.')[0]));
      const profile = cleanProfile({
        name: source.name + ' · Chromium',
        locale: source.locale, timezone: source.timezone,
        startUrl: source.startUrl, extraStartUrls: source.extraStartUrls,
        proxy: source.proxy ?? null, engine: 'chromium', webrtc: 'proxy',
        tags: source.tags, notes: source.notes,
        media: source.media, storagePolicy: source.storagePolicy,
        ...generated,
      }, undefined, manifest);
      profile.folderId = source.folderId || null;
      store.put(profile); notify();
      return publicProfile(profile);
    });

    handle('profile-notes', ({id, notes}) => {
      const profile = get(id);
      if (typeof notes !== 'string' || notes.length > 4000) throw new Error('Допустимо до 4000 символов');
      if (profile.notes === notes) return;
      store.put({...profile, notes});
      notify();
    });
    handle('profile-task', ({id, ids, operation, taskId, title, description, dueAt}) => {
      if (operation === 'add') {
        const selected = getSelected(ids ?? [id]);
        if (typeof title !== 'string' || !title.trim() || title.length > 100 ||
            typeof description !== 'string' || description.length > 2000) throw new Error('Проверьте название и описание задачи');
        if (typeof dueAt !== 'string' || !Number.isFinite(Date.parse(dueAt))) throw new Error('Укажите дату и время');
        const idForTask = randomUUID();
        const updates = [...selected].map(key => {
          const profile = get(key);
          if (profile.tasks?.length >= 10) throw new Error(`В профиле «${profile.name}» уже 10 задач`);
          const task = {id: idForTask, title: title.trim(), description: description.trim(),
            dueAt: new Date(dueAt).toISOString(), done: false};
          return {...profile, tasks:[...(profile.tasks || []), task]};
        });
        store.putAll(updates);
        notify();
        return ids ? updates.length : updates[0].tasks;
      }
      const profile = get(id);
      let tasks = [...(profile.tasks || [])];
      const task = tasks.find(item => item.id === taskId);
      if (!task) throw new Error('Задача не найдена');
      if (operation === 'remove') tasks = tasks.filter(item => item.id !== taskId);
      else if (operation === 'complete') tasks = tasks.map(item => item.id === taskId ? {...item, done:true} : item);
      else if (operation === 'snooze' && !task.done) tasks = tasks.map(item =>
        item.id === taskId ? {...item, dueAt:new Date(Date.now() + 3600000).toISOString()} : item);
      else throw new Error('Неизвестная операция с задачей');
      store.put({...profile, tasks});
      notify();
      return tasks;
    });
    handle('profile-rename', ({id, name}) => {
      const profile = get(id);
      const value = typeof name === 'string' ? name.trim() : '';
      if (!value || value.length > 100) throw new Error('Укажите название длиной от 1 до 100 символов');
      if (profile.name === value) return;
      store.put({...profile, name: value});
      notify();
    });
    handle('clone', id => {
      const profile = cloneProfile(get(id));
      store.put(profile);
      notify();
      return publicProfile(profile);
    });
    handle('template-save', ({ id, sourceId, name }) => {
      const value = typeof name === 'string' ? name.trim().normalize() : '';
      if (!value || value.length > 100) throw new Error('Укажите название шаблона длиной до 100 символов');
      if (templates.profiles.some(item => item.id !== id && tagKey(item.name) === tagKey(value))) {
        throw new Error('Шаблон с таким названием уже есть');
      }
      if (id) {
        templates.put({ ...getTemplate(id), name: value });
      } else {
        const source = get(sourceId);
        const settings = { ...profileSettings(source), proxy: source.proxy, folderId: source.folderId };
        templates.put({ id: randomUUID(), name: value, settings });
      }
      notify();
    });
    handle('template-create-profile', ({ id, name }) => {
      const { settings } = getTemplate(id);
      if (typeof name !== 'string' || name.length > 100) throw new Error('Укажите название профиля');
      const manifest = settings.engine === 'chromium' ? manager.chromium.getManifest(settings.chromiumRuntime) : undefined;
      const profile = cleanProfile({ ...settings, name }, undefined, manifest);
      profile.folderId = store.folders.some(folder => folder.id === settings.folderId) ? settings.folderId : null;
      store.put(profile);
      notify();
      return publicProfile(profile);
    });
    handle('template-remove', id => {
      getTemplate(id);
      templates.remove(id);
      notify();
    });
    handle('folder-save', input => {
      const id = input.id ? getFolder(input.id).id : randomUUID();
      const name = String(input.name || '').trim().normalize();
      if (!name || name.length > 20) throw new Error('Введите название папки длиной до 20 символов');
      if (store.folders.some(folder => folder.id !== id && folder.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('Папка с таким названием уже есть');
      }
      const folder = { id, name };
      const folders = input.id ? store.folders.map(item => item.id === id ? folder : item) : [...store.folders, folder];
      store.commit(store.profiles, folders);
      notify();
      return folder;
    });
    handle('folder-remove', id => {
      getFolder(id);
      const profiles = store.profiles.map(p => p.folderId === id ? { ...p, folderId: null } : p);
      store.commit(profiles, store.folders.filter(folder => folder.id !== id));
      notify();
    });
    handle('profile-move', ({ id, ids, folderId }) => {
      const selected = getSelected(ids ?? [id]);
      const nextFolderId = folderId ? getFolder(folderId).id : null;
      store.commit(store.profiles.map(p => selected.has(p.id) ? { ...p, folderId: nextFolderId } : p));
      notify();
    });
    handle('profile-tags', ({ ids, value, mode }) => {
      const selected = getSelected(ids);
      if (!['add', 'remove'].includes(mode) || typeof value !== 'string' || value.length > 300) {
        throw new Error('Укажите теги длиной до 300 символов');
      }
      const changes = splitTags(value);
      if (!changes.length) throw new Error('Введите хотя бы один тег');
      const keys = new Set(changes.map(tagKey));
      const profiles = store.profiles.map(p => {
        if (!selected.has(p.id)) return p;
        const tags = splitTags(p.tags || '');
        const existing = new Set(tags.map(tagKey));
        if (mode === 'remove' && !tags.some(tag => keys.has(tagKey(tag)))) return p;
        if (mode === 'add' && [...keys].every(key => existing.has(key))) return p;
        const next = mode === 'remove' ? tags.filter(tag => !keys.has(tagKey(tag))) : [...tags];
        if (mode === 'add') {
          for (const tag of changes) {
            const key = tagKey(tag);
            if (!existing.has(key)) next.push(tag);
            existing.add(key);
          }
        }
        const joined = next.join(', ');
        if (joined.length > 300) throw new Error(`Список тегов профиля «${p.name}» превышает 300 символов`);
        return { ...p, tags: joined };
      });
      store.commit(profiles);
      notify();
    });
    const transferFilters = [{ name: 'Настройки профилей Orbit', extensions: ['json'] }];
    handle('profile-export', async ids => {
      const selected = getSelected(ids);
      const content = exportSettings(store.profiles.filter(profile => selected.has(profile.id)));
      const result = await dialog.showSaveDialog(win, {
        title: 'Экспорт настроек профилей', defaultPath: 'meow-profiles.json', filters: transferFilters
      });
      if (result.canceled || !result.filePath) return null;
      const temporary = `${result.filePath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, content, { flag: 'wx' });
        await fs.rename(temporary, result.filePath);
      } finally {
        await fs.rm(temporary, { force: true });
      }
      return selected.size;
    });
    handle('profile-import', async folderId => {
      const result = await dialog.showOpenDialog(win, {
        title: 'Импорт настроек профилей', properties: ['openFile'], filters: transferFilters
      });
      if (result.canceled) return null;
      const source = await fs.open(result.filePaths[0], 'r');
      let bytes;
      try {
        const stat = await source.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Выберите файл настроек размером до 4 МБ');
        bytes = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await source.read(bytes, offset, bytes.length - offset, null);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) throw new Error('Размер файла изменился во время чтения');
        bytes = bytes.subarray(0, offset);
      } finally {
        await source.close();
      }
      const profiles = importSettings(bytes, id => manager.chromium.getManifest(id), folderId ? getFolder(folderId).id : null);
      store.putAll(profiles);
      notify();
      return profiles.length;
    });
    handle('profile-proxy', ({ ids, proxyId }) => {
      const selected = getStoppedSelection(ids);
      const proxy = proxyId === null ? null : getProxy(proxyId);
      store.commit(store.profiles.map(profile => selected.has(profile.id) ? { ...profile, proxy } : profile));
      notify();
    });
    handle('delete', selection => {
      const selected = getStoppedSelection(Array.isArray(selection) ? selection : [selection]);
      const deletedAt = new Date().toISOString();
      const entries = store.profiles.filter(profile => selected.has(profile.id)).map(profile => ({ profile, deletedAt }));
      store.commit(store.profiles.filter(profile => !selected.has(profile.id)), store.folders, [...store.trash, ...entries]);
      notify();
    });
    handle('restore', selection => {
      const ids = new Set(Array.isArray(selection) ? selection : [selection]);
      const entries = store.trash.filter(item => ids.has(item.profile.id));
      if (!ids.size || entries.length !== ids.size) throw new Error('Профиль не найден в корзине');
      if (store.profiles.some(profile => ids.has(profile.id))) throw new Error('Профиль уже есть в списке');
      const folders = new Set(store.folders.map(folder => folder.id));
      const restored = entries.map(({profile}) => profile.folderId && !folders.has(profile.folderId)
        ? {...profile, folderId: null} : profile);
      store.commit([...store.profiles, ...restored], store.folders, store.trash.filter(item => !ids.has(item.profile.id)));
      notify();
    });
    handle('profile-history', id => {
      const p = get(id);
      return { createdAt: p.createdAt, launches: recentLaunches(p).sort().reverse(), closes: recentTimes(p.closeHistory || []) };
    });
    handle('launch', async id => {
      if (get(id).engine === 'chromium') await preparation;
      if (shutdown !== 'idle') throw new Error('Приложение завершает работу');
      // Profiles created before the stable canvas default would keep returning      // random pixels on every read; ask once before launching them.
      const target = get(id);
      if (target.engine === 'native' && target.canvas === 'protected' && !target.canvasNoticeDismissed) {
        return { needsCanvasMigration: true, profileId: id };
      }
      const startedAt = new Date().toISOString();
      const result = await manager.launch(get(id));
      const current = store.profiles.find(profile => profile.id === id);
      if (current) {
        const lastStartedAt = current.lastStartedAt > startedAt ? current.lastStartedAt : startedAt;
        try { store.put({ ...current, lastStartedAt, launchHistory: [...recentLaunches(current), startedAt] }); }
        catch { return { ...result, warning: 'Профиль открыт, но записать время запуска не удалось' }; }
        notify();
      }
      return result;
    });
    handle('stop', id => { get(id); return manager.stop(id); });
    handle('profile-check', async id => {
      const profile = get(id);
      if (!['chromium', 'native'].includes(profile.engine)) throw new Error('Проверка доступна для Orbit Chromium и Orbit Engine');
      if (manager.running.has(id)) throw new Error('Сначала остановите профиль');
      const http = require('node:http');
      const { chromium } = require('playwright-core');
      const server = http.createServer((request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end('<!doctype html><title>Orbit profile check</title><body></body>');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + server.address().port + '/';
      const dataDir = path.join(app.getPath('userData'), 'browser-profiles', id);
      const checked = { ...profile, startUrl: origin,
        // The check must see every enumerated device, and Chromium exposes the
        // full list only with media permission granted; the fake UI grants it
        // for this diagnostic launch without touching the device set.
        chromiumArgs: [...(profile.chromiumArgs || []), '--remote-debugging-port=0',
          '--use-fake-ui-for-media-stream'] };
      let browser = null;
      try {
        await manager.launch(checked);
        if (profile.engine === 'native') {
          const entry = manager.running.get(id);
          if (!entry?.context) throw new Error('Движок не открыл контекст');
          const nativePage = await entry.context.newPage();
          try {
            await nativePage.goto(origin, { timeout: 60000 });
            const observed = await nativePage.evaluate(OBSERVE_SCRIPT);
            // The engine saves its identity during launch, so re-read the profile.
            const rows = compareNative(get(id), observed);
            return { profile: profile.id, observed, rows, summary: summarize(rows) };
          } finally { await nativePage.close().catch(() => {}); }
        }
        const portFile = path.join(dataDir, 'DevToolsActivePort');
        const deadline = Date.now() + 60000;
        while (!(await fs.stat(portFile).catch(() => null)) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (!(await fs.stat(portFile).catch(() => null))) throw new Error('Движок не открыл отладочный порт');
        const [port, endpoint] = (await fs.readFile(portFile, 'utf8')).trim().split(/\r?\n/);
        browser = await chromium.connectOverCDP('ws://127.0.0.1:' + port + endpoint);
        const context = browser.contexts()[0];
        const page = context.pages()[0] || await context.newPage();
        await page.goto(origin, { timeout: 30000 });
        const observed = await page.evaluate(OBSERVE_SCRIPT);
        const rows = compare(profile, observed);
        return { profile: profile.id, observed, rows, summary: summarize(rows) };
      } finally {
        if (browser) await browser.close().catch(() => {});
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await manager.stop(id).catch(() => {});
        notify();
      }
    });
    handle('check-proxy', id => checkProxy(get(id).proxy));
    handle('parse-proxy', input => parseProxy(input?.value, input?.protocol));
    handle('proxy-catalog-list', () => publicProxies(proxies));
    handle('proxy-catalog-import', input => importProxies(proxies, input));
    handle('proxy-catalog-remove', id => { getProxy(id); proxies.remove(id); });
    handle('open-data', () => shell.openPath(app.getPath('userData')));
    handle('generate-chromium-identity', async () => {
  const manifest = manager.chromium.getManifest();
  if (!manifest) throw new Error('Проверенная сборка Chromium недоступна');
  const major = Number(String(manifest.version).split('.')[0]);
  return generateChromiumIdentity(major);
});

    handle('extension-install-crx', async input => {
      let file = input?.path;
      if (!file) {
        const selected = await dialog.showOpenDialog(win, { title: 'Установить расширение из CRX',
          properties: ['openFile'], filters: [{ name: 'Расширение Chrome', extensions: ['crx'] }] });
        if (selected.canceled) return null;
        file = selected.filePaths[0];
      }
      const buffer = await fs.readFile(path.resolve(file));
      const storeId = verifyCrx(buffer).storeId;
      const target = path.join(app.getPath('userData'), 'extensions', storeId);
      const result = unpackCrx(buffer, target);
      notify();
      return { path: result.directory, storeId: result.storeId, name: result.manifest.name,
        version: result.manifest.version, verifiedBy: result.verifiedBy };
    });

    handle('engine-status', async () => {
      const [native, chromium] = await Promise.all([manager.native.status(), manager.chromium.status()]);
      const manifest = manager.chromium.getManifest();
      const archive = manifest ? findLocalChromiumArchive({ app, manifestId: manifest.id }) : null;
      return { ...native, chromium: { ...chromium, localArchive: archive ? path.basename(archive.path) : null,
        provisioning: { status: provisioning.status, reason: provisioning.reason } } };
    });
    handle('engine-install', async () => { const result = await manager.native.install(); notify(); return result; });
    handle('engine-prepare-chromium', async () => {
      await prepareChromium();
      if (provisioning.status === 'failed') throw new Error(provisioning.reason);
      return provisioning.status;
    });
    handle('engine-install-orbit', async () => {
      const selected = await dialog.showOpenDialog(win, { title: 'Установить проверенную сборку Orbit',
        properties: ['openFile'], filters: [{ name: 'Orbit Engine', extensions: ['zip'] }] });
      if (selected.canceled) return null;
      const result = await manager.native.managed.install(selected.filePaths[0]); notify(); return result;
    });
    handle('engine-install-chromium', async () => {
      if (!manager.chromium.getManifest()) throw new Error('Проверенная сборка Chromium недоступна');
      const selected = await dialog.showOpenDialog(win, { title: 'Установить Chromium Orbit из ZIP',
        properties: ['openFile'], filters: [{ name: 'Chromium Orbit', extensions: ['zip'] }] });
      if (selected.canceled) return null;
      const result = await manager.chromium.install(selected.filePaths[0]); notify(); return result;
    });
    handle('reset-identity', id => {
      const profile = get(id);
      if (manager.running.has(id)) throw new Error('Сначала остановите профиль');
      store.put({ ...profile, identity: undefined }); notify();
    });
    const windowSizeFile = path.join(app.getPath('userData'), 'window-size.json');
    let width = 1320, height = 850;
    let maximized = false;
    if (!diagnosticMode) {
      try {
        const saved = JSON.parse(await fs.readFile(windowSizeFile, 'utf8'));
        if (Number.isSafeInteger(saved?.width) && Number.isSafeInteger(saved?.height) &&
            saved.width >= 390 && saved.height >= 680) {
          width = saved.width;
          height = saved.height;
          maximized = saved.maximized === true;
        }
      } catch { /* The first launch and invalid preferences use the default size. */ }
    }
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    win = new BrowserWindow({ show: !diagnosticMode, icon: path.join(__dirname, '../assets/meow.png'), width: Math.min(width, workArea.width), height: Math.min(height, workArea.height), minWidth: 390, minHeight: 680, backgroundColor: '#101216', title: 'MEOW Browser',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const publishWindowActivity = () => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('window-activity', win.isVisible() && win.isFocused() && !win.isMinimized());
      }
    };
    for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) {
      win.on(event, publishWindowActivity);
    }
    win.webContents.on('did-finish-load', publishWindowActivity);
    if (maximized) win.maximize();
    if (!diagnosticMode) win.on('close', event => {
      if (shutdown !== 'ready' && (shutdown === 'stopping' || manager.running.size)) {
        event.preventDefault();
        if (shutdown === 'idle') app.quit();
        return;
      }
      const { width, height } = win.getNormalBounds();
      try {
        writeFileSync(windowSizeFile + '.tmp', JSON.stringify({ width, height, maximized: win.isMaximized() }));
        renameSync(windowSizeFile + '.tmp', windowSizeFile);
      } catch (error) { console.warn('Could not save window size:', error.code); }
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.loadFile(uiFile).then(() => {
      if (diagnosticMode) return require('./verify-install.cjs').verifyInstall({ app, win, store, manager });
    }).catch(error => {
      if (shutdown !== 'idle' || win.isDestroyed()) return;
      dialog.showErrorBox('MEOW Browser', error.message);
      app.quit();
    });
  }).catch(error => { dialog.showErrorBox('MEOW Browser', error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (shutdown === 'ready' || !manager) return;
    event.preventDefault();
    if (shutdown === 'stopping') return;
    shutdown = 'stopping';
    manager.stopAll().then(() => {
      shutdown = 'ready';
      app.quit();
    }, error => {
      shutdown = 'idle';
      dialog.showErrorBox('MEOW Browser — завершение работы', error.message);
    });
  });
}
