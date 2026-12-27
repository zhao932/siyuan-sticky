'use strict';

const path = require('path');
const { Tray, Menu, nativeImage, app, shell } = require('electron');

class TrayController {
  constructor({ appRoot, windowManager, notes, config, logger }) {
    this.appRoot = appRoot;
    this.wm = windowManager;
    this.notes = notes;
    this.config = config;
    this.log = logger || (() => {});
    this.tray = null;
  }

  create() {
    if (this.tray) return this.tray;
    const iconPath = path.join(this.appRoot, 'assets', 'tray.png');
    let image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) image = nativeImage.createEmpty();
    this.tray = new Tray(image);
    this.tray.setToolTip('思源便签');
    this.tray.on('click', () => this.wm.toggleMain());
    this.tray.on('double-click', () => this.wm.showMain());
    this.rebuild();
    return this.tray;
  }

  rebuild() {
    if (!this.tray) return;
    const openMap = new Map(this.wm.listStickyWindows().map((x) => [x.noteId, x.visible]));
    const notes = this.notes.list();
    const stickyItems = notes.map((note) => ({
      label: note.kind === 'today' ? '今日工作' : (note.title || '未命名便签'),
      type: 'checkbox',
      checked: Boolean(openMap.get(note.id)),
      click: () => {
        const visible = this.wm.toggleSticky(note.id);
        this.rebuild();
        return visible;
      },
    }));
    if (!stickyItems.length) stickyItems.push({ label: '还没有便签', enabled: false });

    const template = [
      {
        label: '打开思源便签',
        click: () => this.wm.showMain(),
      },
      {
        label: '新建便签',
        click: () => {
          this.wm.sendCommand({ action: 'new-note' });
        },
      },
      {
        label: '今日工作',
        click: () => this.wm.showMain(this.notes.getToday().id),
      },
      { type: 'separator' },
      {
        label: '桌面便签',
        submenu: stickyItems,
      },
      {
        label: '显示 / 隐藏全部便签',
        click: () => {
          this.wm.toggleAllStickyVisibility();
          this.rebuild();
        },
      },
      { type: 'separator' },
      {
        label: '设置…',
        click: () => {
          this.wm.sendCommand({ action: 'open-settings' });
        },
      },
      {
        label: '打开数据文件夹',
        click: () => shell.openPath(this.config.getStateDir()),
      },
      { type: 'separator' },
      {
        label: '退出思源便签',
        click: () => app.quit(),
      },
    ];
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  hintFirstHide() {
    if (!this.tray) return;
    const settings = this.config.get();
    if (settings.trayHintShown) return;
    this.config.set('trayHintShown', true);
    try {
      this.tray.displayBalloon({
        title: '思源便签还在运行',
        content: '窗口已隐藏到系统托盘，点托盘图标可以叫回来。',
        iconType: 'info',
      });
    } catch {}
  }

  destroy() {
    if (this.tray) this.tray.destroy();
    this.tray = null;
  }
}

module.exports = { TrayController };
