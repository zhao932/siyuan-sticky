'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeTheme, globalShortcut, Menu, Notification, powerMonitor } = require('electron');

const { ConfigStore } = require('./config-store');
const { NotesStore } = require('./notes-store');
const { ConnectionManager } = require('./connection');
const { DocService } = require('./doc-service');
const { WindowManager } = require('./window-manager');
const { TrayController } = require('./tray');
const { createLogger } = require('./logger');
const { NOTE_COLOR_NAMES } = require('./constants');
const { nowIso } = require('./fs-utils');
const { localDateKey } = require('./today');

const isDev = !app.isPackaged;
const appRoot = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..', '..');
const installDir = path.dirname(process.execPath);
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const stateDir = process.env.STICKY_STATE_DIR || path.join(localAppData, 'SiYuanSticky');

app.setName('思源便签');
app.setAppUserModelId('com.siyuan.sticky');
const profileDir = path.join(stateDir, 'profile-app');
fs.mkdirSync(profileDir, { recursive: true });
app.setPath('userData', profileDir);

let config;
let notes;
let connection;
let docService;
let wm;
let tray;
let logger;
let quitting = false;
let hotkeyStatus = {};
let initStarted = false;
let probePromise = null;
let todayWatch = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (wm) wm.showMain();
    else if (app.isReady()) app.whenReady().then(() => wm && wm.showMain());
  });
}

function ok(data) {
  return { ok: true, data };
}

function fail(err) {
  const e = err || {};
  return {
    ok: false,
    error: {
      message: e.message || String(e),
      name: e.name || 'Error',
      conflict: Boolean(e.conflict),
      missing: Boolean(e.missing),
      readOnly: Boolean(e.readOnly),
      offline: Boolean(e.offline || e.name === 'SiYuanOfflineError'),
    },
  };
}

function resolvedTheme() {
  const theme = config ? config.get().theme : 'system';
  if (theme === 'light' || theme === 'dark') return theme;
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function todaySummary() {
  const note = notes.getToday();
  return {
    ...note,
    dateLabel: note.todayDateLabel || '',
    weekLabel: note.todayWeekLabel || '',
    isToday: Boolean(note.todayIsToday),
    docTitle: note.todayDocTitle || '',
  };
}

function buildState() {
  const settings = config.publicSettings();
  const allNotes = notes.list();
  let autoLaunch = false;
  try { autoLaunch = app.getLoginItemSettings().openAtLogin; } catch {}
  return {
    settings,
    notes: allNotes,
    today: todaySummary(),
    connection: connection.getStatus(),
    notebooks: connection.notebooks || [],
    app: {
      version: app.getVersion(),
      electron: process.versions.electron,
      name: '思源便签',
      theme: resolvedTheme(),
      hotkeys: hotkeyStatus,
      autoLaunch,
      dataDir: stateDir,
      packaged: app.isPackaged,
      platform: process.platform,
      firstRun: !settings.firstRunDone,
      tray: Boolean(tray && tray.tray),
    },
  };
}

function broadcast(channel, payload) {
  if (wm) wm.broadcast(channel, payload);
}

function broadcastState() {
  broadcast('state:changed', buildState());
}

function broadcastNotes() {
  broadcast('notes:changed', notes.list());
  broadcastState();
  if (tray) tray.rebuild();
}

function broadcastSettings() {
  broadcast('settings:changed', config.publicSettings());
  broadcastState();
}

function getWindowForEvent(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function isMainSender(event) {
  const win = getWindowForEvent(event);
  return win && win.__stickyType === 'main';
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      const result = await fn(event, payload);
      return ok(result);
    } catch (err) {
      if (logger) logger.warn(`ipc ${channel}: ${err && err.message}`);
      return fail(err);
    }
  });
}

