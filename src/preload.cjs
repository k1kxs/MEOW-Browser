const { contextBridge, ipcRenderer } = require('electron');
const channels = ['list', 'save', 'clone', 'delete', 'launch', 'stop', 'check-proxy', 'parse-proxy',
  'folder-save', 'folder-remove', 'profile-rename', 'profile-notes', 'profile-move', 'profile-tags', 'profile-proxy', 'profile-export', 'profile-import', 'restore', 'profile-migrate-engine',
  'proxy-catalog-list', 'proxy-catalog-import', 'proxy-catalog-remove', 'profile-task',
  'template-save', 'template-create-profile', 'template-remove',
  'profile-history', 'open-data', 'engine-status', 'startup-import-status', 'engine-install', 'engine-install-orbit', 'engine-install-chromium', 'reset-identity',
  'engine-prepare-chromium', 'generate-chromium-identity', 'profile-check', 'extension-install-crx'];
contextBridge.exposeInMainWorld('orbit', {
  call: (channel, payload) => {
    if (!channels.includes(channel)) throw new Error('Недоступная операция');
    return ipcRenderer.invoke(channel, payload);
  },
  onChange: callback => { ipcRenderer.on('profiles-changed', () => callback()); },
  onWindowActivity: callback => { ipcRenderer.on('window-activity', (_event, active) => callback(active)); }
});
