const $ = selector => document.querySelector(selector);
let profiles = [], editing = null, viewFilter = 'all', pendingDelete = [], toastTimer, loadingProfiles = true, managedReady = false;
let trash = [];
let templates = [];
let templateAction;
let catalog = [];
let chromiumStatus = null;
let nativeReady = false;
const selectedTags = new Set();
let tagsByProfile = new Map();
let tagOptionKey;
let folders = [];
let folderOptionsKey;
let folderTabsKey;
let folderFilter = localStorage.getItem('orbit-active-folder');
function selectFolder(id) {
  folderFilter = id;
  if (id === null) localStorage.removeItem('orbit-active-folder');
  else localStorage.setItem('orbit-active-folder', id);
}
let pageIndex = 0;
let pageCriteria;
const pageSizeSelect = $('#page-size');
pageSizeSelect.value = localStorage.getItem('orbit-page-size') || '25';
if (!pageSizeSelect.value) pageSizeSelect.value = '25';
let editingFolder = null;
let movingProfiles = [];
let taggingProfiles = [];
const selectedProfiles = new Set();
function engineLabel(profile) {
  if (profile.engine === 'native') return profile.nativeRuntime === 'orbit-0.5.0' ? 'Orbit Engine' : 'Camoufox';
  return { chrome: 'Chrome', chromium: 'Orbit Chromium' }[profile.engine] || profile.engine;
}
const statusRank = { running: 0, starting: 1, stopping: 2, 'close-failed': 3, stopped: 4 };
const statusLabel = { running: 'В работе', starting: 'Открываем…', stopping: 'Закрываем…', 'close-failed': 'Ошибка закрытия', stopped: 'Не запущен' };
const columnWidths = { engine: 115, proxy: 135, location: 130, status: 95, created: 120, lastStarted: 150, folder: 125, notes: 150, tags: 130, tasks: 135 };
const technicalHiddenColumns = ['created', 'lastStarted', 'folder', 'notes', 'tags', 'tasks'];
const creationDate = new Intl.DateTimeFormat('ru', { day: '2-digit', month: '2-digit', year: 'numeric' });
const creationTime = new Intl.DateTimeFormat('ru', { dateStyle: 'long', timeStyle: 'medium' });
const columnChecks = Array.from(document.querySelectorAll('#columns-panel input[value]'));
const compactRows = $('#compact-rows');
compactRows.checked = localStorage.getItem('orbit-compact-rows') !== 'false';
$('#profile-table').toggleAttribute('data-compact', compactRows.checked);
compactRows.onchange = () => {
  $('#profile-table').toggleAttribute('data-compact', compactRows.checked);
  localStorage.setItem('orbit-compact-rows', String(compactRows.checked));
};
const technicalOrder = columnChecks.map(check => check.value);
const defaultVisibleColumns = ['notes', 'proxy', 'folder', 'tags', 'tasks'];
const defaultHiddenColumns = technicalOrder.filter(key => !defaultVisibleColumns.includes(key));
const defaultOrder = [...defaultVisibleColumns, ...defaultHiddenColumns];
const existingLayout = Object.keys(localStorage).some(key =>
  key.startsWith('orbit-hidden-columns') || key.startsWith('orbit-width-') ||
  key === 'orbit-column-order' || key === 'orbit-table-sort');
const savedOrder = (localStorage.getItem('orbit-column-order') || '').split(',');
let columnOrder = [...new Set([...savedOrder.filter(key => defaultOrder.includes(key)), ...(existingLayout ? technicalOrder : defaultOrder)])];
const sortButtons = Array.from(document.querySelectorAll('[data-sort]'));
const customWidths = new Map();
for (const button of sortButtons) {
  const key = button.dataset.sort;
  const width = Number(localStorage.getItem(`orbit-width-${key}`));
  if (width >= 80 && width <= 900) customWidths.set(key, width);
}
const previousVisibility = localStorage.getItem('orbit-hidden-columns-v2') ??
  `created,${localStorage.getItem('orbit-hidden-columns') || ''}`;
const savedVisibility = localStorage.getItem('orbit-hidden-columns-v3') ?? `folder,${previousVisibility}`;
const previousColumns = localStorage.getItem('orbit-hidden-columns-v4') ?? `notes,${savedVisibility}`;
const savedTagColumns = localStorage.getItem('orbit-hidden-columns-v5') ?? `tags,${previousColumns}`;
const initialVisibility = existingLayout ? `tasks,${savedTagColumns}` : defaultHiddenColumns.join(',');
const oldVisibility = localStorage.getItem('orbit-hidden-columns-v6') ?? initialVisibility;
const hiddenColumns = new Set((localStorage.getItem('orbit-hidden-columns-v7') ?? `lastStarted,${oldVisibility}`).split(',')
  .filter(key => Object.hasOwn(columnWidths, key)));