function sendCommand(command) {
  if (!wm) return;
  const win = wm.showMain();
  const send = () => {
    if (win && !win.isDestroyed()) win.webContents.send('app:command', command);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyStatus = {};
  const settings = config.get();
  const bindings = [
    ['newNote', settings.hotkeys.newNote, () => sendCommand({ action: 'new-note' })],
    ['toggleMain', settings.hotkeys.toggleMain, () => wm && wm.toggleMain()],
    ['toggleStickies', settings.hotkeys.toggleStickies, () => toggleAllStickies()],
  ];
  for (const [key, accel, fn] of bindings) {
    if (!accel) { hotkeyStatus[key] = { accel, ok: false, error: '未设置' }; continue; }
    try {
      const registered = globalShortcut.register(accel, fn);
      hotkeyStatus[key] = { accel, ok: registered, error: registered ? '' : '快捷键被其他程序占用' };
    } catch (err) {
      hotkeyStatus[key] = { accel, ok: false, error: err.message };
    }
  }
  broadcastState();
}

function toggleAllStickies() {
  if (!wm) return;
  const wins = wm.listStickyWindows();
  if (!wins.length) {
    const today = notes.getToday();
    wm.createSticky(today.id);
    wm.updateSticky(today.id, { open: true });
    return;
  }
  const visible = wins.some((w) => w.visible);
  if (visible) {
    wm.hideAllStickies();
  } else {
    for (const w of wins) {
      const win = wm.getSticky(w.noteId);
      if (win) win.showInactive();
      wm.updateSticky(w.noteId, { open: true });
    }
  }
  if (tray) tray.rebuild();
}

async function launchSiYuan() {
  const exe = connection.findGuiExe();
  if (!exe) throw new Error('没有找到 SiYuan.exe，请在设置里指定工作空间或手动启动思源');
  const { spawn } = require('child_process');
  spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const status = await connection.probe({ quiet: true });
    if (status.state === 'online') break;
  }
  return connection.getStatus();
}

async function refreshAfterConnect(previousState) {
  const status = connection.getStatus();
  if (status.state !== 'online') return;
  const settings = config.get();
  if (!settings.notebookId && connection.notebooks.length) {
    const firstOpen = connection.notebooks.find((n) => !n.closed) || connection.notebooks[0];
    if (firstOpen) config.set('notebookId', firstOpen.id);
  }
  try {
    await docService.refreshToday({ force: true });
  } catch {}
  broadcastState();
  if (previousState && previousState !== 'online' && wm) {
    // Refresh whatever is open once the kernel comes back.
    wm.refreshOpenDocs();
  }
}

function startTodayWatch() {
  if (todayWatch) clearInterval(todayWatch);
  const tick = async () => {
    if (quitting || !notes || !docService) return;
    const todayKey = localDateKey(new Date());
    const note = notes.getToday();
    if (note.todayResolvedDate === todayKey && note.docId) return;
    try {
      await docService.refreshToday({ force: true });
      broadcastNotes();
      broadcastState();
      if (wm) wm.refreshOpenDocs();
    } catch (err) {
      if (logger) logger.warn('today watch failed: ' + (err.message || err));
    }
  };
  setTimeout(tick, 1500);
  todayWatch = setInterval(tick, 30000);
  if (todayWatch.unref) todayWatch.unref();
}

function createShortcut() {
  const desktop = app.getPath('desktop');
  const lnk = path.join(desktop, '思源便签.lnk');
  const target = app.isPackaged ? process.execPath : process.execPath;
  const args = app.isPackaged ? '' : `"${app.getAppPath()}"`;
  const okWrite = shell.writeShortcutLink(lnk, 'create', {
    target,
    args,
    cwd: app.isPackaged ? installDir : app.getAppPath(),
    icon: app.isPackaged ? process.execPath : path.join(appRoot, 'assets', 'icon.ico'),
    iconIndex: 0,
    description: '思源便签 — 把思源笔记贴到桌面',
    appUserModelId: 'com.siyuan.sticky',
  });
  if (!okWrite) throw new Error('创建快捷方式失败');
  return lnk;
}

