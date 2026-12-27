'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNELS = new Set([
  'state:changed',
  'notes:changed',
  'note:changed',
  'doc:changed',
  'connection:changed',
  'settings:changed',
  'theme:changed',
  'app:toast',
  'app:command',
]);

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function on(channel, callback) {
  if (!EVENT_CHANNELS.has(channel)) throw new Error('unknown event channel');
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('stickyAPI', {
  // lifecycle / state
  bootstrap: (payload) => invoke('app:bootstrap', payload),
  getState: () => invoke('app:get-state'),
  ready: () => invoke('app:window-ready'),
  version: () => invoke('app:version'),

  // notes
  createNote: (payload) => invoke('notes:create', payload),
  attachDoc: (payload) => invoke('notes:attach', payload),
  removeNote: (id) => invoke('notes:remove', id),
  updateNote: (id, patch) => invoke('notes:update', { id, patch }),
  reorderNotes: (ids) => invoke('notes:reorder', ids),
  refreshToday: () => invoke('today:refresh'),

  // docs / blocks
  getDoc: (noteId, options) => invoke('doc:get', { noteId, options }),
  updateBlock: (noteId, payload) => invoke('doc:update-block', { noteId, payload }),
  updateItem: (noteId, payload) => invoke('doc:update-item', { noteId, payload }),
  addTask: (noteId, payload) => invoke('doc:add-task', { noteId, payload }),
  addBlock: (noteId, payload) => invoke('doc:add-block', { noteId, payload }),
  deleteBlock: (noteId, blockId) => invoke('doc:delete-block', { noteId, blockId }),
  renameNote: (noteId, title) => invoke('doc:rename', { noteId, title }),
  searchDocs: (keyword) => invoke('doc:search', keyword),
  getWeekOverview: (options) => invoke('week:overview', options || {}),
  recentDocs: () => invoke('doc:recent'),
  openInSiYuan: (id) => invoke('app:open-siyuan', id),

  // desktop stickies
  openSticky: (noteId) => invoke('sticky:open', noteId),
  closeSticky: (noteId) => invoke('sticky:close', noteId),
  toggleSticky: (noteId) => invoke('sticky:toggle', noteId),
  getSticky: (noteId) => invoke('sticky:get', noteId),
  updateSticky: (noteId, patch) => invoke('sticky:update', { noteId, patch }),

  // settings / connection
  updateSettings: (patch) => invoke('settings:update', patch),
  testConnection: () => invoke('connection:test'),
  reconnect: () => invoke('connection:reconnect'),
  setManualConnection: (payload) => invoke('connection:set-manual', payload),
  clearManualConnection: () => invoke('connection:clear-manual'),
  launchSiYuan: () => invoke('connection:launch'),
  getNotebooks: () => invoke('connection:notebooks'),
  openDataFolder: () => invoke('app:open-data-folder'),
  exportData: () => invoke('app:export-data'),
  importData: () => invoke('app:import-data'),
  createShortcut: () => invoke('app:create-shortcut'),
  setAutoLaunch: (enabled) => invoke('app:set-auto-launch', enabled),
  getAutoLaunch: () => invoke('app:get-auto-launch'),

  // window controls
  windowMinimize: () => invoke('window:minimize'),
  windowToggleMaximize: () => invoke('window:toggle-maximize'),
  windowHide: () => invoke('window:hide'),
  windowSetOnTop: (onTop) => invoke('window:set-on-top', onTop),
  windowGetBounds: () => invoke('window:get-bounds'),
  windowSetBounds: (bounds) => invoke('window:set-bounds', bounds),
  windowOpenMain: (noteId) => invoke('window:open-main', noteId),
  windowHideSticky: () => invoke('window:hide-sticky'),

  // misc
  openExternal: (url) => invoke('app:open-external', url),
  copyText: (text) => invoke('app:copy-text', text),
  chooseColor: (current) => invoke('app:choose-color', current),

  // events
  on,
});
