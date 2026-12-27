'use strict';

const path = require('path');
const { BrowserWindow, screen, app } = require('electron');

function clampToDisplay(bounds, display) {
  const area = display.workArea;
  const width = Math.max(260, Math.min(bounds.width || 344, area.width));
  const height = Math.max(220, Math.min(bounds.height || 430, area.height));
  let x = Number.isFinite(bounds.x) ? bounds.x : area.x + area.width - width - 24;
  let y = Number.isFinite(bounds.y) ? bounds.y : area.y + 80;
  if (x + width < area.x + 80) x = area.x;
  if (y + height < area.y + 60) y = area.y;
  if (x > area.x + area.width - 80) x = area.x + area.width - width;
  if (y > area.y + area.height - 60) y = area.y + area.height - height;
  x = Math.max(area.x, Math.min(x, area.x + area.width - width));
  y = Math.max(area.y, Math.min(y, area.y + area.height - height));
  return { x, y, width, height };
}

class WindowManager {
  constructor({ appRoot, preloadPath, config, notes, docService, logger, isQuitting, onMainHidden }) {
    this.appRoot = appRoot;
    this.preloadPath = preloadPath;
    this.config = config;
    this.notes = notes;
    this.docService = docService;
    this.log = logger || (() => {});
    this.isQuitting = isQuitting || (() => false);
    this.onMainHidden = onMainHidden || null;
    this.main = null;
    this.stickies = new Map();
    this.activeNoteId = '';
    this.pendingMainNote = '';
    this._refreshTimer = null;
    this._refreshing = false;
  }

  getMain() {
    return this.main;
  }

  _defaultMainBounds() {
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const width = Math.min(1180, Math.max(980, area.width - 160));
    const height = Math.min(780, Math.max(640, area.height - 120));
    return {
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height,
    };
  }