function exportData() {
  return new Promise((resolve, reject) => {
    const defaultPath = path.join(app.getPath('documents'), `思源便签备份-${new Date().toISOString().slice(0, 10)}.json`);
    dialog.showSaveDialog(wm.getMain(), {
      title: '导出思源便签数据',
      defaultPath,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }).then((result) => {
      if (result.canceled || !result.filePath) { resolve(''); return; }
      const payload = {
        app: 'siyuan-sticky',
        version: 1,
        exportedAt: nowIso(),
        settings: config.publicSettings(),
        notes: notes.list(),
      };
      try {
        fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf8');
        resolve(result.filePath);
      } catch (err) { reject(err); }
    }).catch(reject);
  });
}

function importData() {
  return new Promise((resolve, reject) => {
    dialog.showOpenDialog(wm.getMain(), {
      title: '导入思源便签数据',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }).then((result) => {
      if (result.canceled || !result.filePaths.length) { resolve(0); return; }
      try {
        const data = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
        const incoming = Array.isArray(data.notes) ? data.notes : [];
        let count = 0;
        for (const n of incoming) {
          if (!n || n.kind === 'today' || !n.docId) continue;
          if (notes.getByDocId(n.docId)) continue;
          const created = notes.addDoc({ id: n.docId, content: n.title, hpath: n.hpath, box: n.notebook }, {
            color: n.color,
            pinned: Boolean(n.pinned),
            notebook: n.notebook,
            title: n.title,
            hpath: n.hpath,
          });
          if (created) {
            const patch = {};
            if (Number.isFinite(n.order)) patch.order = n.order;
            if (n.sticky && typeof n.sticky === 'object') {
              patch.sticky = {};
              for (const key of ['open', 'x', 'y', 'width', 'height', 'onTop', 'opacity']) {
                if (n.sticky[key] !== undefined) patch.sticky[key] = n.sticky[key];
              }
              patch.sticky.open = false;
            }
            notes.update(created.id, patch);
            count += 1;
          }
        }
        if (data.settings && typeof data.settings === 'object') {
          const patch = {};
          for (const key of ['theme', 'accent', 'fontScale', 'noteFont', 'noteStyle', 'noteRadius', 'noteShadow', 'noteTexture', 'noteCompact', 'refreshSeconds', 'closeToTray', 'defaultColor', 'defaultOnTop', 'stickyOpacity', 'stickyOnStart', 'todayPrefix', 'weekPrefix', 'newNotePath', 'offlineWrite', 'autoLaunchSiYuan', 'updateCheck']) {
            if (data.settings[key] !== undefined) patch[key] = data.settings[key];
          }
          config.update(patch);
          if (patch.theme) nativeTheme.themeSource = patch.theme;
          broadcastSettings();
        }
        broadcastNotes();
        resolve(count);
      } catch (err) { reject(err); }
    }).catch(reject);
  });
}