const tableCollator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
let [sortKey, sortDirection] = (localStorage.getItem('orbit-table-sort') || '').split(':');
if (!sortButtons.some(button => button.dataset.sort === sortKey) || hiddenColumns.has(sortKey) ||
    !['ascending', 'descending'].includes(sortDirection)) {
  sortKey = '';
}
const form = $('#profile-form');
const field = name => form.elements.namedItem(name);
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.classList.add('icon'); svg.setAttribute('aria-hidden','true');
  const use = document.createElementNS('http://www.w3.org/2000/svg','use');
  use.setAttribute('href', `../assets/icons.svg#${name}`); svg.append(use); return svg;
}
document.querySelectorAll('[data-icon]').forEach(el => el.replaceChildren(icon(el.dataset.icon)));
async function api(channel, payload) {
  const result = await window.orbit.call(channel, payload);
  if (!result.ok) throw Object.assign(new Error(result.error), {startPageLine: result.startPageLine});
  return result.data;
}
function toast(text, error = false) {
  $('#toast').replaceChildren(icon(error ? 'info' : 'check-circle'), document.createTextNode(text)); $('#toast').classList.toggle('error', error); $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6500);
}
const text = (tag, value, cls) => { const el = document.createElement(tag); el.textContent = value; if (cls) el.className = cls; return el; };
function action(label, title, callback, cls = 'icon-button', iconName) {
  const button = text('button', '', cls); button.title = title; button.setAttribute('aria-label', title);
  if (iconName) button.append(icon(iconName));
  if (label) button.append(text('span',label));
  button.onclick = async () => { button.disabled = true; try { await callback(); } catch (e) { toast(e.message, true); } finally { button.disabled = false; } };
  return button;
}
let reminderTimer;
function updateDueReminder() {
  clearTimeout(reminderTimer);
  let next;
  let nextFutureAt = Infinity;
  const now = Date.now();
  for (const profile of profiles) {
    for (const task of profile.tasks || []) {
      const at = Date.parse(task.dueAt);
      if (!task.done && at > now) nextFutureAt = Math.min(at, nextFutureAt);
      if (!task.done && Number.isFinite(at) && (!next || at < next.at)) next = {profile, task, at};
    }
  }
  const panel = $('#due-reminder');
  if (Number.isFinite(nextFutureAt)) {
    reminderTimer = setTimeout(() => {
      updateDueReminder();
      if ($('#task-filter').value) render();
    }, Math.min(nextFutureAt - now, 60000));
  }
  panel.hidden = !next || next.at > now;
  if (panel.hidden) return;
  panel.dataset.profileId = next.profile.id;
  panel.dataset.taskId = next.task.id;
  $('#due-task-name').textContent = next.task.title;
  $('#due-task-profile').textContent = next.profile.name + ' · ' + new Date(next.at).toLocaleString('ru-RU');
}
for (const [selector, operation] of [['#snooze-task', 'snooze'], ['#complete-due-task', 'complete']]) {
  $(selector).onclick = async () => {
    const panel = $('#due-reminder');
    const buttons = panel.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    try {
      await api('profile-task', {id:panel.dataset.profileId, taskId:panel.dataset.taskId, operation});
      await refresh();
    } catch (error) { toast(error.message, true); }
    finally { for (const button of buttons) button.disabled = false; }
  };
}
async function refresh() {
  try {
    const [result, entries] = await Promise.all([api('list'), api('proxy-catalog-list')]);
    profiles = result.profiles; catalog = entries;
    updateDueReminder();
    const taskDialog = $('#profile-tasks');
    if (taskDialog.open && taskDialog.dataset.profileId) {
      const current = profiles.find(p => p.id === taskDialog.dataset.profileId);
      if (current) {
        $('#tasks-title').textContent = `Задачи · ${current.name}`;
        renderTasks(current.tasks || []);
      } else taskDialog.close();
    }
    trash = result.trash;
    templates = result.templates;
    if ($('#trash-dialog').open) renderTrash();
    if ($('#templates-dialog').open) renderTemplates();
    folders = result.folders.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    if (folderFilter && !folders.some(folder => folder.id === folderFilter)) selectFolder(null);
    refreshTags();
    refreshFolders();
    if (result.appVersion) $('#app-version').textContent = result.appVersion;
  }
  catch(e) { toast(e.message, true); }
  finally { loadingProfiles = false; render(); }
}
let engineStatusRevision = 0;
let createAfterPreparation = false;
async function refreshEngine() {
  const revision = ++engineStatusRevision;
  try {
    const status = await api('engine-status');
    if (revision !== engineStatusRevision) return;
    nativeReady = Boolean(status.ready || status.installed || status.managed?.ready);
    chromiumStatus = status.chromium;
    const pending = chromiumStatus?.provisioning?.status === 'pending' && !chromiumStatus.ready;
    const failed = chromiumStatus?.provisioning?.status === 'failed' && !chromiumStatus.ready;
    $('#engine-preparation').hidden = !pending && !failed;
    $('#retry-preparation').hidden = !failed;
    $('#retry-preparation').disabled = false;
    $('#preparation-message').textContent = failed
      ? 'Не удалось подготовить встроенный Chromium. ' + (chromiumStatus.provisioning.reason || '')
      : 'Готовим встроенный Chromium для первого запуска…';
    $('#create').disabled = $('#create-empty').disabled = pending;
    $('#chromium-entry').hidden = !chromiumStatus?.available;
    $('#install-chromium').hidden = !chromiumStatus?.available || chromiumStatus.ready || pending;
    $('#chromium-status').hidden = !chromiumStatus?.available;
    const chromiumHint = chromiumStatus?.ready ? `Chromium · ${chromiumStatus.version}`
      : chromiumStatus?.provisioning?.status === 'failed' ? 'Архив движка не принят: замените engines/*.zip или установите вручную'
      : chromiumStatus?.localArchive ? `Движок из комплекта: установка… (${chromiumStatus.localArchive})`
      : 'Движок не установлен: положите orbit-chromium-*.zip в папку engines рядом с приложением';
    $('#chromium-status').textContent = chromiumHint;
    managedReady = Boolean(status.managed?.ready);
    $('#managed-status').textContent = managedReady ? `Собственная сборка · ${status.managed.version}` : status.managed?.available ? 'Собственная сборка готова к установке из ZIP' : 'Собственная сборка пока недоступна';
    $('#install-orbit').hidden = !status.managed?.available || managedReady;
    $('#engine-status').textContent = status.installed ? `${status.ready ? 'Готов' : 'Несовместимая сборка'} · ${status.version}` : status.installing ? 'Установка движка…' : 'По желанию · около 1,3 ГБ';
    $('#install-engine').hidden = status.installed;
    $('#install-engine').disabled = status.installing;
    $('#engine-indicator').classList.toggle('ready', Boolean(status.ready || managedReady || chromiumStatus?.ready));
    if (!pending && createAfterPreparation) {
      createAfterPreparation = false;
      if (!document.querySelector('dialog[open], :popover-open')) openEditor();
    }
  } catch(e) {
    if (revision !== engineStatusRevision) return;
    $('#engine-status').textContent = $('#preparation-message').textContent = e.message;
    $('#engine-preparation').hidden = $('#retry-preparation').hidden = false;
    $('#retry-preparation').disabled = false;
  }
}
function profileTagLabels(profile) {
  return (profile.tags || '').split(',').map(label => label.trim()).filter(Boolean);
}
function refreshTags() {
  const labels = new Map([['', 'Без тегов']]);
  tagsByProfile = new Map(profiles.map(profile => {
    const keys = new Set();
    for (const label of profileTagLabels(profile)) {
      const key = label.normalize().toLowerCase();
      keys.add(key);
      if (!labels.has(key) || label < labels.get(key)) labels.set(key, label);
    }
    return [profile.id, keys];
  }));
  for (const key of selectedTags) {
    if (!labels.has(key)) selectedTags.delete(key);
  }

  const options = Array.from(labels).sort(([a], [b]) => a.localeCompare(b, 'ru'));
  const optionKey = JSON.stringify(options);
  if (optionKey === tagOptionKey) return;
  tagOptionKey = optionKey;
  $('#active-tag-filters').replaceChildren(...options.map(([key, label]) => {
    const chip = text('button', label, 'active-tag');
    chip.dataset.tag = key;
    chip.setAttribute('aria-label', `Снять фильтр «${label}»`);
    chip.append(icon('x'));
    chip.onclick = () => {
      selectedTags.delete(key);
      render();
      ($('#active-tag-filters button:not([hidden])') || $('#tag-filter')).focus();
    };
    return chip;
  }));
  $('#tag-options').replaceChildren(...options.map(([key, label]) => {
    const option = text('label', '', 'tag-option');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = key;
    checkbox.onchange = () => {
      if (checkbox.checked) {
        if (key === '') selectedTags.clear();
        else selectedTags.delete('');
        selectedTags.add(key);
      } else {
        selectedTags.delete(key);
      }
      render();
    };
    option.append(checkbox, document.createTextNode(label));
    return option;
  }));
  $('#tag-search').hidden = options.length < 2;
  if ($('#tag-search').hidden) $('#tag-search').value = '';
  filterTagOptions();
}
function filterTagOptions() {
  const query = $('#tag-search').value.trim().toLowerCase();
  let matches = 0;
  for (const option of $('#tag-options').children) {
    option.hidden = !option.textContent.toLowerCase().includes(query);
    if (!option.hidden) matches++;
  }
  $('#tag-no-results').hidden = !query || matches > 0;
}
$('#tag-search').oninput = filterTagOptions;
$('#tag-filters').addEventListener('beforetoggle', event => {
  if (event.newState === 'open') {
    $('#tag-search').value = '';
    filterTagOptions();
  }
});
function refreshFolders() {
  const counts = new Map();
  for (const profile of profiles) {
    const id = profile.folderId || '';
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const entries = [{ id: null, name: 'Все папки' }, { id: '', name: 'Без папки' }, ...folders]
    .map(folder => ({ ...folder, count: folder.id === null ? profiles.length : counts.get(folder.id) || 0 }));
  const tabsKey = JSON.stringify(folders);
  if (tabsKey !== folderTabsKey) {
    folderTabsKey = tabsKey;
    const tabs = $('#folder-tabs');
    const focusedFolder = tabs.contains(document.activeElement) ? document.activeElement.dataset.folder : undefined;
    tabs.hidden = !folders.length;
    tabs.replaceChildren(...entries.map(folder => {
      const button = text('button', folder.name, 'quiet-button');
      button.title = folder.name;
      button.dataset.folder = folder.id ?? 'all';
      button.onclick = () => { selectFolder(folder.id); render(); };
      return button;
    }));
    if (focusedFolder !== undefined && !tabs.hidden) {
      const buttons = Array.from(tabs.children);
      (buttons.find(button => button.dataset.folder === focusedFolder) || buttons[0]).focus();
    }
  }
  const key = JSON.stringify(entries);
  if (key === folderOptionsKey) return;
  folderOptionsKey = key;
  $('#folder-search').hidden = folders.length < 2;
  if ($('#folder-search').hidden) $('#folder-search').value = '';
  $('#folder-options').replaceChildren(...entries.map(folder => {
    const row = text('div', '', 'folder-option');
    const select = action(folder.name, folder.name, () => {
      selectFolder(folder.id);
      $('#folder-filters').hidePopover();
      render();
      $('#folder-filter').focus();
    }, 'quiet-button');
    select.dataset.folder = folder.id ?? 'all';
    const count = text('span', String(folder.count), 'folder-count');
    count.setAttribute('aria-hidden', 'true');
    select.setAttribute('aria-description', `Профилей: ${folder.count}`);
    select.append(count);
    row.append(select);
    if (folder.id) row.append(action('', `Настроить папку ${folder.name}`, () => openFolderEditor(folder), 'icon-button', 'pencil-simple'));
    return row;
  }));
  filterFolderOptions();
}
function filterFolderOptions() {
  const query = $('#folder-search').value.trim().toLowerCase();
  const options = $('#folder-options').children;
  let found = false;
  for (const row of options) {
    row.hidden = !row.firstElementChild.title.toLowerCase().includes(query);
    if (!row.hidden) found = true;
  }
  $('#folder-no-results').hidden = found;
}
$('#folder-search').oninput = filterFolderOptions;
$('#folder-filters').addEventListener('beforetoggle', event => {
  if (event.newState === 'open') {
    $('#folder-search').value = '';
    filterFolderOptions();
  }
});
function setFolderOptions(select, id) {
  select.replaceChildren(new Option('Без папки', ''), ...folders.map(folder => new Option(folder.name, folder.id)));
  select.value = id || '';
  if (select.selectedIndex === -1) select.selectedIndex = 0;
}
function openFolderEditor(folder = null) {
  const editor = $('#folder-editor');
  const name = $('#folder-form').elements.namedItem('name');
  editingFolder = folder;
  $('#folder-editor-title').textContent = folder ? 'Настройки папки' : 'Новая папка';
  name.value = folder?.name || '';
  $('#folder-error').textContent = '';
  $('#remove-folder').hidden = $('#folder-remove-hint').hidden = !folder;
  $('#folder-filters').hidePopover();
  editor.showModal();
}
function renderSelection() {
  const rows = $('#rows').querySelectorAll('tr');
  for (const row of rows) {
    const selected = selectedProfiles.has(row.dataset.id);
    row.querySelector('[data-action=select]').checked = selected;
    row.toggleAttribute('data-selected', selected);
  }
  const count = selectedProfiles.size;
  const selectAll = $('#select-visible');
  selectAll.checked = count > 0 && count === rows.length;
  selectAll.indeterminate = count > 0 && count < rows.length;
  $('#selection-bar').hidden = !count;
  $('#selection-count').textContent = `Выбрано: ${count}`;
  $('#selection-move').disabled = !folders.length;
  const hasRunning = profiles.some(profile => selectedProfiles.has(profile.id) && profile.status !== 'stopped');
  $('#selection-proxy').disabled = hasRunning;
  $('#selection-proxy').title = hasRunning ? 'Сначала остановите выбранные профили' : 'Назначить прокси';
  $('#selection-trash').disabled = hasRunning;
  $('#selection-trash').title = hasRunning ? 'Сначала остановите выбранные профили' : 'В корзину';
}
function askTrash(ids) {
  pendingDelete = ids;
  $('#confirm-title').textContent = ids.length === 1 ? 'Переместить профиль в корзину?' : `В корзину · профилей: ${ids.length}?`;
  $('#confirm-dialog').showModal();
}
function renderTrash() {
  const formatter = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
  const query = $('#trash-search').value.trim().toLowerCase();
  const rows = trash.filter(profile => profile.name.toLowerCase().startsWith(query));
  $('#trash-search-wrap').hidden = !trash.length;
  $('#trash-empty').hidden = rows.length > 0;
  $('#trash-empty').textContent = trash.length ? 'Профили не найдены' : 'Корзина пуста';
  $('#trash-actions').hidden = Boolean(query) || trash.length < 2;
  $('#trash-list').replaceChildren(...rows.reverse().map(profile => {
    const row = text('li', '', 'trash-list-row');
    const details = document.createElement('div');
    details.append(text('strong', profile.name), text('small', formatter.format(new Date(profile.deletedAt)), 'sub'));
    const restore = action('Восстановить', `Восстановить ${profile.name}`, async () => {
      await api('restore', profile.id);
      await refresh();
      $('#close-trash').focus();
      toast('Профиль восстановлен');
    }, 'secondary');
    row.append(details, restore);
    return row;
  }));
}
function renderTemplates() {
  const query = $('#template-search').value.trim().toLowerCase();
  const rows = templates.filter(template => [template.name, template.tags, template.folderName]
    .some(value => value?.toLowerCase().includes(query)))
    .sort((a, b) => tableCollator.compare(a.name, b.name));
  $('#template-search-wrap').hidden = !templates.length;
  $('#templates-empty').hidden = rows.length > 0;
  $('#templates-empty').textContent = templates.length ? 'Шаблоны не найдены' : 'Сохраните настройки через меню «⋯» в строке профиля.';
  $('#templates-list').replaceChildren(...rows.map(template => {
    const row = text('li', '', 'trash-list-row');
    const details = text('div', '', 'template-details');
    const summary = [engineLabel(template), template.folderName, template.tags].filter(Boolean).join(' · ');
    details.append(text('strong', template.name), text('small', summary, 'sub'));
    const actions = text('div', '', 'template-actions');
    actions.append(
      action('Создать профиль', `Создать профиль из шаблона ${template.name}`,
        () => openTemplateForm('instantiate', template), 'secondary'),
      action('', `Настройки шаблона ${template.name}`,
        () => openTemplateForm('rename', template), 'icon-button', 'pencil-simple')
    );
    row.append(details, actions);
    return row;
  }));
}
function openTemplateForm(mode, item) {
  const instantiate = mode === 'instantiate';
  templateAction = { mode, id: item.id };
  $('#template-form-title').textContent = {
    instantiate: 'Новый профиль из шаблона', rename: 'Настройки шаблона', save: 'Сохранить как шаблон'
  }[mode];
  $('#template-name-label').textContent = instantiate ? 'Название профиля' : 'Название шаблона';
  $('#submit-template').textContent = instantiate ? 'Создать профиль' : 'Сохранить';
  $('#remove-template').hidden = mode !== 'rename';
  $('#template-error').hidden = true;
  const name = $('#template-form').elements.namedItem('name');
  name.value = instantiate ? item.profileName : item.name;
  $('#template-form-dialog').showModal();
  name.select();
}
function openMove(ids, folderId) {
  movingProfiles = ids;
  const select = moveForm.elements.namedItem('folderId');
  setFolderOptions(select, folderId);
  if (ids.length > 1) select.selectedIndex = -1;
  $('#move-profile-title').textContent = ids.length === 1 ? 'Переместить профиль' : `Переместить профили (${ids.length})`;
  $('#move-error').textContent = '';
  moveEditor.showModal();
}
function sortProfiles(rows, folderNames) {
  if (!sortKey) return;
  const sortValue = {
    name: p => p.name,
    engine: engineLabel,
    proxy: p => p.proxy && proxyEndpoint(p.proxy),
    location: p => `${(p.effectiveLocation || p).locale} ${(p.effectiveLocation || p).timezone}`,
    status: p => statusRank[p.status],
    created: p => Date.parse(p.createdAt) || 0,
    lastStarted: p => p.lastStartedAt,
    folder: p => folderNames.get(p.folderId),
    notes: p => p.notes?.trim(),
    tags: p => p.tags,
    tasks: p => nextProfileTask(p)?.dueAt,
  }[sortKey];
  const direction = sortDirection === 'ascending' ? 1 : -1;
  rows.sort((a, b) => {
    const order = tableCollator.compare(sortValue(a) ?? '', sortValue(b) ?? '');
    return direction * order || tableCollator.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
}
function updateTableControls() {
  const table = $('#profile-table');
  let minimumWidth = technicalHiddenColumns.reduce((width, key) => width + columnWidths[key], 805);
  for (const check of columnChecks) {
    const hidden = hiddenColumns.has(check.value);
    check.checked = !hidden;
    table.querySelector(`th[data-column="${check.value}"]`).hidden = hidden;
    if (hidden) minimumWidth -= columnWidths[check.value];
  }
  for (const button of sortButtons) {
    const key = button.dataset.sort;
    const width = customWidths.get(key);
    button.closest('th').style.width = width ? `${width}px` : '';
    if (width && !hiddenColumns.has(key)) minimumWidth += width - (columnWidths[key] || 190);
  }
  table.toggleAttribute('data-sized', customWidths.size > 0);
  table.style.setProperty('--profile-table-min', `${minimumWidth}px`);
  const customized = customWidths.size || hiddenColumns.size !== defaultHiddenColumns.length ||
    defaultHiddenColumns.some(key => !hiddenColumns.has(key)) || columnOrder.join() !== defaultOrder.join();
  $('#reset-columns').disabled = !customized;
  $('#columns-menu').classList.toggle('selected', customized);
  for (const button of sortButtons) {
    const column = button.closest('th');
    if (button.dataset.sort === sortKey) column.setAttribute('aria-sort', sortDirection);
    else column.removeAttribute('aria-sort');
  }
}
function render() {
  const activeRow = document.activeElement?.closest('tr');
  const focusKey = activeRow ? {id:activeRow.dataset.id,action:document.activeElement.dataset.action} : null;
  $('#tag-filter').disabled = !profiles.length;
  $('#tag-filter').classList.toggle('selected', selectedTags.size > 0);
  $('#tag-count').textContent = selectedTags.size || '';
  $('#clear-tags').disabled = !selectedTags.size;
  $('#active-tag-filters').hidden = !selectedTags.size;
  for (const chip of $('#active-tag-filters').children) chip.hidden = !selectedTags.has(chip.dataset.tag);
  $('#tag-options').querySelectorAll('input').forEach(input => { input.checked = selectedTags.has(input.value); });
  const folderLabel = folders.find(folder => folder.id === folderFilter)?.name ??
    (folderFilter === '' ? 'Без папки' : 'Все папки');
  $('#folder-label').textContent = folderLabel;
  $('#folder-filter').title = folderLabel;
  $('#folder-filter').classList.toggle('selected', folderFilter !== null);
  $('#folder-options').querySelectorAll('[data-folder]').forEach(button => {
    button.setAttribute('aria-current', String(button.dataset.folder === (folderFilter ?? 'all')));
  });
  for (const button of $('#folder-tabs').children) {
    const selected = button.dataset.folder === (folderFilter ?? 'all');
    if (selected && button.getAttribute('aria-pressed') !== 'true') {
      const tabs = button.parentElement;
      if (button.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = button.offsetLeft;
      else if (button.offsetLeft + button.offsetWidth > tabs.scrollLeft + tabs.clientWidth)
        tabs.scrollLeft = button.offsetLeft + button.offsetWidth - tabs.clientWidth;
    }
    button.setAttribute('aria-pressed', String(selected));
  }
  const query = $('#search').value.trim().toLowerCase();
  const taskFilter = $('#task-filter').value;
  $('#task-filter').hidden = !taskFilter && !profiles.some(p => p.tasks?.length);
  const now = Date.now();
  const scopedProfiles = profiles.filter(p => {
    if (taskFilter) {
      const tasks = p.tasks || [];
      if (taskFilter.startsWith('task:') && !tasks.some(task => !task.done && `task:${task.id}` === taskFilter)) return false;
      if (taskFilter === 'none' && tasks.length) return false;
      if (taskFilter === 'done' && !tasks.some(task => task.done)) return false;
      if (taskFilter === 'due' && !tasks.some(task => !task.done && Date.parse(task.dueAt) <= now)) return false;
      if (taskFilter === 'upcoming' && !tasks.some(task => !task.done && Date.parse(task.dueAt) > now)) return false;
    }
    if (folderFilter !== null && (p.folderId || '') !== folderFilter) return false;
    const tags = tagsByProfile.get(p.id);
    for (const key of selectedTags) {
      if (key === '' ? tags.size > 0 : !tags.has(key)) return false;
    }
    return `${p.name} ${p.tags || ''} ${p.proxy ? proxyEndpoint(p.proxy) : ''} ${p.notes || ''} ${p.id}`.toLowerCase().includes(query);
  });
  const groups = {
    all: scopedProfiles,
    running: scopedProfiles.filter(p => p.status !== 'stopped'),
    stopped: scopedProfiles.filter(p => p.status === 'stopped'),
    proxy: scopedProfiles.filter(p => p.proxy)
  };
  for (const tab of document.querySelectorAll('[data-filter]')) {
    tab.querySelector('b').textContent = groups[tab.dataset.filter].length;
  }
  const matches = groups[viewFilter];
  const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));
  sortProfiles(matches, folderNames);
  const criteria = JSON.stringify([query, folderFilter, viewFilter, taskFilter, [...selectedTags].sort(), sortKey, sortDirection]);
  if (criteria !== pageCriteria) pageIndex = 0;
  pageCriteria = criteria;
  const pageSize = Number(pageSizeSelect.value);
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  pageIndex = Math.min(pageIndex, lastPage);
  const start = pageIndex * pageSize;
  const shown = matches.slice(start, start + pageSize);
  $('#reset-profile-filters').hidden = !shown.length || !(query || taskFilter || selectedTags.size || folderFilter !== null || viewFilter !== 'all');
  $('#profile-pages').hidden = matches.length <= 10;
  $('#page-range').textContent = shown.length ? `${start + 1}–${start + shown.length} из ${matches.length}` : '';
  $('#prev-page').disabled = pageIndex === 0;
  $('#next-page').disabled = pageIndex === lastPage;
  const pageNumber = $('#page-number');
  pageNumber.hidden = lastPage === 0;
  if (pageNumber.options.length !== lastPage + 1) {
    pageNumber.replaceChildren(...Array.from({length: lastPage + 1}, (_, index) =>
      new Option(String(index + 1), String(index))));
  }
  pageNumber.selectedIndex = pageIndex;
  updateTableControls();
  const visibleIds = new Set(shown.map(profile => profile.id));
  for (const id of selectedProfiles) {
    if (!visibleIds.has(id)) selectedProfiles.delete(id);
  }
  $('#rows').replaceChildren(); $('#empty').hidden = loadingProfiles || shown.length > 0;
  $('#loading').hidden = !loadingProfiles; $('#profile-table').hidden = !shown.length;
  const filteredEmpty = !shown.length && profiles.length > 0 && (query || taskFilter || selectedTags.size || viewFilter !== 'all');
  const emptyFolder = !shown.length && folderFilter !== null;
  $('#empty h2').textContent = filteredEmpty ? 'Профили не найдены' : emptyFolder ? 'В этой папке пока нет профилей' : 'Профилей пока нет';
  $('#create-empty').hidden = Boolean(filteredEmpty);
  $('#clear-filters').hidden = !filteredEmpty && !emptyFolder;
  for (const p of shown) {
    const row = document.createElement('tr'); row.dataset.id = p.id;
    const nameCell = text('td', '', 'profile-name');
    const profileCheck = text('div', '', 'profile-check');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.action = 'select';
    checkbox.setAttribute('aria-label', `Выбрать профиль ${p.name}`);
    checkbox.onchange = () => {
      if (checkbox.checked) selectedProfiles.add(p.id);
      else selectedProfiles.delete(p.id);
      renderSelection();
    };
    const nameDetails = document.createElement('div');
    const name = text('strong', p.name);
    name.title = p.name;
    const nameLine = text('div', '', 'profile-title');
    if (p.status === 'stopped') {
      const editName = document.createElement('button');
      editName.className = 'profile-edit-name';
      editName.title = `Изменить профиль «${p.name}»`;
      editName.onclick = () => openEditor(p);
      editName.append(name);
      nameLine.append(editName);
    } else {
      nameLine.append(name);
    }
    if (hiddenColumns.has('status') && p.status !== 'stopped') {
      nameLine.append(text('small', statusLabel[p.status], 'profile-activity'));
    }
    if (p.notes?.trim()) {
      const note = text('div', p.notes, 'profile-note');
      note.id = `note-${p.id}`;
      note.setAttribute('popover', 'auto');
      const showNote = text('button', '', 'icon-button note-button');
      showNote.title = `Заметка профиля «${p.name}»`;
      showNote.setAttribute('aria-label', showNote.title);
      showNote.append(icon('info'));
      showNote.popoverTargetElement = note;
      nameLine.append(showNote, note);
    }
    nameDetails.append(nameLine);
    const folderName = folderNames.get(p.folderId);
    const folder = folderFilter === null && hiddenColumns.has('folder') && folderName;
    const tags = profileTagLabels(p);
    const tagsCell = text('td', '');
    const separateTags = !hiddenColumns.has('tags');
    if (folder && separateTags) {
      const folderLabel = text('span', folder, 'sub');
      folderLabel.title = folder;
      nameDetails.append(folderLabel);
    }
    if ((!separateTags && folder) || tags.length) {
      const subtitle = text('div', '', 'profile-metadata');
      subtitle.title = [!separateTags && folder, tags.join(', ')].filter(Boolean).join(' · ');
      if (!separateTags && folder) subtitle.append(text('span', folder, 'profile-folder'));
      for (const tag of tags.slice(0, 2)) subtitle.append(text('span', tag, 'profile-tag'));
      if (tags.length > 2) {
        const more = text('span', `+${tags.length - 2}`, 'profile-more-tags');
        more.setAttribute('aria-label', tags.slice(2).join(', '));
        subtitle.append(more);
      }
      (separateTags ? tagsCell : nameDetails).append(subtitle);
    }
    if (separateTags && !tags.length) tagsCell.append(text('span', '—', 'sub'));
    profileCheck.append(checkbox, nameDetails);
    nameCell.append(profileCheck);
    const engine = text('td', engineLabel(p));
    const status = document.createElement('td'); status.append(text('span', statusLabel[p.status], `status ${p.status}`));
    const proxy = document.createElement('td'), connection=text('span','','connection-label');
    const address = p.proxy ? proxyEndpoint(p.proxy) : 'Без прокси';
    connection.title = address;
    connection.append(text('span', address, 'connection-host'));
    proxy.append(connection);
    if (p.proxy) proxy.append(text('span', `${p.proxy.protocol.toUpperCase()}${p.proxy.username ? ' · Авторизация' : ''}`, 'sub'));
    const env = document.createElement('td');
    const location = p.effectiveLocation;
    env.append(text('span', location?.locale || p.locale), text('span', location?.timezone || p.timezone, 'sub'));
    if (['native', 'chromium'].includes(p.engine) && p.proxy && p.autoGeo !== false) env.title = 'Язык и часовой пояс подбираются по прокси';
    const timestamp = Date.parse(p.createdAt);
    const created = text('td', Number.isFinite(timestamp) ? creationDate.format(timestamp) : '—');
    if (Number.isFinite(timestamp)) created.title = creationTime.format(timestamp);
    const startedAt = Date.parse(p.lastStartedAt);
    const lastStarted = text('td', Number.isFinite(startedAt) ? creationTime.format(startedAt) : '—');
    const folderCell = text('td', '');
    const folderText = text(folders.length ? 'button' : 'span', folderName || 'Без папки', 'sub');
    folderText.title = folderText.textContent;
    if (folders.length) {
      folderText.classList.add('cell-editor');
      folderText.setAttribute('aria-label', `Изменить папку профиля «${p.name}» · ${folderText.textContent}`);
      folderText.onclick = () => openMove([p.id], p.folderId);
    }
    folderCell.append(folderText);
    const notesCell = text('td', '');
    const noteAction = p.notes?.trim() ? 'Изменить заметку' : 'Добавить заметку';
    const notesPreview = text('button', p.notes?.trim() || 'Добавить', 'sub notes-preview cell-editor');
    notesPreview.classList.toggle('empty-cell-action', !p.notes?.trim());
    notesPreview.title = p.notes || noteAction;
    notesPreview.setAttribute('aria-label', `${noteAction} · ${p.name}`);
    notesPreview.onclick = () => openProfileNotes(p);
    notesCell.append(notesPreview);
    const tasksCell = text('td', '');
    const nextTask = nextProfileTask(p);
    const taskButton = text('button', nextTask?.title || (p.tasks?.length ? 'Все выполнены' : 'Добавить'), 'sub cell-editor');
    taskButton.classList.toggle('empty-cell-action', !p.tasks?.length);
    taskButton.title = nextTask ? nextTask.title + ' · ' + new Date(nextTask.dueAt).toLocaleString('ru-RU') : 'Задачи профиля';
    taskButton.setAttribute('aria-label', `Задачи · ${p.name} · ${taskButton.textContent}`);
    taskButton.onclick = () => openProfileTasks(p);
    tasksCell.append(taskButton);
    const cells = {engine, proxy, location: env, status, created, lastStarted, folder: folderCell, notes: notesCell, tags: tagsCell, tasks: tasksCell};
    for (const [key, cell] of Object.entries(cells)) {
      cell.dataset.column = key;
      cell.hidden = hiddenColumns.has(key);
    }
    const controls = document.createElement('td'), buttons = text('div', '', 'actions');
    const busy = p.status === 'starting' || p.status === 'stopping';
    const stopped = p.status === 'stopped';
    const launchButton = action(stopped ? 'Запустить' : busy ? statusLabel[p.status] : 'Стоп',
      stopped ? 'Запустить профиль' : busy ? statusLabel[p.status] : 'Остановить профиль',
      async () => {
        const result = await api(stopped ? 'launch' : 'stop', p.id);
        if (result?.needsCanvasMigration) { askCanvasMigration(p); return; }
        if (result?.warning) toast(result.warning, true);
      }, stopped ? 'launch' : 'stop',
      stopped ? 'play' : busy ? 'arrows-clockwise' : 'stop');
    launchButton.dataset.action = stopped ? 'launch' : 'stop';
    buttons.append(launchButton);
    launchButton.disabled = busy;
    const edit = action('', 'Изменить профиль', () => openEditor(p),'icon-button row-tool','pencil-simple'); edit.dataset.action='edit'; edit.disabled = p.status !== 'stopped'; buttons.append(edit);
    const menu=text('div','','row-menu');menu.id=`menu-${p.id}`;menu.setAttribute('popover','auto');
    menu.append(action('Переименовать', 'Переименовать профиль', () => {
      menu.hidePopover();
      const dialog = $('#rename-profile');
      dialog.dataset.profileId = p.id;
      const name = $('#rename-form').elements.namedItem('name');
      name.value = p.name;
      $('#rename-error').textContent = '';
      dialog.showModal();
      name.select();
    }, '', 'pencil-simple'));
    if (p.engine === 'native') {
      menu.append(action('Создать копию в Chromium', 'Скопировать профиль в Orbit Chromium с новым отпечатком', async () => {
        menu.hidePopover();
        try {
          const created = await api('profile-migrate-engine', p.id);
          toast('Создан профиль ' + created.name);
          await refresh();
        } catch (error) { toast(error.message, true); }
      }, '', 'copy-simple'));
    }
    menu.append(action('Проверить отпечаток', 'Проверить отпечаток профиля', async () => {
      menu.hidePopover();
      if (!['chromium', 'native'].includes(p.engine)) { toast('Проверка доступна для Orbit Chromium и Orbit Engine'); return; }
      if (p.status !== 'stopped') { toast('Сначала остановите профиль'); return; }
      const dialog = $('#check-dialog');
      $('#check-subtitle').textContent = p.name + ' · профиль запускается на время проверки и затем закрывается';
      $('#check-table').tBodies[0].replaceChildren();
      $('#check-summary').textContent = 'Проверка выполняется…';
      dialog.showModal();
      try {
        const result = await api('profile-check', p.id);
        const tbody = $('#check-table').tBodies[0];
        tbody.replaceChildren(...result.rows.map(item => {
          const tr = document.createElement('tr');
          tr.append(text('td', item.name), text('td', item.expected === null ? '—' : String(item.expected)),
            text('td', item.actual === null ? '—' : String(item.actual)),
            text('td', item.note ? 'Ограничено системой' : item.ok ? 'Совпадает' : 'Не совпадает'));
          tr.dataset.ok = String(item.ok);
          return tr;
        }));
        const clampedNote = result.summary.clamped
          ? ' Ограничено системой: ' + result.summary.clamped + ' (в системе меньше устройств, чем заявлено).' : '';
        $('#check-summary').textContent = (result.summary.passed
          ? 'Все ' + result.summary.total + ' параметров совпадают с профилем'
          : 'Не совпало параметров: ' + result.summary.failed + ' из ' + result.summary.total) + clampedNote;
      } catch (error) {
        $('#check-summary').textContent = 'Проверка не удалась: ' + error.message;
      }
    }, 'profile-check', 'check-circle'));
    menu.append(action('История', 'История профиля', async () => {
      menu.hidePopover();
      const history = await api('profile-history', p.id);
      $('#history-title').textContent = `История · ${p.name}`;
      $('#history-created').textContent = history.createdAt ? `Создан ${creationTime.format(new Date(history.createdAt))}` : '';
      const events = [...history.closes.map(at => ({at, label:'Закрыт'})), ...history.launches.map(at => ({at, label:'Запущен'}))];
      events.sort((a, b) => b.at.localeCompare(a.at));
      $('#history-empty').hidden = events.length > 0;
      $('#history-list').replaceChildren(...events.map(event => text('li', `${event.label} · ${creationTime.format(new Date(event.at))}`)));
      $('#profile-history').showModal();
    }));
    menu.append(action('Задачи', 'Задачи профиля', () => {
      menu.hidePopover();
      openProfileTasks(p);
    }));
    menu.append(action(noteAction, noteAction, () => {
      menu.hidePopover();
      openProfileNotes(p);
    }, '', 'pencil-simple'));
    menu.append(action('Клонировать профиль', 'Клонировать профиль', async () => {
      menu.hidePopover();
      await api('clone', p.id);
      await refresh();
      toast('Копия профиля создана');
    }, '', 'copy'));
    menu.append(action('Скопировать ID', 'Скопировать ID профиля', async () => {
      menu.hidePopover();
      await navigator.clipboard.writeText(p.id);
      toast('ID профиля скопирован');
    }, '', 'copy'));
    menu.append(action('Сохранить как шаблон', 'Сохранить как шаблон', () => {
      menu.hidePopover();
      openTemplateForm('save', p);
    }, '', 'squares-four'));
    if (folders.length) menu.append(action('Переместить в папку', 'Переместить в папку', () => {
      menu.hidePopover();
      openMove([p.id], p.folderId);
    }, '', 'folder-open'));
    if(p.proxy)menu.append(action('Проверить прокси','Проверить прокси',async()=>{menu.hidePopover();toast('Проверяем соединение через прокси…');const result=await api('check-proxy',p.id);toast(`Прокси работает · IP ${result.ip} · ${result.latency} мс`);},'','plugs-connected'));
    const remove = action('В корзину', 'Переместить профиль в корзину', () => {
      menu.hidePopover();
      askTrash([p.id]);
    }, 'danger-text', 'trash-simple');
    remove.disabled = p.status !== 'stopped'; menu.append(remove);
    const more=text('button','','icon-button row-tool');more.setAttribute('aria-label','Действия профиля');more.title='Действия профиля';more.append(icon('dots-three'));more.popoverTargetElement=menu;buttons.append(more);
    controls.append(buttons,menu); row.append(nameCell, ...columnOrder.map(key => cells[key]), controls); $('#rows').append(row);
  }
  renderSelection();
  if (focusKey?.action) document.querySelector(`tr[data-id="${CSS.escape(focusKey.id)}"] [data-action="${CSS.escape(focusKey.action)}"]`)?.focus();
}
function selectTab(name) {
  document.querySelectorAll('[data-tab]').forEach(el => { const selected=el.dataset.tab === name; el.classList.toggle('selected', selected); el.setAttribute('aria-selected',String(selected)); el.setAttribute('aria-controls',`panel-${el.dataset.tab}`); el.tabIndex=selected ? 0 : -1; });
  document.querySelectorAll('[data-panel]').forEach(el => { el.hidden = el.dataset.panel !== name; el.id=`panel-${el.dataset.panel}`; el.setAttribute('role','tabpanel'); });
}
function updateProxy() {
  const enabled = field('proxyEnabled').checked && !field('catalogProxyId').value;
  $('#proxy-fields').classList.toggle('disabled', !enabled);
  for (const name of ['protocol', 'host', 'port', 'username', 'password']) field(name).disabled = !enabled;
  field('host').required = enabled; field('port').required = enabled;
}
function updateEngine() {
  const native = field('engine').value === 'native';
  const chromium = field('engine').value === 'chromium';
  $('#native-settings').hidden = !native; $('#chrome-hint').hidden = native || chromium;
  $('#auto-geo-setting').hidden = !native && !chromium;
  // Orbit Engine disables WebRTC at the engine level, so the mode only applies
  // to Chrome and Orbit Chromium.
  $('#webrtc-setting').hidden = native;
  field('webrtc').disabled = native;
  const usesProxyPosition = native || (chromium && chromiumStatus?.capabilities?.geolocation &&
    (!editing || editing.chromiumRuntime === chromiumStatus.id));
  $('#auto-geo-label').textContent = usesProxyPosition ?
    'Подбирать язык, часовой пояс и примерное местоположение по прокси' :
    'Подбирать язык и часовой пояс по прокси';
  $('#chromium-settings').hidden = !chromium;
  const device = chromium && field('chromium-device').checked;
  $('#chromium-device-values').hidden = !device;
  field('chromium-cpu').disabled = field('chromium-memory').disabled = !device;
  field('chromium-device').disabled = !chromiumStatus?.capabilities?.device && !editing?.chromiumDevice;
  const screen = chromium && field('chromium-screen').checked;
  $('#chromium-screen-values').hidden = !screen;
  for (const name of ['chromium-screen-width', 'chromium-screen-height', 'chromium-screen-depth',
    'chromium-webgl-vendor', 'chromium-webgl-renderer', 'chromium-screen-scale']) field(name).disabled = !screen;
  for (const name of ['chromium-screen-width', 'chromium-screen-height']) field(name).required = screen;
  field('chromium-screen').disabled = !chromiumStatus?.capabilities?.screen && !editing?.chromiumScreen;
  field('chromium-user-agent').disabled = !chromium;
  const managed = native && field('nativeRuntime').value === 'orbit-0.5.0';
  $('#native-noise').hidden = !managed;
  for (const key of ['canvas', 'geometry', 'webgl', 'audio']) field(`noise-${key}`).disabled = !managed;
  if (managed && field('noise-canvas').checked) field('canvas').value = 'native';
  updateMedia();
}
function updateMedia() {
  const manual = field('engine').value === 'native' && field('mediaMode').value === 'manual';
  $('#media-counts').hidden = !manual;
  for (const name of ['mediaMicrophones', 'mediaCameras', 'mediaSpeakers']) field(name).disabled = !manual;
}
let editorRevision = 0;
function openEditor(p = null) {
  if (!p && $('#create').disabled) {
    createAfterPreparation = true;
    return;
  }
  createAfterPreparation = false;
  editorRevision++;
  editing = p; form.reset(); $('#form-error').textContent = '';
  field('engine').querySelector('[value=chromium]').hidden = !chromiumStatus?.ready && p?.engine !== 'chromium';
  field('chromium-device').checked = Boolean(p?.chromiumDevice);
  field('chromium-cpu').value = p?.chromiumDevice?.hardwareConcurrency ?? 8;
  field('chromium-memory').value = p?.chromiumDevice?.deviceMemoryGb ?? 8;
  const screen = p?.chromiumScreen;
  field('engine').value = p?.engine || (chromiumStatus?.ready ? 'chromium' : nativeReady ? 'native' : 'chrome');
  field('chromium-screen').checked = Boolean(screen);
  field('chromium-webgl-max-texture').value = p?.chromiumWebglLimits?.maxTextureSize ? String(p.chromiumWebglLimits.maxTextureSize) : '';
  field('chromium-webgl-max-renderbuffer').value = p?.chromiumWebglLimits?.maxRenderbufferSize ? String(p.chromiumWebglLimits.maxRenderbufferSize) : '';
  field('chromium-webgl-max-cube').value = p?.chromiumWebglLimits?.maxCubeMapTextureSize ? String(p.chromiumWebglLimits.maxCubeMapTextureSize) : '';
  field('chromium-user-agent').value = p?.chromiumUserAgent || '';
  field('chromium-fonts').value = (p?.chromiumFonts || []).join('\n');
  field('chromium-args').value = (p?.chromiumArgs || []).join('\n');
  field('chromium-extensions').value = (p?.chromiumExtensions || []).join('\n');
  for (const key of ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'cache', 'history']) {
    field('storage-' + key).checked = p?.storagePolicy?.[key] === 'clear';
  }
  for (const [name, key] of [['chromium-media-audioinput', 'audioinput'], ['chromium-media-audiooutput', 'audiooutput'], ['chromium-media-videoinput', 'videoinput']]) {
    const value = p?.chromiumMedia?.[key];
    field(name).value = value === undefined || value === null ? '' : String(value);
    field(name).disabled = !chromiumStatus?.capabilities?.media && !p?.chromiumMedia;
  }
  field('chromium-fonts').disabled = !chromiumStatus?.capabilities?.fonts && !p?.chromiumFonts;
  field('chromium-screen-width').value = screen?.width ?? 1920;
  field('chromium-screen-height').value = screen?.height ?? 1080;
  field('chromium-screen-depth').value = String(screen?.colorDepth ?? 24);
  field('chromium-screen-scale').value = String(screen?.scale ?? 1);
  field('chromium-webgl-vendor').value = screen?.webglVendor ?? 'Google Inc. (NVIDIA)';
  field('chromium-webgl-renderer').value = screen?.webglRenderer ??
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)';
  for (const key of ['canvas', 'geometry', 'webgl', 'audio']) field(`chromium-${key}`).checked = !p || Boolean(p.nativeNoise?.[key]);
  $('#chromium-identity-info').textContent = p?.engine === 'chromium' && p.fingerprint ?
    `Отпечаток ${p.fingerprint.hash} · Chromium ${p.fingerprint.engineVersion}` : '';
  field('catalogProxyId').replaceChildren(new Option('Ввести вручную', ''),
    ...catalog.map(item => new Option(proxyLabel(item), item.id)));
  form.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  $('#reset-identity').textContent = 'Создать новый отпечаток…';
  $('#reset-identity').onclick = askResetIdentity;
  $('#editor-title').textContent = p ? 'Настройки профиля' : 'Новый профиль';
  $('#save').textContent = p ? 'Сохранить' : 'Создать профиль';
  for (const name of ['name', 'tags', 'notes']) field(name).value = p?.[name] || '';
  setFolderOptions(field('folderId'), p ? p.folderId : folderFilter);
  field('folderId').closest('label').hidden = !folders.length;
  const startPages = [p?.startUrl, ...(p?.extraStartUrls || [])].filter(Boolean);
  field('startUrl').value = startPages.length === 1 && startPages[0] === 'about:blank' ? '' : startPages.join('\n');
  const localeSelect = field('locale');
  localeSelect.querySelector('[data-saved-locale]')?.remove();
  const locale = p?.locale || 'ru-RU';
  if (!Array.from(localeSelect.options).some(option => option.value === locale)) {
    const option = new Option(locale, locale);
    option.dataset.savedLocale = '';
    localeSelect.add(option);
  }
  localeSelect.value = locale;
  field('timezone').value = p?.timezone || 'Europe/Moscow';
  const defaultEngine = chromiumStatus?.ready ? 'chromium' : nativeReady ? 'native' : 'chrome';
  field('engine').value = p?.engine || defaultEngine; field('engine').disabled = Boolean(p);
  field('webrtc').value = p?.webrtc === 'real' ? 'real' : 'proxy';
  field('nativeRuntime').value = p?.nativeRuntime || (!p && managedReady ? 'orbit-0.5.0' : 'official');
  field('nativeRuntime').disabled = Boolean(p);
  for (const key of ['canvas', 'geometry', 'webgl', 'audio']) field(`noise-${key}`).checked = p ? Boolean(p.nativeNoise?.[key]) : managedReady;
  field('canvas').value = p?.canvas || 'native'; field('autoGeo').checked = p?.autoGeo !== false;
  field('mediaMode').value = p?.media?.mode || 'generated';
  for (const [name, key] of [['mediaMicrophones', 'microphones'], ['mediaCameras', 'cameras'], ['mediaSpeakers', 'speakers']]) field(name).value = p?.media?.[key] ?? 1;
  const fp = p?.fingerprint;
  $('#fingerprint-info').replaceChildren();
  if (fp) {
    for (const line of [`Отпечаток: ${fp.hash}`, `Экран: ${fp.width} × ${fp.height} · Потоки CPU: ${fp.cores}`, `GPU: ${fp.gpu || 'не указан'}`, `Браузер: ${fp.userAgent}`, `Движок: ${fp.engineVersion}`, `Canvas: ${fp.canvas === 'native' ? 'нативная отрисовка' : 'защищённое чтение'}`, `Сборка: ${fp.nativeRuntime || 'official'} · Нативные преобразования: ${Object.entries(fp.nativeNoise || {}).filter(([, enabled]) => enabled).map(([name]) => name).join(', ') || 'выключены'} · WebRTC: отключён`]) $('#fingerprint-info').append(text('div', line));
    const mode = fp.media?.mode || 'generated';
    $('#fingerprint-info').append(text('div', mode === 'real' ? 'Медиаустройства: реальные устройства компьютера' : `Медиаустройства: микрофоны ${fp.mediaCounts?.microphones ?? '—'} · камеры ${fp.mediaCounts?.cameras ?? '—'} · динамики ${fp.mediaCounts?.speakers ?? '—'}`));
  } else $('#fingerprint-info').textContent = 'Отпечаток будет создан и сохранён перед первым запуском.';
  $('#reset-identity').hidden = !fp;
  field('proxyEnabled').checked = Boolean(p?.proxy);
  for (const name of ['host', 'port', 'username']) field(name).value = p?.proxy?.[name] || '';
  field('protocol').value = p?.proxy?.protocol || 'http';
  field('password').placeholder = p?.proxy?.hasPassword ? 'Сохранён для прежнего прокси и логина' : 'Пароль прокси';
  selectTab('general'); updateProxy(); updateEngine(); $('#editor').showModal(); field('name').focus();
}
form.addEventListener('submit', async event => {
  event.preventDefault(); $('#save').disabled = true; $('#form-error').textContent = '';
  try {
    const input = Object.fromEntries(new FormData(form));
    input.startPageText = input.startUrl;
    input.id = editing?.id;
    input.engine = field('engine').value; input.autoGeo = field('autoGeo').checked;
    input.webrtc = input.engine === 'native' ? 'proxy' : (field('webrtc').value === 'real' ? 'real' : 'proxy');
    input.nativeRuntime = input.engine === 'native' ? field('nativeRuntime').value : 'official';
    input.nativeNoise = Object.fromEntries(['canvas', 'geometry', 'webgl', 'audio'].map(key => [key, input.nativeRuntime === 'orbit-0.5.0' && field(`noise-${key}`).checked]));
    if (input.engine === 'chromium') {
      input.nativeNoise = Object.fromEntries(['canvas', 'geometry', 'webgl', 'audio'].map(key => [key, field(`chromium-${key}`).checked]));
      input.chromiumDevice = field('chromium-device').checked ? {
        hardwareConcurrency: Number(field('chromium-cpu').value), deviceMemoryGb: Number(field('chromium-memory').value),
      } : null;
      const screenWidth = Number(field('chromium-screen-width').value);
      const screenHeight = Number(field('chromium-screen-height').value);
      input.chromiumScreen = field('chromium-screen').checked ? {
        width: screenWidth, height: screenHeight,
        availWidth: screenWidth, availHeight: Math.max(1, screenHeight - 40),
        colorDepth: Number(field('chromium-screen-depth').value),
        scale: Number(field('chromium-screen-scale').value),
        webglVendor: field('chromium-webgl-vendor').value,
        webglRenderer: field('chromium-webgl-renderer').value,
      } : null;
      input.chromiumUserAgent = field('chromium-user-agent').value.trim() || null;
      const limitValue = name => { const raw = field(name).value.trim(); return raw === '' ? undefined : Number(raw); };
      input.chromiumWebglLimits = field('chromium-screen').checked ? {
        maxTextureSize: limitValue('chromium-webgl-max-texture'),
        maxRenderbufferSize: limitValue('chromium-webgl-max-renderbuffer'),
        maxCubeMapTextureSize: limitValue('chromium-webgl-max-cube'),
      } : undefined;
      input.chromiumFonts = field('chromium-fonts').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      input.chromiumArgs = field('chromium-args').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      input.chromiumExtensions = field('chromium-extensions').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      input.storagePolicy = Object.fromEntries(['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'cache', 'history']
        .map(key => [key, field('storage-' + key).checked ? 'clear' : 'keep']));
      const mediaValue = name => { const raw = field(name).value; return raw === '' ? undefined : Number(raw); };
      input.chromiumMedia = {
        audioinput: mediaValue('chromium-media-audioinput'),
        audiooutput: mediaValue('chromium-media-audiooutput'),
        videoinput: mediaValue('chromium-media-videoinput'),
      };
    }
    input.media = { mode: input.engine === 'native' ? field('mediaMode').value : 'generated',
      ...Object.fromEntries([['mediaMicrophones', 'microphones'], ['mediaCameras', 'cameras'], ['mediaSpeakers', 'speakers']].map(([name, key]) => [key, Number(field(name).value)])) };
    input.proxy = field('proxyEnabled').checked ? { protocol: input.protocol, host: input.host, port: input.port, username: input.username,
      password: !input.password && editing?.proxy?.hasPassword ? undefined : input.password } : null;
    input.catalogProxyId = field('proxyEnabled').checked ? field('catalogProxyId').value : '';
    await api('save', input); $('#editor').close(); await refresh(); toast(editing ? 'Настройки сохранены' : 'Профиль создан');
  } catch(e) {
    $('#form-error').textContent = e.message;
    if (Number.isInteger(e.startPageLine)) {
      selectTab('general');
      const address = field('startUrl');
      const lines = address.value.split('\n');
      const index = e.startPageLine - 1;
      const offset = lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
      address.setAttribute('aria-invalid', 'true');
      address.setAttribute('aria-describedby', 'form-error');
      address.focus();
      address.setSelectionRange(offset, offset + (lines[index]?.length || 0));
    }
  }
  finally { $('#save').disabled = false; }
});
form.addEventListener('invalid', event => { event.preventDefault();selectTab(event.target.closest('[data-panel]')?.dataset.panel || 'general');event.target.setAttribute('aria-invalid','true');event.target.setAttribute('aria-describedby','form-error');$('#form-error').textContent=event.target.name==='name'?'Добавьте название, чтобы отличать профиль от остальных.':event.target.name==='host'?'Укажите адрес прокси.':event.target.name==='port'?'Укажите порт от 1 до 65535.':'Проверьте выделенное поле.';event.target.focus(); }, true);
form.addEventListener('input',event=>{if(event.target.hasAttribute('aria-invalid')){event.target.removeAttribute('aria-invalid');$('#form-error').textContent='';}});
document.querySelectorAll('[data-tab]').forEach((el,index,list) => { el.onclick = () => selectTab(el.dataset.tab); el.onkeydown=event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const next=list[(index+(event.key==='ArrowRight'?1:-1)+list.length)%list.length];selectTab(next.dataset.tab);next.focus();}; });
$('#create').onclick = $('#create-empty').onclick = () => openEditor();
$('#close-editor').onclick = $('#cancel').onclick = () => $('#editor').close();
$('#editor').addEventListener('close', () => {
  if (!$('#editor').open) form.reset();
});
field('proxyEnabled').onchange = () => {
  if (!field('proxyEnabled').checked) field('catalogProxyId').value = '';
  updateProxy();
};
field('catalogProxyId').onchange = () => {
  if (field('catalogProxyId').value) field('proxyEnabled').checked = true;
  updateProxy();
};
$('#parse-proxy').onclick = async () => {
  const revision = editorRevision;
  const value = field('proxyPaste').value;
  const current = () => $('#editor').open && editorRevision === revision && field('proxyPaste').value === value;
  try {
    const proxy = await api('parse-proxy', {value,protocol:field('protocol').value});
    if (!current()) return;
    field('catalogProxyId').value = '';
    field('proxyEnabled').checked = true; updateProxy();
    for (const name of ['protocol','host','port','username','password']) field(name).value = proxy[name];
    field('proxyPaste').value = ''; $('#form-error').textContent = '';
   
  } catch(error) { if (current()) $('#form-error').textContent = error.message; }
};
$('#install-crx').onclick = async () => {
  const button = $('#install-crx');
  button.disabled = true;
  try {
    const installed = await api('extension-install-crx');
    if (!installed) return;
    const area = field('chromium-extensions');
    const lines = area.value.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.includes(installed.path)) lines.push(installed.path);
    area.value = lines.join('\n');
    toast('Расширение ' + installed.name + ' ' + installed.version + ' проверено и добавлено');
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
};