  _guardedMainBounds() {
    const saved = this.config.get().mainBounds;
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    let bounds = saved && Number.isFinite(saved.width) ? { ...saved } : this._defaultMainBounds();
    if (bounds.width < 940 || bounds.width > 1800) bounds.width = 1120;
    if (bounds.height < 600 || bounds.height > 1400) bounds.height = 740;
    if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || bounds.x < area.x - 50 || bounds.y < area.y - 50) {
      const def = this._defaultMainBounds();
      bounds.x = def.x;
      bounds.y = def.y;
    }
    if (bounds.x > area.x + area.width - 200) bounds.x = area.x + area.width - bounds.width;
    if (bounds.y > area.y + area.height - 200) bounds.y = area.y + area.height - bounds.height;
    return bounds;
  }

  createMain({ show = true } = {}) {
    if (this.main && !this.main.isDestroyed()) return this.main;
    const settings = this.config.get();
    const bounds = this._guardedMainBounds();
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 940,
      minHeight: 600,
      frame: false,
      backgroundColor: '#F5F6F7',
      title: '思源便签',
      icon: path.join(this.appRoot, 'assets', 'icon.ico'),
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: true,
        backgroundThrottling: false,
      },
    });
    win.setMenu(null);
    win.__stickyType = 'main';
    if (settings.mainOnTop) win.setAlwaysOnTop(true);
    if (settings.mainMaximized) win.maximize();

    win.loadFile(path.join(this.appRoot, 'src', 'renderer', 'main', 'index.html'));

    let saveTimer = null;
    const saveBounds = () => {
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) return;
      const maximized = win.isMaximized();
      const b = win.getBounds();
      if (!maximized && (b.width < 800 || b.height < 500)) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        this.config.update({
          mainBounds: b,
          mainMaximized: maximized,
          mainOnTop: win.isAlwaysOnTop(),
        });
      }, 350);
    };
    win.on('moved', saveBounds);
    win.on('resized', saveBounds);
    win.on('maximize', saveBounds);
    win.on('unmaximize', saveBounds);

    win.on('close', (event) => {
      if (this.isQuitting()) return;
      if (this.config.get().closeToTray) {
        event.preventDefault();
        win.hide();
        if (typeof this.onMainHidden === 'function') this.onMainHidden();
        return;
      }
      app.quit();
    });
    win.on('closed', () => {
      this.main = null;
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      this._openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) {
        event.preventDefault();
        this._openExternal(url);
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (this.pendingMainNote) {
        win.webContents.send('app:command', { action: 'select-note', noteId: this.pendingMainNote });
        this.pendingMainNote = '';
      }
    });

    win.once('ready-to-show', () => {
      // 启动时不抢前台焦点：与桌面便签同一口径用 showInactive。
      // 用户主动打开主窗口仍走 showMain() 里的 show() + focus()。
      if (show) win.showInactive();
    });

    this.main = win;
    return win;
  }

  _openExternal(url) {
    try {
      const u = new URL(url);
      if (['http:', 'https:', 'siyuan:', 'mailto:'].includes(u.protocol)) {
        require('electron').shell.openExternal(url);
      }
    } catch {}
  }

  showMain(noteId = '') {
    const win = this.createMain({ show: false });
    if (noteId) {
      this.activeNoteId = noteId;
      this.config.set('lastNoteId', noteId);
      if (win.webContents.isLoading()) this.pendingMainNote = noteId;
      else win.webContents.send('app:command', { action: 'select-note', noteId });
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    return win;
  }

  hideMain() {
    if (this.main && !this.main.isDestroyed()) this.main.hide();
  }

  toggleMain() {
    if (this.main && !this.main.isDestroyed() && this.main.isVisible() && this.main.isFocused()) this.hideMain();
    else this.showMain();
  }

  sendToMain(channel, payload) {
    if (this.main && !this.main.isDestroyed()) this.main.webContents.send(channel, payload);
  }

  sendCommand(command) {
    const win = this.showMain();
    const send = () => {
      if (win && !win.isDestroyed()) win.webContents.send('app:command', command);
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
    else send();
  }

  broadcast(channel, payload) {
    const seen = new Set();
    const send = (win) => {
      if (!win || win.isDestroyed() || seen.has(win.webContents.id)) return;
      seen.add(win.webContents.id);
      win.webContents.send(channel, payload);
    };
    send(this.main);
    for (const win of this.stickies.values()) send(win);
  }

  _stickyDefaultBounds(index = 0) {
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const width = 344;
    const height = 430;
    const offset = (index % 5) * 28;
    return clampToDisplay({
      x: area.x + area.width - width - 28 - offset,
      y: area.y + 76 + offset,
      width,
      height,
    }, display);
  }

  createSticky(noteId, { show = true, focus = true } = {}) {
    const note = this.notes.get(noteId);
    if (!note) return null;
    const existing = this.stickies.get(noteId);
    if (existing && !existing.isDestroyed()) {
      if (show) {
        if (focus) { existing.show(); existing.focus(); }
        else if (!existing.isVisible()) existing.showInactive();
      }
      return existing;
    }
    const stored = note.sticky || {};
    const display = screen.getPrimaryDisplay();
    let bounds = {
      x: stored.x,
      y: stored.y,
      width: stored.width || 344,
      height: stored.height || 430,
    };
    if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
      const count = [...this.stickies.values()].filter((w) => !w.isDestroyed() && w.isVisible()).length;
      bounds = this._stickyDefaultBounds(count);
    } else {
      bounds = clampToDisplay(bounds, display);
    }

    const win = new BrowserWindow({
      ...bounds,
      minWidth: 260,
      minHeight: 220,
      maxWidth: 720,
      maxHeight: 900,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      icon: path.join(this.appRoot, 'assets', 'icon.ico'),
      resizable: true,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      title: note.title || '便签',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: true,
        backgroundThrottling: false,
      },
    });
    win.setMenu(null);
    win.__stickyType = 'sticky';
    win.__noteId = noteId;
    win.setAlwaysOnTop(Boolean(stored.onTop));
    if (Number.isFinite(stored.opacity) && stored.opacity < 1) win.setOpacity(stored.opacity);

    const query = { noteId };
    win.loadFile(path.join(this.appRoot, 'src', 'renderer', 'sticky', 'index.html'), { query });

    let saveTimer = null;
    const saveBounds = () => {
      if (!win || win.isDestroyed() || win.isMinimized()) return;
      const b = win.getBounds();
      if (b.width < 200 || b.height < 160) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const live = this.notes.get(noteId);
        if (!live) return;
        this.notes.updateSticky(noteId, {
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          open: true,
        });
      }, 450);
    };
    win.on('moved', saveBounds);
    win.on('resized', saveBounds);
    win.on('show', () => {
      this.notes.updateSticky(noteId, { open: true });
    });
    win.on('close', (event) => {
      if (this.isQuitting()) return;
      event.preventDefault();
      win.hide();
      this.notes.updateSticky(noteId, { open: false });
    });
    win.on('closed', () => {
      this.stickies.delete(noteId);
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      this._openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) {
        event.preventDefault();
        this._openExternal(url);
      }
    });

    win.once('ready-to-show', () => {
      if (this.isQuitting()) return;
      if (show) {
        if (focus) win.show();
        else win.showInactive();
      }
    });

    this.stickies.set(noteId, win);
    return win;
  }

  getSticky(noteId) {
    const win = this.stickies.get(noteId);
    return win && !win.isDestroyed() ? win : null;
  }

  hideSticky(noteId) {
    const win = this.getSticky(noteId);
    if (win) {
      win.hide();
      this.notes.updateSticky(noteId, { open: false });
    }
  }

  toggleSticky(noteId) {
    const existing = this.getSticky(noteId);
    if (existing && existing.isVisible()) {
      this.hideSticky(noteId);
      return false;
    }
    this.createSticky(noteId);
    this.notes.updateSticky(noteId, { open: true });
    return true;
  }

  updateSticky(noteId, patch) {
    const note = this.notes.get(noteId);
    if (!note) return null;
    this.notes.updateSticky(noteId, patch);
    const win = this.getSticky(noteId);
    if (win) {
      if (typeof patch.onTop === 'boolean') win.setAlwaysOnTop(patch.onTop);
      if (Number.isFinite(patch.opacity)) win.setOpacity(patch.opacity);
      if (patch.title) win.setTitle(patch.title);
      if (patch.x !== undefined && patch.y !== undefined && patch.width !== undefined && patch.height !== undefined) {
        win.setBounds(clampToDisplay({
          x: patch.x,
          y: patch.y,
          width: patch.width,
          height: patch.height,
        }, screen.getDisplayMatching(win.getBounds())));
      }
    }
    return this.notes.get(noteId);
  }

  updateNoteWindow(note) {
    if (!note) return;
    const win = this.getSticky(note.id);
    if (win) {
      win.setTitle(note.title || '便签');
      if (typeof note.sticky.onTop === 'boolean') win.setAlwaysOnTop(note.sticky.onTop);
      if (Number.isFinite(note.sticky.opacity)) win.setOpacity(note.sticky.opacity);
    }
  }

  closeSticky(noteId) {
    const win = this.getSticky(noteId);
    if (win) win.destroy();
    this.stickies.delete(noteId);
    this.notes.updateSticky(noteId, { open: false });
  }

  hideAllStickies() {
    for (const [noteId, win] of this.stickies) {
      if (win && !win.isDestroyed()) {
        win.hide();
        this.notes.updateSticky(noteId, { open: false });
      }
    }
  }

  toggleAllStickies() {
    const visible = [...this.stickies.values()].filter((w) => w && !w.isDestroyed() && w.isVisible());
    if (visible.length) {
      this.hideAllStickies();
      return false;
    }
    const openNotes = this.notes.list().filter((n) => n.sticky && n.sticky.open);
    if (!openNotes.length) {
      const first = this.notes.list().find((n) => n.id !== this.notes.getToday().id) || this.notes.getToday();
      if (first) this.createSticky(first.id);
      return true;
    }
    for (const note of openNotes) this.createSticky(note.id, { focus: false });
    return true;
  }

  toggleAllStickyVisibility() {
    const wins = [...this.stickies.values()].filter((w) => w && !w.isDestroyed());
    const visible = wins.filter((w) => w.isVisible());
    if (visible.length) {
      for (const win of visible) win.hide();
      return false;
    }
    for (const [noteId] of this.stickies) {
      const win = this.getSticky(noteId);
      if (win) win.showInactive();
    }
    return true;
  }

  setActiveNote(noteId) {
    this.activeNoteId = noteId || '';
  }

  startRefreshLoop() {
    this.stopRefreshLoop();
    const seconds = Math.max(10, Number(this.config.get().refreshSeconds) || 30);
    this._refreshBase = seconds * 1000;
    this._refreshDelay = this._refreshBase;
    this._refreshTimer = setTimeout(() => this._refreshTick(), this._refreshDelay);
    if (this._refreshTimer.unref) this._refreshTimer.unref();
  }

  // 连续几轮内容都没变就把间隔拉长（最多 2 倍），一旦有变化立刻回到基准间隔。
  async _refreshTick() {
    const changed = await this.refreshOpenDocs();
    if (changed === null) {
      // 本轮没有可轮询的便签，间隔保持不变
    } else if (changed) {
      this._refreshDelay = this._refreshBase;
    } else {
      this._refreshDelay = Math.min(this._refreshDelay * 2, this._refreshBase * 2);
    }
    this._refreshTimer = setTimeout(() => this._refreshTick(), this._refreshDelay);
    if (this._refreshTimer.unref) this._refreshTimer.unref();
  }

  stopRefreshLoop() {
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = null;
  }

  async refreshOpenDocs() {
    if (this._refreshing) return null;
    if (this.isQuitting()) return null;
    const ids = new Set();
    if (this.activeNoteId) ids.add(this.activeNoteId);
    for (const [noteId, win] of this.stickies) {
      if (win && !win.isDestroyed() && win.isVisible()) ids.add(noteId);
    }
    if (!ids.size) return null;
    let changed = false;
    this._refreshing = true;
    try {
      for (const noteId of ids) {
        try {
          const payload = await this.docService.getNoteDoc(noteId, { force: false });
          if (payload && payload.changed !== false) changed = true;
          this.broadcast('doc:changed', { noteId, payload, reason: 'poll' });
        } catch (err) {
          this.log('refresh ' + noteId + ' failed: ' + err.message);
        }
      }
    } finally {
      this._refreshing = false;
    }
    return changed;
  }

  applyMainOnTop(onTop) {
    if (this.main && !this.main.isDestroyed()) this.main.setAlwaysOnTop(Boolean(onTop));
  }

  listStickyWindows() {
    return [...this.stickies.entries()].map(([noteId, win]) => ({
      noteId,
      visible: Boolean(win && !win.isDestroyed() && win.isVisible()),
    }));
  }
}

module.exports = { WindowManager, clampToDisplay };