function setupIpc() {
  handle('app:bootstrap', async (event) => {
    const win = getWindowForEvent(event);
    const state = buildState();
    if (win && win.__stickyType === 'sticky') {
      const noteId = win.__noteId;
      return { ...state, windowType: 'sticky', noteId, note: notes.get(noteId) };
    }
    return { ...state, windowType: 'main' };
  });
  handle('app:get-state', async () => buildState());
  handle('app:version', async () => ({ version: app.getVersion(), electron: process.versions.electron }));
  handle('app:window-ready', async (event) => {
    const win = getWindowForEvent(event);
    if (win && win.__stickyType === 'sticky') {
      notes.updateSticky(win.__noteId, { open: true });
      if (tray) tray.rebuild();
    }
    return true;
  });

  handle('notes:create', async (_event, payload = {}) => {
    const settings = config.get();
    const notebookId = payload.notebookId || settings.notebookId;
    if (!notebookId) throw new Error('还没有选择用于新建便签的笔记本');
    const result = await docService.createNote({
      title: payload.title,
      notebookId,
      color: payload.color,
      markdown: payload.markdown || '',
    });
    if (result && result.note) {
      const note = notes.update(result.note.id, {
        sticky: {
          ...(result.note.sticky || {}),
          onTop: Boolean(settings.defaultOnTop),
          opacity: Number(settings.stickyOpacity) || 1,
          initialized: true,
        },
      });
      if (note) result.note = note;
    }
    broadcastNotes();
    return result;
  });
  handle('notes:attach', async (_event, payload = {}) => {
    const note = await docService.attachDoc(payload.meta, { color: payload.color });
    broadcastNotes();
    return note;
  });
  handle('notes:remove', async (_event, id) => {
    const note = notes.get(id);
    if (!note) throw new Error('便签不存在');
    if (note.kind === 'today') throw new Error('今日工作不能从列表移除');
    if (wm.getSticky(id)) wm.closeSticky(id);
    notes.remove(id);
    broadcastNotes();
    return true;
  });
  handle('notes:update', async (_event, { id, patch } = {}) => {
    if (!id || !patch) throw new Error('参数不完整');
    const allowed = {};
    if (typeof patch.pinned === 'boolean') allowed.pinned = patch.pinned;
    if (NOTE_COLOR_NAMES.includes(patch.color)) allowed.color = patch.color;
    if (Number.isFinite(patch.order)) allowed.order = patch.order;
    if (patch.sticky && typeof patch.sticky === 'object') {
      const sticky = {};
      for (const key of ['open', 'x', 'y', 'width', 'height', 'onTop', 'opacity']) {
        if (patch.sticky[key] !== undefined) sticky[key] = patch.sticky[key];
      }
      allowed.sticky = sticky;
    }
    let note;
    if (allowed.sticky) {
      note = wm.updateSticky(id, allowed.sticky);
      delete allowed.sticky;
    }
    note = notes.update(id, allowed);
    if (!note) throw new Error('便签不存在');
    wm.updateNoteWindow(note);
    broadcast('note:changed', note);
    broadcastState();
    if (tray) tray.rebuild();
    return note;
  });
  handle('notes:reorder', async (_event, ids) => {
    if (!Array.isArray(ids)) throw new Error('参数不完整');
    const result = notes.reorder(ids);
    broadcastNotes();
    return result;
  });

  handle('today:refresh', async () => {
    await docService.refreshToday({ force: true });
    broadcastNotes();
    return notes.getToday();
  });

  handle('doc:get', async (event, { noteId, options } = {}) => {
    if (!noteId) throw new Error('缺少便签 ID');
    if (isMainSender(event)) {
      wm.setActiveNote(noteId);
      if (config.get().lastNoteId !== noteId) config.set('lastNoteId', noteId);
    }
    const payload = await docService.getNoteDoc(noteId, { force: Boolean(options && options.force) });
    return payload;
  });
  handle('doc:update-block', async (_event, { noteId, payload } = {}) => {
    const result = await docService.updateBlock(noteId, payload || {});
    broadcast('doc:changed', { noteId, payload: result, reason: 'save' });
    broadcastNotes();
    return result;
  });
  handle('doc:update-item', async (_event, { noteId, payload } = {}) => {
    const result = await docService.updateItem(noteId, payload || {});
    broadcast('doc:changed', { noteId, payload: result, reason: 'save' });
    broadcastNotes();
    return result;
  });
  handle('doc:add-task', async (_event, { noteId, payload } = {}) => {
    const result = await docService.addTask(noteId, payload || {});
    broadcast('doc:changed', { noteId, payload: result, reason: 'save' });
    broadcastNotes();
    return result;
  });
  handle('doc:add-block', async (_event, { noteId, payload } = {}) => {
    const result = await docService.addBlock(noteId, payload || {});
    broadcast('doc:changed', { noteId, payload: result, reason: 'save' });
    broadcastNotes();
    return result;
  });
  handle('doc:delete-block', async (_event, { noteId, blockId } = {}) => {
    const result = await docService.deleteBlock(noteId, blockId);
    broadcast('doc:changed', { noteId, payload: result, reason: 'save' });
    broadcastNotes();
    return result;
  });
  handle('doc:rename', async (_event, { noteId, title } = {}) => {
    const result = await docService.renameNote(noteId, title);
    if (result.note) wm.updateNoteWindow(result.note);
    broadcast('doc:changed', { noteId, payload: result, reason: 'rename' });
    broadcastNotes();
    return result;
  });
  handle('week:overview', async (_event, options = {}) => docService.getWeekOverview({ force: Boolean(options && options.force) }));
  handle('doc:search', async (_event, keyword) => {
    if (connection.getStatus().state !== 'online') throw new Error('思源未连接，无法搜索文档');
    return docService.searchDocs(keyword);
  });
  handle('doc:recent', async () => {
    if (connection.getStatus().state !== 'online') throw new Error('思源未连接，无法读取文档');
    return docService.recentDocs();
  });

  handle('sticky:open', async (_event, noteId) => {
    const settings = config.get();
    const note = notes.get(noteId);
    if (note && !(note.sticky && note.sticky.initialized)) {
      notes.update(noteId, {
        sticky: {
          ...(note.sticky || {}),
          onTop: Boolean(settings.defaultOnTop),
          opacity: Number(settings.stickyOpacity) || 1,
          initialized: true,
        },
      });
    }
    wm.createSticky(noteId);
    wm.updateSticky(noteId, { open: true });
    if (tray) tray.rebuild();
    broadcastState();
    return notes.get(noteId);
  });
  handle('sticky:close', async (_event, noteId) => {
    wm.hideSticky(noteId);
    if (tray) tray.rebuild();
    broadcastState();
    return true;
  });
  handle('sticky:toggle', async (_event, noteId) => {
    const visible = wm.toggleSticky(noteId);
    if (tray) tray.rebuild();
    broadcastState();
    return visible;
  });
  handle('sticky:get', async (_event, noteId) => {
    const note = notes.get(noteId);
    if (!note) throw new Error('便签不存在');
    return { note, settings: config.publicSettings(), connection: connection.getStatus() };
  });
  handle('sticky:update', async (_event, { noteId, patch } = {}) => {
    const allowed = {};
    for (const key of ['open', 'x', 'y', 'width', 'height', 'onTop', 'opacity', 'title']) {
      if (patch && patch[key] !== undefined) allowed[key] = patch[key];
    }
    const note = wm.updateSticky(noteId, allowed);
    if (note) {
      wm.updateNoteWindow(note);
      broadcast('note:changed', note);
      broadcastState();
    }
    return note;
  });

  handle('settings:update', async (_event, patch = {}) => {
    const allowed = {};
    const keys = [
      'theme', 'accent', 'fontScale', 'noteFont', 'noteStyle', 'noteRadius', 'noteShadow', 'noteTexture', 'noteCompact',
      'refreshSeconds', 'closeToTray', 'defaultColor',
      'defaultOnTop', 'stickyOpacity', 'stickyOnStart', 'todayPrefix', 'weekPrefix', 'notebookId',
      'newNotePath', 'offlineWrite', 'autoLaunchSiYuan', 'firstRunDone', 'mainOnTop',
      'updateCheck', 'trayHintShown',
    ];
    for (const key of keys) {
      if (patch[key] !== undefined) allowed[key] = patch[key];
    }
    if (allowed.theme && !['system', 'light', 'dark'].includes(allowed.theme)) delete allowed.theme;
    if (allowed.accent && !['teal', 'blue', 'green', 'amber', 'graphite'].includes(allowed.accent)) delete allowed.accent;
    if (allowed.fontScale !== undefined) allowed.fontScale = Math.min(1.5, Math.max(0.8, Number(allowed.fontScale) || 1));
    if (allowed.noteFont && !['kai', 'sans', 'song'].includes(allowed.noteFont)) delete allowed.noteFont;
    if (allowed.noteStyle && !['paper', 'plain', 'ruled', 'grid', 'journal', 'kraft', 'sticky'].includes(allowed.noteStyle)) delete allowed.noteStyle;
    if (allowed.noteRadius !== undefined) allowed.noteRadius = Math.min(28, Math.max(0, Number(allowed.noteRadius) || 0));
    if (allowed.noteShadow && !['none', 'soft', 'strong'].includes(allowed.noteShadow)) delete allowed.noteShadow;
    if (allowed.noteTexture !== undefined) allowed.noteTexture = Boolean(allowed.noteTexture);
    if (allowed.noteCompact !== undefined) allowed.noteCompact = Boolean(allowed.noteCompact);
    if (allowed.refreshSeconds !== undefined) allowed.refreshSeconds = Math.min(300, Math.max(10, Number(allowed.refreshSeconds) || 30));
    if (allowed.stickyOpacity !== undefined) allowed.stickyOpacity = Math.min(1, Math.max(0.5, Number(allowed.stickyOpacity) || 1));
    if (allowed.defaultColor && !NOTE_COLOR_NAMES.includes(allowed.defaultColor)) delete allowed.defaultColor;
    const before = config.get();
    config.update(allowed);
    if (allowed.theme) {
      nativeTheme.themeSource = allowed.theme;
      broadcast('theme:changed', resolvedTheme());
    }
    if (allowed.mainOnTop !== undefined) wm.applyMainOnTop(allowed.mainOnTop);
    if (allowed.refreshSeconds !== undefined) wm.startRefreshLoop();
    if (allowed.todayPrefix && allowed.todayPrefix !== before.todayPrefix) {
      notes.update(notes.getToday().id, { todayResolvedDate: '' });
      docService.refreshToday({ force: true }).catch(() => {});
    }
    broadcastSettings();
    return config.publicSettings();
  });

  handle('connection:test', async () => {
    const status = await connection.probe({ quiet: false });
    await refreshAfterConnect(status.state);
    return status;
  });
  handle('connection:reconnect', async () => {
    const status = await connection.probe({ quiet: false });
    await refreshAfterConnect(status.state);
    return status;
  });
  handle('connection:set-manual', async (_event, payload = {}) => {
    config.setManualConnection({
      baseUrl: payload.baseUrl,
      token: payload.token,
      workspace: payload.workspace,
    });
    const status = await connection.probe({ quiet: false });
    await refreshAfterConnect(status.state);
    broadcastSettings();
    return status;
  });
  handle('connection:clear-manual', async () => {
    config.clearManualConnection();
    const status = await connection.probe({ quiet: false });
    await refreshAfterConnect(status.state);
    broadcastSettings();
    return status;
  });
  handle('connection:notebooks', async () => {
    return connection.refreshNotebooks();
  });
  handle('connection:launch', async () => {
    const status = await launchSiYuan();
    await refreshAfterConnect(status.state);
    return status;
  });

  handle('app:open-siyuan', async (_event, id) => {
    if (!id) throw new Error('缺少文档 ID');
    await shell.openExternal('siyuan://blocks/' + encodeURIComponent(id));
    return true;
  });
  handle('app:open-external', async (_event, url) => {
    try {
      const u = new URL(url);
      if (!['http:', 'https:', 'siyuan:', 'mailto:'].includes(u.protocol)) throw new Error('unsupported');
    } catch {
      throw new Error('链接不合法');
    }
    await shell.openExternal(url);
    return true;
  });
  handle('app:copy-text', async (_event, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });
  handle('app:open-data-folder', async () => {
    await shell.openPath(stateDir);
    return stateDir;
  });
  handle('app:export-data', async () => exportData());
  handle('app:import-data', async () => importData());
  handle('app:create-shortcut', async () => createShortcut());
  handle('app:set-auto-launch', async (_event, enabled) => {
    const openAtLogin = Boolean(enabled);
    const args = app.isPackaged ? [] : [app.getAppPath()];
    app.setLoginItemSettings({ openAtLogin, path: process.execPath, args });
    broadcastState();
    return app.getLoginItemSettings().openAtLogin;
  });
  handle('app:get-auto-launch', async () => {
    try { return app.getLoginItemSettings().openAtLogin; } catch { return false; }
  });
  handle('app:choose-color', async () => null);

  handle('window:minimize', async (event) => {
    const win = getWindowForEvent(event);
    if (win) win.minimize();
    return true;
  });
  handle('window:toggle-maximize', async (event) => {
    const win = getWindowForEvent(event);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  handle('window:hide', async (event) => {
    const win = getWindowForEvent(event);
    if (win) {
      if (win.__stickyType === 'sticky') {
        wm.hideSticky(win.__noteId);
        if (tray) tray.rebuild();
      } else {
        if (!config.get().closeToTray) {
          app.quit();
          return true;
        }
        win.hide();
        if (tray) tray.hintFirstHide();
      }
    }
    return true;
  });
  handle('window:set-on-top', async (event, onTop) => {
    const win = getWindowForEvent(event);
    if (!win) return false;
    if (win.__stickyType === 'sticky') {
      wm.updateSticky(win.__noteId, { onTop: Boolean(onTop) });
      const note = notes.get(win.__noteId);
      if (note) broadcast('note:changed', note);
      broadcastState();
    } else {
      config.set('mainOnTop', Boolean(onTop));
      win.setAlwaysOnTop(Boolean(onTop));
      broadcastState();
    }
    return Boolean(onTop);
  });
  handle('window:get-bounds', async (event) => {
    const win = getWindowForEvent(event);
    return win ? win.getBounds() : null;
  });
  handle('window:set-bounds', async (event, bounds = {}) => {
    const win = getWindowForEvent(event);
    if (!win) return null;
    const current = win.getBounds();
    const next = {
      x: Number.isFinite(bounds.x) ? Math.round(bounds.x) : current.x,
      y: Number.isFinite(bounds.y) ? Math.round(bounds.y) : current.y,
      width: Math.max(220, Math.round(Number(bounds.width) || current.width)),
      height: Math.max(180, Math.round(Number(bounds.height) || current.height)),
    };
    win.setBounds(next);
    if (win.__stickyType === 'sticky') {
      notes.updateSticky(win.__noteId, { ...next, open: true });
    }
    return next;
  });
  handle('window:open-main', async (_event, noteId) => {
    wm.showMain(noteId || '');
    return true;
  });
  handle('window:hide-sticky', async (event) => {
    const win = getWindowForEvent(event);
    if (win && win.__stickyType === 'sticky') {
      wm.hideSticky(win.__noteId);
      if (tray) tray.rebuild();
    }
    return true;
  });
}

function openTodayStickyOnStart() {
  const settings = config.get();
  const today = notes.getToday();
  if (!today) return null;
  const fresh = !today.sticky || !today.sticky.initialized;
  if (fresh) {
    notes.updateSticky(today.id, {
      open: true,
      initialized: true,
      onTop: Boolean(settings.defaultOnTop),
      opacity: Number(settings.stickyOpacity) || 1,
    });
  } else {
    notes.updateSticky(today.id, { open: true });
  }
  wm.createSticky(today.id, { show: true, focus: false });
  if (tray) tray.rebuild();
  return notes.get(today.id);
}

async function init() {
  if (initStarted) return;
  initStarted = true;
  logger = createLogger(stateDir);
  logger('starting', { version: app.getVersion(), packaged: app.isPackaged, stateDir });
  Menu.setApplicationMenu(null);
  nativeTheme.themeSource = 'system';

  config = new ConfigStore(stateDir);
  notes = new NotesStore(stateDir);
  connection = new ConnectionManager({ config, appRoot, stateDir, logger });
  docService = new DocService({
    config,
    notes,
    connection,
    cacheDir: path.join(stateDir, 'cache'),
    logger,
  });
  docService.pruneCache();
  wm = new WindowManager({
    appRoot,
    preloadPath: path.join(__dirname, '..', 'preload', 'preload.js'),
    config,
    notes,
    docService,
    logger,
    isQuitting: () => quitting,
    onMainHidden: () => { if (tray) tray.hintFirstHide(); },
  });
  tray = new TrayController({ appRoot, windowManager: wm, notes, config, logger });

  setupIpc();
  wm.createMain();
  tray.create();
  for (const note of notes.list()) {
    if (!note.sticky || !note.sticky.open) continue;
    try { wm.createSticky(note.id, { show: true, focus: false }); } catch {}
  }
  if (config.get().stickyOnStart) {
    try { openTodayStickyOnStart(); } catch (err) { logger.warn('auto sticky failed: ' + err.message); }
  }
  nativeTheme.themeSource = config.get().theme || 'system';
  registerHotkeys();
  wm.startRefreshLoop();
  startTodayWatch();
  let lastConnectionState = connection.getStatus().state;

  docService.on('note-updated', (note) => {
    wm.updateNoteWindow(note);
    broadcast('note:changed', note);
    broadcastState();
    if (tray) tray.rebuild();
  });
  docService.on('doc-updated', ({ noteId, payload }) => {
    broadcast('doc:changed', { noteId, payload, reason: 'refresh' });
  });

  connection.on('status', (status) => {
    const previous = lastConnectionState;
    lastConnectionState = status.state;
    broadcast('connection:changed', status);
    broadcastState();
    if (status.state === 'online' && previous !== 'online') {
      // SiYuan was closed or asleep: re-resolve "today" and refresh open notes.
      refreshAfterConnect(previous).catch(() => {});
    }
  });

  powerMonitor.on('resume', () => {
    connection.probe({ quiet: false })
      .then((status) => refreshAfterConnect(status.state))
      .catch(() => {});
  });

  nativeTheme.on('updated', () => {
    broadcast('theme:changed', resolvedTheme());
    broadcastState();
  });

  probePromise = connection.probe({ quiet: false })
    .then(async (status) => {
      await refreshAfterConnect(status.state);
      if (status.state !== 'online' && config.get().autoLaunchSiYuan) {
        launchSiYuan().then((s) => refreshAfterConnect(s.state)).catch((err) => logger.warn('auto launch failed: ' + err.message));
      }
      return status;
    })
    .catch((err) => logger.warn('initial probe failed: ' + err.message));

  connection.start();
  logger('started');
}

if (gotLock) {
  app.whenReady().then(init).catch((err) => {
    try {
      logger && logger.error(err);
      dialog.showErrorBox('思源便签启动失败', String(err && err.stack ? err.stack : err));
    } catch {}
    app.quit();
  });

  app.on('activate', () => {
    if (wm) wm.showMain();
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  app.on('will-quit', () => {
    quitting = true;
    try { globalShortcut.unregisterAll(); } catch {}
    if (todayWatch) clearInterval(todayWatch);
    if (connection) connection.stop();
    if (wm) wm.stopRefreshLoop();
    if (tray) tray.destroy();
  });

  app.on('window-all-closed', () => {
    // Stay in the tray. Quit explicitly from the tray menu.
  });

  process.on('uncaughtException', (err) => {
    if (logger) logger.error('uncaught', err);
  });
  process.on('unhandledRejection', (err) => {
    if (logger) logger.error('unhandled rejection', err);
  });
}

module.exports = { buildState };