field('engine').onchange = updateEngine;
field('chromium-device').onchange = updateEngine;
field('chromium-screen').onchange = updateEngine;
function applyChromiumGenerated(generated) {
  const screen = generated.chromiumScreen;
  field('chromium-device').checked = true;
  field('chromium-cpu').value = String(generated.chromiumDevice.hardwareConcurrency);
  field('chromium-memory').value = String(generated.chromiumDevice.deviceMemoryGb);
  field('chromium-screen').checked = true;
  field('chromium-screen-width').value = String(screen.width);
  field('chromium-screen-height').value = String(screen.height);
  field('chromium-screen-depth').value = String(screen.colorDepth);
  field('chromium-screen-scale').value = String(screen.scale);
  field('chromium-webgl-vendor').value = screen.webglVendor;
  field('chromium-webgl-renderer').value = screen.webglRenderer;
  const limits = generated.chromiumWebglLimits || {};
  field('chromium-webgl-max-texture').value = limits.maxTextureSize ? String(limits.maxTextureSize) : '';
  field('chromium-webgl-max-renderbuffer').value = limits.maxRenderbufferSize ? String(limits.maxRenderbufferSize) : '';
  field('chromium-webgl-max-cube').value = limits.maxCubeMapTextureSize ? String(limits.maxCubeMapTextureSize) : '';
  field('chromium-fonts').value = generated.chromiumFonts.join('\n');
  field('chromium-user-agent').value = generated.chromiumUserAgent;
  for (const [name, key] of [['chromium-media-audioinput', 'audioinput'],
  ['chromium-media-audiooutput', 'audiooutput'], ['chromium-media-videoinput', 'videoinput']]) {
  field(name).value = String(generated.chromiumMedia[key]);
  }
  updateEngine();
  const gpu = screen.webglRenderer.replace(/^ANGLE \([^,]+, /, '').replace(/ Direct3D11.*$/, '');
  $('#chromium-identity-info').textContent =
  `Сгенерировано: ${screen.width} × ${screen.height}, ${Math.round(screen.scale * 100)} %, ${gpu}`;
}

$('#generate-chromium').onclick = async () => {
  const button = $('#generate-chromium');
  button.disabled = true;
  try {
    const generated = await api('generate-chromium-identity');
    applyChromiumGenerated(generated);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
};

function askCanvasMigration(profile) {
  const dialog = $('#canvas-migration');
  dialog.dataset.profileId = profile.id;
  $('#canvas-migration-text').textContent = 'Профиль «' + profile.name + '» создан с режимом, который'
    + ' возвращает новые случайные пиксели на каждое чтение. Страница может это заметить.';
  dialog.showModal();
}

async function launchWithOption(profileId, patch) {
  await api('save', { id: profileId, ...patch });
  const result = await api('launch', profileId);
  if (result?.warning) toast(result.warning, true);
  await refresh();
}

$('#canvas-migration-switch').onclick = async () => {
  const dialog = $('#canvas-migration');
  dialog.close();
  try { await launchWithOption(dialog.dataset.profileId, { canvas: 'native' }); }
  catch (error) { toast(error.message, true); }
};

$('#canvas-migration-keep').onclick = async () => {
  const dialog = $('#canvas-migration');
  dialog.close();
  try { await launchWithOption(dialog.dataset.profileId, { canvasNoticeDismissed: true }); }
  catch (error) { toast(error.message, true); }
};

function proxyEndpoint(item) {
  const host = item.host.includes(':') ? `[${item.host}]` : item.host;
  return `${host}:${item.port}`;
}
function proxyLabel(item) {
  return `${item.protocol.toUpperCase()} ${proxyEndpoint(item)}${item.authenticated ? ' · с авторизацией' : ''}`;
}
async function renderCatalog() {
  catalog = await api('proxy-catalog-list');
  filterCatalog();
}
function filterCatalog() {
  const search = $('#proxy-catalog-search');
  search.hidden = !catalog.length;
  const query = search.value.trim().toLowerCase();
  const list = $('#proxy-catalog-list');
  list.replaceChildren();
  for (const item of catalog) {
    const label = proxyLabel(item);
    if (!label.toLowerCase().includes(query)) continue;
    const row = text('li', '');
    row.append(text('span', label), action('', `Удалить из каталога ${label}`, async () => {
      await api('proxy-catalog-remove', item.id);
      await renderCatalog();
    }, 'icon-button', 'trash-simple'));
    list.append(row);
  }
  if (!list.childElementCount) list.append(text('li', catalog.length ? 'Прокси не найдены' : 'Каталог пуст'));
}
$('#proxy-catalog-search').oninput = filterCatalog;
const catalogForm = $('#proxy-catalog-form');
$('#proxy-catalog').onclick = async () => {
  try {
    $('#proxy-catalog-search').value = '';
    await renderCatalog();
    $('#proxy-catalog-error').textContent = '';
    $('#proxy-catalog-dialog').showModal();
    if (catalog.length) $('#proxy-catalog-search').focus();
  } catch (error) { toast(error.message, true); }
};
$('#proxy-catalog-close').onclick = () => $('#proxy-catalog-dialog').close();
$('#proxy-catalog-dialog').addEventListener('close', () => catalogForm.reset());
catalogForm.onsubmit = async event => {
  event.preventDefault();
  const submit = catalogForm.querySelector('[type=submit]');
  submit.disabled = true; $('#proxy-catalog-error').textContent = '';
  try {
    const result = await api('proxy-catalog-import', Object.fromEntries(new FormData(catalogForm)));
    catalogForm.elements.text.value = '';
    $('#show-proxy-lines').checked = false;
    await renderCatalog();
    toast(`Добавлено ${result.imported} · повторов ${result.duplicates}`);
  } catch (error) { $('#proxy-catalog-error').textContent = error.message; }
  finally { submit.disabled = false; }
};
field('nativeRuntime').onchange = updateEngine;
field('mediaMode').onchange = updateMedia;
field('noise-canvas').onchange = updateEngine;
field('canvas').onchange = () => {
  if (field('canvas').value === 'protected') field('noise-canvas').checked = false;
};
$('#install-orbit').onclick = async () => {
  $('#install-orbit').disabled = true;
  try { const result = await api('engine-install-orbit'); if (result) toast('Собственная сборка установлена'); }
  catch (error) { toast(error.message, true); }
  finally { $('#install-orbit').disabled = false; await refreshEngine(); }
};
$('#install-chromium').onclick = async () => {
  $('#install-chromium').disabled = true;
  try { if (await api('engine-install-chromium')) toast('Chromium установлен'); }
  catch (error) { toast(error.message, true); }
  finally { $('#install-chromium').disabled = false; await refreshEngine(); }
};
$('#retry-preparation').onclick = async () => {
  $('#retry-preparation').disabled = true;
  try { await api('engine-prepare-chromium'); }
  catch (error) { toast(error.message, true); }
  finally { await refreshEngine(); }
};
$('#install-engine').onclick = async () => {
  $('#install-engine').disabled = true; $('#engine-status').textContent = 'Загружаем и устанавливаем…';
  try { await api('engine-install'); toast('Orbit Engine установлен'); } catch(e) { toast(e.message, true); }
  finally { $('#install-engine').disabled = false; await refreshEngine(); }
};
function askResetIdentity() {
  $('#fingerprint-info').textContent = 'Чтобы подтвердить смену отпечатка, нажмите кнопку ещё раз. Сайты могут запросить повторный вход.';
  $('#reset-identity').textContent = 'Подтвердить новый отпечаток';
  $('#reset-identity').onclick = async () => {
    try { await api('reset-identity', editing.id); $('#editor').close(); await refresh(); toast('Новый отпечаток будет создан при запуске'); }
    catch(e) { toast(e.message, true); }
  };
}
$('#search').oninput = render; $('#refresh').onclick = refresh;
$('#prev-page').onclick = () => { pageIndex--; render(); };
$('#next-page').onclick = () => { pageIndex++; render(); };
$('#page-number').onchange = event => { pageIndex = event.target.selectedIndex; render(); };
pageSizeSelect.onchange = () => {
  pageIndex = 0;
  localStorage.setItem('orbit-page-size', pageSizeSelect.value);
  render();
};
for (const button of sortButtons) {
  button.onclick = () => {
    const key = button.dataset.sort;
    if (key !== sortKey) {
      sortKey = key;
      sortDirection = 'ascending';
    } else if (sortDirection === 'ascending') {
      sortDirection = 'descending';
    } else {
      sortKey = '';
    }
    localStorage.setItem('orbit-table-sort', sortKey ? `${sortKey}:${sortDirection}` : '');
    render();
  };
}
const columnOptions = new Map();
let draggedColumn;
function moveColumn(key, index) {
  columnOrder.splice(columnOrder.indexOf(key), 1);
  columnOrder.splice(index, 0, key);
  localStorage.setItem('orbit-column-order', columnOrder.join(','));
  applyColumnOrder();
  render();
}
function applyColumnOrder() {
  const header = $('#profile-table thead tr');
  for (const [index, key] of columnOrder.entries()) {
    header.insertBefore(header.querySelector(`[data-column="${key}"]`), header.lastElementChild);
    const option = columnOptions.get(key);
    $('#columns-panel').insertBefore(option, $('#reset-columns'));
    option.querySelector('[data-step="-1"]').disabled = index === 0;
    option.querySelector('[data-step="1"]').disabled = index === columnOrder.length - 1;
  }
}
for (const check of columnChecks) {
  const label = check.parentElement;
  const option = text('div', '', 'column-option');
  label.before(option);
  option.append(label);
  columnOptions.set(check.value, option);
  option.draggable = true;
  option.ondragstart = event => {
    draggedColumn = check.value;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', check.value);
  };
  option.ondragend = () => { draggedColumn = null; };
  option.ondragover = event => { if (draggedColumn) event.preventDefault(); };
  option.ondrop = event => {
    if (!draggedColumn || draggedColumn === check.value) return;
    event.preventDefault();
    moveColumn(draggedColumn, columnOrder.indexOf(check.value));
    draggedColumn = null;
  };
  for (const step of [-1, 1]) {
    const move = text('button', step < 0 ? '↑' : '↓', 'quiet-button');
    move.dataset.step = step;
    move.title = `${label.textContent} — ${step < 0 ? 'левее' : 'правее'}`;
    move.setAttribute('aria-label', move.title);
    move.onclick = () => {
      const index = columnOrder.indexOf(check.value);
      moveColumn(check.value, index + step);
      (move.disabled ? check : move).focus();
    };
    option.append(move);
  }
  check.onchange = () => {
    if (check.checked) hiddenColumns.delete(check.value);
    else hiddenColumns.add(check.value);
    if (hiddenColumns.has(sortKey)) {
      sortKey = '';
      localStorage.removeItem('orbit-table-sort');
    }
    localStorage.setItem('orbit-hidden-columns-v7', [...hiddenColumns].join(','));
    render();
  };
}
applyColumnOrder();
for (const button of sortButtons) {
  const header = button.closest('th');
  const key = button.dataset.sort;
  const grip = text('button', '', 'column-grip');
  grip.type = 'button';
  grip.setAttribute('aria-label', `Ширина столбца «${button.textContent}»`);
  grip.title = 'Перетащите границу или используйте клавиши ← и →';
  let start;
  function resize(width) {
    customWidths.set(key, Math.max(80, Math.min(900, Math.round(width))));
    updateTableControls();
  }
  function save() { localStorage.setItem(`orbit-width-${key}`, String(customWidths.get(key))); }
  grip.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    start = {x: event.clientX, width: header.getBoundingClientRect().width};
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = event => {
    if (start && grip.hasPointerCapture(event.pointerId)) resize(start.width + event.clientX - start.x);
  };
  grip.onlostpointercapture = () => { if (start && customWidths.has(key)) save(); start = null; };
  grip.onkeydown = event => {
    if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    resize(header.getBoundingClientRect().width + (event.key === 'ArrowRight' ? 16 : -16));
    save();
  };
  header.append(grip);
}
function setColumnLayout(order, hidden) {
  for (const key of customWidths.keys()) localStorage.removeItem(`orbit-width-${key}`);
  customWidths.clear();
  columnOrder = [...order];
  localStorage.setItem('orbit-column-order', columnOrder.join(','));
  applyColumnOrder();
  hiddenColumns.clear();
  for (const key of hidden) hiddenColumns.add(key);
  localStorage.setItem('orbit-hidden-columns-v7', [...hiddenColumns].join(','));
  if (hiddenColumns.has(sortKey)) { sortKey = ''; localStorage.removeItem('orbit-table-sort'); }
  render();
}
$('#technical-layout').onclick = () => {
  setColumnLayout(technicalOrder, technicalHiddenColumns);
  $('#columns-panel').hidePopover();
  $('#columns-menu').focus();
};
$('#reset-columns').onclick = () => {
  setColumnLayout(defaultOrder, defaultHiddenColumns);
  $('#columns-panel input').focus();
};
function filter(value) {
  viewFilter=value;
  document.querySelectorAll('[data-filter]').forEach(el=>{el.classList.toggle('selected',el.dataset.filter===value);el.setAttribute('aria-pressed',String(el.dataset.filter===value));});
  $('#filter-label').textContent = {all:'Все профили',running:'В работе',stopped:'Остановлены',proxy:'С прокси'}[value]; render();
}
document.querySelectorAll('[data-filter]').forEach(el=>el.onclick=()=>filter(el.dataset.filter));
$('#clear-tags').onclick = () => {
  selectedTags.clear();
  $('#tag-filters').hidePopover();
  render();
  $('#tag-filter').focus();
};
$('#task-filter').onchange = () => {
  $('#specific-task-option')?.remove();
  render();
};
$('#show-due-task').onclick = () => {
  const panel = $('#due-reminder');
  const id = panel.dataset.taskId;
  const title = $('#due-task-name').textContent;
  resetProfileFilters();
  const select = $('#task-filter');
  const option = new Option(title, `task:${id}`, false, true);
  option.id = 'specific-task-option';
  select.add(option);
  render();
  select.focus();
};
function resetProfileFilters() {
  $('#specific-task-option')?.remove();
  $('#task-filter').value = '';
  $('#search').value = '';
  selectedTags.clear();
  selectFolder(null);
  filter('all');
  $('#search').focus();
}
$('#clear-filters').onclick = resetProfileFilters;
$('#reset-profile-filters').onclick = resetProfileFilters;
const folderEditor = $('#folder-editor');
let renderedTaskList;
function nextProfileTask(profile) {
  return profile.tasks?.reduce((next, task) =>
    !task.done && (!next || task.dueAt < next.dueAt) ? task : next, null);
}
let taskRecipients = [];
function openProfileTasks(profile) {
  taskRecipients = [];
  const dialog = $('#profile-tasks');
  dialog.dataset.profileId = profile.id;
  $('#tasks-title').textContent = `Задачи · ${profile.name}`;
  $('#task-form').reset();
  $('#task-error').textContent = '';
  renderTasks(profile.tasks || []);
  dialog.showModal();
}
$('#selection-task').onclick = () => {
  taskRecipients = [...selectedProfiles];
  if (!taskRecipients.length) return;
  const dialog = $('#profile-tasks');
  delete dialog.dataset.profileId;
  $('#tasks-title').textContent = `Новая задача · профилей: ${taskRecipients.length}`;
  $('#task-form').reset();
  $('#task-error').textContent = '';
  renderTasks([]);
  dialog.showModal();
};
async function changeTask(payload) {
  const id = $('#profile-tasks').dataset.profileId;
  const tasks = await api('profile-task', {id, ...payload});
  if ($('#profile-tasks').dataset.profileId === id) renderTasks(tasks);
}
function renderTasks(tasks) {
  const atLimit = tasks.length >= 10;
  $('#task-limit').hidden = !atLimit;
  $('#task-form').hidden = atLimit;
  const ordered = [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || a.dueAt.localeCompare(b.dueAt));
  const key = JSON.stringify(ordered);
  if (renderedTaskList === key) return;
  renderedTaskList = key;
  const rows = ordered.map(task => {
    const row = text('li', '', 'task-item');
    row.append(text('strong', task.title), text('small', new Date(task.dueAt).toLocaleString('ru-RU')));
    if (task.description) row.append(text('span', task.description));
    const controls = text('div', '', 'task-controls');
    if (task.done) controls.append(text('small', 'Выполнена'));
    else controls.append(action('Выполнить', 'Отметить выполненной', () => changeTask({operation:'complete', taskId:task.id}), 'quiet-button'));
    const copyTask = action('', 'Копировать задачу', () => {
      const fields = $('#task-form').elements;
      fields.namedItem('title').value = task.title;
      fields.namedItem('description').value = task.description;
      setTaskDeadline(new Date(task.dueAt));
      $('#task-error').textContent = '';
      taskDeadline.focus();
    }, 'icon-button', 'copy');
    copyTask.disabled = atLimit;
    controls.append(copyTask);
    controls.append(action('', 'Удалить задачу', () => changeTask({operation:'remove', taskId:task.id}), 'icon-button', 'trash-simple'));
    row.append(controls);
    return row;
  });
  $('#task-list').replaceChildren(...rows);
}
$('#close-tasks').onclick = () => $('#profile-tasks').close();
const taskDeadline = $('#task-form').elements.namedItem('dueAt');
let quickDeadline;
function setTaskDeadline(date) {
  quickDeadline = date;
  const localTime = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  taskDeadline.value = localTime.toISOString().slice(0, 16);
}
for (const button of $('#task-offsets').children) {
  button.onclick = () => {
    const minute = Math.floor(Date.now() / 60000) + Number(button.dataset.minutes);
    setTaskDeadline(new Date(minute * 60000));
  };
}
taskDeadline.addEventListener('input', () => { quickDeadline = undefined; });
$('#task-form').addEventListener('reset', () => { quickDeadline = undefined; });
$('#task-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  submit.disabled = true;
  $('#task-error').textContent = '';
  try {
    const data = Object.fromEntries(new FormData(form));
    const payload = {...data, dueAt:(quickDeadline || new Date(data.dueAt)).toISOString(), operation:'add'};
    if (taskRecipients.length) {
      const count = await api('profile-task', {...payload, ids:taskRecipients});
      $('#profile-tasks').close();
      toast(`Задача добавлена · профилей: ${count}`);
    } else await changeTask(payload);
    form.reset();
  } catch (error) { $('#task-error').textContent = error.message; }
  finally { submit.disabled = false; }
};
function openProfileNotes(profile) {
  const dialog = $('#profile-notes');
  const input = $('#notes-form').elements.namedItem('notes');
  dialog.dataset.profileId = profile.id;
  $('#notes-profile-name').textContent = profile.name;
  $('#notes-error').textContent = '';
  input.value = profile.notes || '';
  dialog.showModal();
  input.focus();
}
$('#cancel-notes').onclick = () => $('#profile-notes').close();
$('#notes-form').onsubmit = async event => {
  event.preventDefault();
  const dialog = $('#profile-notes');
  const notes = event.currentTarget.elements.namedItem('notes').value;
  try {
    await api('profile-notes', {id: dialog.dataset.profileId, notes});
    dialog.close();
    await refresh();
  } catch (error) { $('#notes-error').textContent = error.message; }
};
$('#cancel-rename').onclick = () => $('#rename-profile').close();
$('#rename-form').onsubmit = async event => {
  event.preventDefault();
  const dialog = $('#rename-profile');
  const name = event.currentTarget.elements.namedItem('name').value;
  try {
    await api('profile-rename', {id: dialog.dataset.profileId, name});
    dialog.close();
    await refresh();
  } catch (error) { $('#rename-error').textContent = error.message; }
};
const folderForm = $('#folder-form');
$('#new-folder').onclick = () => openFolderEditor();
$('#cancel-folder').onclick = () => folderEditor.close();
folderEditor.onclose = () => $('#folder-filter').focus();
folderForm.onsubmit = async event => {
  event.preventDefault();
  const folder = editingFolder;
  const save = event.submitter;
  save.disabled = true;
  $('#folder-error').textContent = '';
  try {
    const result = await api('folder-save', { id: folder?.id, name: folderForm.elements.namedItem('name').value });
    if (!folder) selectFolder(result.id);
    folderEditor.close();
    await refresh();
  } catch (error) {
    $('#folder-error').textContent = error.message;
  } finally {
    save.disabled = false;
  }
};
$('#remove-folder').onclick = async event => {
  const remove = event.currentTarget;
  remove.disabled = true;
  $('#folder-error').textContent = '';
  try {
    await api('folder-remove', editingFolder.id);
    folderEditor.close();
    await refresh();
    toast('Папка удалена. Профили остались в общем списке.');
  } catch (error) {
    $('#folder-error').textContent = error.message;
  } finally {
    remove.disabled = false;
  }
};
const moveEditor = $('#move-profile');
const moveForm = $('#move-form');
$('#select-visible').onchange = event => {
  selectedProfiles.clear();
  if (event.target.checked) {
    for (const row of $('#rows').querySelectorAll('tr')) selectedProfiles.add(row.dataset.id);
  }
  renderSelection();
};
$('#selection-clear').onclick = () => {
  selectedProfiles.clear();
  renderSelection();
  $('#select-visible').focus();
};
$('#selection-move').onclick = () => {
  const ids = [...selectedProfiles];
  openMove(ids, profiles.find(profile => profile.id === ids[0])?.folderId);
};
$('#cancel-move').onclick = () => moveEditor.close();
moveForm.onsubmit = async event => {
  event.preventDefault();
  const save = event.submitter;
  save.disabled = true;
  $('#move-error').textContent = '';
  try {
    const select = moveForm.elements.namedItem('folderId');
    if (select.selectedIndex < 0) throw new Error('Выберите папку');
    await api('profile-move', { ids: movingProfiles, folderId: select.value });
    moveEditor.close();
    await refresh();
    toast(movingProfiles.length === 1 ? 'Папка профиля обновлена' : 'Профили перемещены');
  } catch (error) {
    $('#move-error').textContent = error.message;
  } finally {
    save.disabled = false;
  }
};
const bulkTags = $('#bulk-tags');
const bulkTagsForm = $('#bulk-tags-form');
$('#selection-tags').onclick = () => {
  taggingProfiles = [...selectedProfiles];
  bulkTagsForm.reset();
  $('#bulk-tags-error').textContent = '';
  bulkTags.showModal();
};
$('#cancel-bulk-tags').onclick = () => bulkTags.close();
bulkTagsForm.onsubmit = async event => {
  event.preventDefault();
  const save = event.submitter;
  const { mode, tags } = Object.fromEntries(new FormData(bulkTagsForm));
  save.disabled = true;
  $('#bulk-tags-error').textContent = '';
  try {
    await api('profile-tags', { ids: taggingProfiles, mode, value: tags });
    bulkTags.close();
    await refresh();
    toast('Теги обновлены');
  } catch (error) {
    $('#bulk-tags-error').textContent = error.message;
  } finally {
    save.disabled = false;
  }
};
const bulkProxy = $('#bulk-proxy');
const bulkProxyForm = $('#bulk-proxy-form');
const bulkProxyError = $('#bulk-proxy-error');
let proxyProfiles = [];
$('#selection-proxy').onclick = () => {
  proxyProfiles = [...selectedProfiles];
  const select = bulkProxyForm.elements.namedItem('proxyId');
  select.replaceChildren(new Option('Выберите подключение', ''), new Option('Без прокси', 'direct'),
    ...catalog.map(item => new Option(proxyLabel(item), item.id)));
  bulkProxyError.hidden = true;
  bulkProxy.showModal();
};
$('#cancel-bulk-proxy').onclick = () => bulkProxy.close();
bulkProxyForm.onsubmit = async event => {
  event.preventDefault();
  const save = event.submitter;
  const choice = bulkProxyForm.elements.namedItem('proxyId').value;
  save.disabled = true;
  bulkProxyError.hidden = true;
  try {
    await api('profile-proxy', { ids: proxyProfiles, proxyId: choice === 'direct' ? null : choice });
    bulkProxy.close();
    await refresh();
    toast(choice === 'direct' ? 'Прокси снят с выбранных профилей' : 'Прокси назначен выбранным профилям');
  } catch (error) {
    bulkProxyError.textContent = error.message;
    bulkProxyError.hidden = false;
  } finally {
    save.disabled = false;
  }
};
$('#export-profiles').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const count = await api('profile-export', [...selectedProfiles]);
    if (count) toast(`Настройки экспортированы · ${count}`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
};
$('#import-profiles').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const count = await api('profile-import', folderFilter);
    if (count) {
      await refresh();
      toast(`Настройки импортированы · ${count}. Проверьте прокси перед запуском.`);
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
};
$('#data-folder').onclick = () => api('open-data').catch(e => toast(e.message, true));
$('#templates-button').onclick = () => {
  $('#template-search').value = '';
  renderTemplates();
  $('#templates-dialog').showModal();
  if (templates.length) $('#template-search').focus();
};
$('#template-search').oninput = renderTemplates;
$('#close-templates').onclick = () => $('#templates-dialog').close();
$('#cancel-template').onclick = () => $('#template-form-dialog').close();
async function applyTemplateAction(channel, payload, message) {
  const buttons = ['#remove-template', '#submit-template'].map($);
  const error = $('#template-error');
  buttons.forEach(button => { button.disabled = true; });
  error.hidden = true;
  try {
    await api(channel, payload);
    $('#template-form-dialog').close();
    await refresh();
    if ($('#templates-dialog').open) $('#close-templates').focus();
    toast(message);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}
$('#template-form').onsubmit = event => {
  event.preventDefault();
  const name = event.currentTarget.elements.namedItem('name').value;
  const { mode, id } = templateAction;
  if (mode === 'instantiate') return applyTemplateAction('template-create-profile', { id, name }, 'Профиль создан из шаблона');
  const payload = mode === 'rename' ? { id, name } : { sourceId: id, name };
  return applyTemplateAction('template-save', payload, 'Шаблон сохранён');
};
$('#remove-template').onclick = () => applyTemplateAction('template-remove', templateAction.id, 'Шаблон удалён');
$('#open-trash').onclick = () => {
  $('#trash-search').value = '';
  renderTrash();
  $('#trash-dialog').showModal();
};
$('#close-trash').onclick = () => $('#trash-dialog').close();
$('#trash-search').oninput = renderTrash;
$('#restore-all').onclick = async event => {
  const button = event.currentTarget;
  const ids = trash.map(profile => profile.id);
  button.disabled = true;
  try {
    await api('restore', ids);
    await refresh();
    $('#close-trash').focus();
    toast(`Восстановлено профилей: ${ids.length}`);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
};
$('#selection-trash').onclick = () => askTrash([...selectedProfiles]);
$('#cancel-delete').onclick = () => $('#confirm-dialog').close();
$('#confirm-delete').onclick = async event => {
  const confirm = event.currentTarget;
  confirm.disabled = true;
  try {
    await api('delete', pendingDelete);
    $('#confirm-dialog').close();
    await refresh();
    toast(pendingDelete.length === 1 ? 'Профиль в корзине' : 'Профили в корзине');
  } catch (error) {
    toast(error.message, true);
  } finally {
    confirm.disabled = false;
  }
};
$('#shortcuts').onclick=()=>$('#shortcuts-dialog').showModal();$('#close-shortcuts').onclick=()=>$('#shortcuts-dialog').close();
function applyTheme() {const value=$('#theme').value;localStorage.setItem('orbit-theme',value);document.documentElement.dataset.theme=value==='system'?matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light':value;}
$('#theme').value=localStorage.getItem('orbit-theme')||'light';$('#theme').onchange=applyTheme;
matchMedia('(prefers-color-scheme:dark)').addEventListener('change',()=>{if($('#theme').value==='system')applyTheme();});
const listShortcuts = {
  Digit2: '#create', Digit4: '#proxy-catalog', Digit5: '#templates-button',
  KeyR: '#refresh', KeyA: '#select-visible', KeyZ: '#prev-page', KeyX: '#next-page'
};
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey ||
      document.querySelector('dialog[open]')) return;
  const popover = document.querySelector(':popover-open');
  if (event.altKey) {
    if (event.ctrlKey || event.shiftKey) return;
    if (event.code === 'KeyA' && !$('#tag-filter').disabled && (!popover || popover.id === 'tag-filters')) {
      event.preventDefault();
      $('#tag-filter').click();
      if (popover) $('#tag-filter').focus();
      else if (!$('#tag-search').hidden) $('#tag-search').focus();
      else $('#tag-options input')?.focus();
    } else if (event.code === 'KeyS' && !popover) {
      event.preventDefault();
      $('#search').focus();
      $('#search').select();
    }
    return;
  }
  if (popover) return;
  const editable = event.target.matches('input,textarea,select') || event.target.isContentEditable;
  if (event.ctrlKey && !event.shiftKey && event.code === 'KeyN') {
    event.preventDefault();
    openEditor();
    return;
  }
  if ((event.ctrlKey && !event.shiftKey && event.code === 'KeyF') || (!event.ctrlKey && !editable && event.key === '/')) {
    event.preventDefault();
    $('#search').focus();
    $('#search').select();
    return;
  }
  if (!event.shiftKey || event.ctrlKey || editable) return;
  const selector = listShortcuts[event.code];
  const control = selector && $(selector);
  if (selector === '#create') {
    event.preventDefault();
    openEditor();
    return;
  }
  if (!control || control.disabled || !control.getClientRects().length) return;
  event.preventDefault();
  if (selector !== '#select-visible' || !control.checked) control.click();
});
// A background engine install finishes without user input, so the engine
// status is refreshed together with the profile list.
window.orbit.onChange(() => { refresh(); refreshEngine(); });
render(); refresh(); refreshEngine();
let nativeWindowActive = true;
function syncMascotMotion() {
  document.documentElement.classList.toggle('motion-paused', !nativeWindowActive || document.hidden || !document.hasFocus());
}
window.orbit.onWindowActivity(active => {
  nativeWindowActive = active;
  syncMascotMotion();
});
window.addEventListener('focus', syncMascotMotion);
window.addEventListener('blur', syncMascotMotion);
document.addEventListener('visibilitychange', syncMascotMotion);
syncMascotMotion();
