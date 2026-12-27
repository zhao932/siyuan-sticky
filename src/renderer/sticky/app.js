'use strict';

import { svg, NOTE_COLORS } from '../shared/icons.js';
import { escapeHtml, timeAgo, shortDate, fullDate } from '../shared/format.js';
import { BlockView } from '../shared/blocks.js';

const api = window.stickyAPI;
const COLORS = NOTE_COLORS;
const $ = (id) => document.getElementById(id);

const ACCENTS = ['teal', 'blue', 'green', 'amber', 'graphite'];

function resolveAccent(value) {
  return ACCENTS.includes(value) ? value : 'teal';
}

let state = { settings: {}, notes: [], connection: {}, notebooks: [], app: { theme: 'light' } };
let note = null;
let payload = null;
let noteId = '';
let blockView = null;
let popover = null;
let pending = null;
let unsubs = [];
let resizeState = null;

function call(promise) {
  return promise.then((res) => {
    if (!res || res.ok !== true) {
      const info = (res && res.error) || {};
      const err = new Error(info.message || '操作失败');
      Object.assign(err, info);
      throw err;
    }
    return res.data;
  });
}

function setIcon(id, name, size = 15) {
  const el = $(id);
  if (el) el.innerHTML = svg(name, size);
}

function noteTitle(n) {
  if (!n) return '便签';
  return n.kind === 'today' ? '今日工作' : (n.title || '未命名便签');
}

function stickerDate(text) {
  const source = String(text || '');
  const zh = source.match(/(\d{1,2})月(\d{1,2})日/);
  const iso = source.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  let month;
  let day;
  let weekday = (source.match(/周[一二三四五六日天]/) || [''])[0];
  if (zh) {
    month = Number(zh[1]);
    day = Number(zh[2]);
  } else if (iso) {
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else {
    const now = new Date();
    month = now.getMonth() + 1;
    day = now.getDate();
  }
  if (!weekday) {
    const now = new Date();
    const date = iso ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) : now;
    weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
  }
  return { month: `${month}月`, day: String(day), week: weekday };
}

function colorInfo(name) {
  return COLORS[name] || COLORS.butter;
}

function totalNotes() {
  return (state.notes || []).filter((n) => n.kind !== 'today').length;
}

function toast(message, type = 'info') {
  const box = document.createElement('div');
  box.className = `toast ${type === 'error' ? 'error' : ''}`;
  box.textContent = message;
  $('toasts').appendChild(box);
  setTimeout(() => {
    box.style.opacity = '0';
    setTimeout(() => box.remove(), 180);
  }, 2600);
}

function refreshVars() {
  const card = $('stickyCard');
  if (!card) return;
  requestAnimationFrame(() => {
    const cs = getComputedStyle(card);
    for (const key of ['--note-bg', '--note-bg-2', '--note-ink', '--note-muted', '--note-line', '--note-accent', '--note-tool']) {
      document.documentElement.style.setProperty(key, cs.getPropertyValue(key));
    }
  });
}

function render(forceBlocks = false) {
  const scrollTop = $('stickyBody').scrollTop;
  if (!note) {
    $('stickyTitle').textContent = '便签不存在';
    $('stickyKicker').textContent = '思源便签';
    $('stickyStatus').textContent = '无法加载';
    return;
  }
  const card = $('stickyCard');
  card.dataset.color = note.color || 'butter';
  card.dataset.kind = note.kind || 'doc';
  document.documentElement.dataset.theme = (state.app && state.app.theme) === 'dark' ? 'dark' : 'light';

  const isToday = note.kind === 'today';
  const today = payload && payload.today;
  if (isToday && today) {
    $('stickyKicker').textContent = today.isToday ? '今日' : '最近一篇';
    $('stickyTitle').textContent = today.dateLabel || noteTitle(note);
    $('stickyDate').textContent = today.weekLabel || today.docTitle || '';
  } else {
    $('stickyKicker').textContent = notebookName() || '便签';
    $('stickyDate').textContent = payload && payload.doc && payload.doc.updated
      ? `更新于 ${timeAgo(payload.doc.updated)}`
      : (note.lastSyncedAt ? timeAgo(note.lastSyncedAt) : '');
    $('stickyTitle').textContent = noteTitle(note);
  }

  const sticker = stickerDate(isToday && today ? today.dateLabel : (payload && payload.doc && payload.doc.updated) || note.lastSyncedAt);
  $('stickerMonth').textContent = sticker.month;
  $('stickerDay').textContent = sticker.day;
  $('stickerWeek').textContent = sticker.week;
  $('stickySticker').title = `${sticker.month}${sticker.day}日 ${sticker.week}`;

  const badge = $('stickyBadge');
  let badgeText = '';
  if (payload && payload.readOnly) badgeText = '只读';
  else if (isToday && payload && payload.today && !payload.today.isToday) badgeText = '最近一篇';
  else if (state.connection && state.connection.state === 'offline') badgeText = '离线';
  badge.textContent = badgeText;
  badge.classList.toggle('hidden', !badgeText);

  const progress = (payload && payload.progress) || note.progress || { done: 0, total: 0 };
  const hasProgress = Number(progress.total) > 0;
  $('stickyProgress').classList.toggle('hidden', !hasProgress);
  if (hasProgress) {
    const pct = Math.round((progress.done / progress.total) * 100);
    $('stickyProgressLabel').textContent = `已完成 ${progress.done} / ${progress.total}`;
    $('stickyProgressPct').textContent = `${pct}%`;
    $('stickyProgressBar').style.width = `${pct}%`;
  }

  const banner = $('stickyBanner');
  const offline = state.connection && state.connection.state === 'offline';
  const readOnly = payload && payload.readOnly;
  const showBanner = Boolean(readOnly || offline);
  banner.classList.toggle('hidden', !showBanner);
  if (showBanner) {
    $('stickyBannerIcon').innerHTML = svg('cloudOff', 11);
    $('stickyBannerText').textContent = readOnly ? '离线只读 · 显示缓存内容' : '思源未启动 · 正在显示缓存';
  }

  const pin = $('btnStickyPin');
  pin.classList.toggle('active', Boolean(note.sticky && note.sticky.onTop));
  pin.title = note.sticky && note.sticky.onTop ? '取消置顶' : '置顶';

  const add = $('btnStickyAddTask');
  add.disabled = !note.docId || Boolean(readOnly);
  const highlight = $('btnStickyHighlight');
  if (highlight) highlight.disabled = !note.docId || Boolean(readOnly);
  $('stickyStatus').textContent = readOnly
    ? '只读'
    : payload && payload.source === 'disk'
      ? '磁盘直读'
      : state.connection && state.connection.state === 'online'
        ? '已同步'
        : '离线';
  renderBlocks(forceBlocks);
  renderEmpty();
  refreshVars();
  if (scrollTop > 0) $('stickyBody').scrollTop = scrollTop;
}

function notebookName() {
  const nb = (state.notebooks || []).find((n) => n.id === (note && note.notebook));
  return nb ? nb.name : '';
}

function renderBlocks(force = false) {
  if (blockView.isEditing() && !force) return;
  if (!payload || !payload.blocks || !payload.blocks.length) {
    blockView.setBlocks([], { force: true });
    return;
  }
  blockView.setReadOnly(Boolean(payload.readOnly));
  blockView.setBlocks(payload.blocks, { force: true });
}

function renderEmpty() {
  const empty = $('stickyEmpty');
  const blocks = (payload && payload.blocks) || [];
  if (!payload) {
    empty.classList.add('hidden');
    return;
  }
  if (blocks.length) {
    empty.classList.add('hidden');
    return;
  }
  empty.classList.remove('hidden');
  if (!payload.doc) {
    empty.innerHTML = `<div class="empty-symbol">☀</div><div class="empty-title">${note && note.kind === 'today' ? '今天还没有日工作记录' : '还没有绑定文档'}</div><div class="empty-desc">${note && note.kind === 'today' ? '在思源里创建今天的记录后，这里会自动出现。' : '在主窗口里从思源添加一篇文档。'}</div><button data-empty="main">打开主窗口</button>`;
  } else {
    empty.innerHTML = `<div class="empty-symbol">✳</div><div class="empty-title">这篇文档还是空的</div><div class="empty-desc">点下面的「＋ 待办」开始写，内容会直接保存到思源。</div><button data-empty="add">添加待办</button>`;
  }
}

async function loadDoc(force = false) {
  if (!noteId) return;
  try {
    $('stickyStatus').textContent = '读取中…';
    const data = await call(api.getDoc(noteId, { force }));
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
  } catch (err) {
    payload = null;
    $('stickyStatus').textContent = err.readOnly ? '只读' : '读取失败';
    $('stickyEmpty').classList.remove('hidden');
    $('stickyEmpty').innerHTML = `<div class="empty-symbol">!</div><div class="empty-title">读取失败</div><div class="empty-desc">${escapeHtml(err.message || '')}</div><button data-empty="main">打开主窗口</button>`;
    $('stickyBlocks').innerHTML = '';
    $('stickyProgress').classList.add('hidden');
    const banner = $('stickyBanner');
    banner.classList.remove('hidden');
    $('stickyBannerIcon').innerHTML = svg('cloudOff', 11);
    $('stickyBannerText').textContent = err.message || '无法读取';
  }
}

function firstList() {
  return ((payload && payload.blocks) || []).find((b) => b.type === 'l' && b.list && b.list.items && b.list.items.length) || null;
}

function lastRootItem(list) {
  const items = (list && list.list && list.list.items) || [];
  return items[items.length - 1] || null;
}

function lastAnyItem(list) {
  let last = null;
  const walk = (items) => {
    for (const item of items || []) { last = item; walk(item.children); }
  };
  walk(list && list.list ? list.list.items : []);
  return last;
}

function lastBlock() {
  const blocks = (payload && payload.blocks) || [];
  return blocks[blocks.length - 1] || null;
}

async function addTask() {
  if (!payload || payload.readOnly || !note || !note.docId) return;
  const list = firstList();
  try {
    $('stickyStatus').textContent = '保存中…';
    let data;
    if (list) {
      const item = lastRootItem(list);
      data = await call(api.addTask(note.id, { listId: list.id, afterItemId: item ? item.id : '', text: '新任务' }));
    } else {
      const last = lastBlock();
      data = await call(api.addBlock(note.id, { afterId: last ? last.id : '', markdown: '- [ ] 新任务', type: 'p' }));
    }
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
    const newList = firstList() || (data.blocks || []).find((b) => b.type === 'l');
    const item = lastAnyItem(newList);
    if (item) blockView.editItem(item.id);
  } catch (err) {
    $('stickyStatus').textContent = '保存失败';
    toast(err.message, 'error');
  }
}

async function saveEdit({ kind, block, item, text, baselineHash }) {
  if (!note) throw new Error('便签不存在');
  try {
    $('stickyStatus').textContent = '保存中…';
    let data;
    if (kind === 'item') {
      data = await call(api.updateItem(note.id, { itemId: item.id, text, checked: item.checked, baselineHash }));
    } else {
      data = await call(api.updateBlock(note.id, { blockId: block.id, markdown: text, baselineHash }));
    }
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
  } catch (err) {
    $('stickyStatus').textContent = '保存失败';
    if (err.conflict) {
      toast('内容已在别处修改，正在刷新', 'error');
      loadDoc(true);
      return;
    }
    throw err;
  }
}

async function toggleItem(item, checked) {
  try {
    $('stickyStatus').textContent = '保存中…';
    const data = await call(api.updateItem(note.id, {
      itemId: item.id,
      text: item.text,
      checked,
      baselineHash: item.hash,
    }));
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
  } catch (err) {
    toast(err.message, 'error');
    renderBlocks(true);
  }
}

function confirmSticky(title, text) {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'sticky-confirm-layer';
    layer.innerHTML = `<div class="sticky-confirm">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(text)}</p>
      <div class="sticky-confirm-actions"><button data-cancel>取消</button><button class="primary" data-ok>删除</button></div>
    </div>`;
    $('stickyModalRoot').appendChild(layer);
    const finish = (value) => {
      layer.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    };
    document.addEventListener('keydown', onKey, true);
    layer.addEventListener('mousedown', (event) => {
      if (event.target === layer) finish(false);
    });
    layer.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    layer.querySelector('[data-ok]').addEventListener('click', () => finish(true));
  });
}

async function deleteEntity({ kind, item, block }) {
  if (!payload || payload.readOnly) return;
  const label = kind === 'item' ? (item.text || '这个任务') : (block.plain || '这个段落');
  const ok = await confirmSticky(kind === 'item' ? '删除这个任务？' : '删除这个段落？', `将删除「${label}」并同步到思源。`);
  if (!ok) return;
  try {
    $('stickyStatus').textContent = '保存中…';
    const data = await call(api.deleteBlock(note.id, kind === 'item' ? item.id : block.id));
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
  } catch (err) {
    toast(err.message, 'error');
    $('stickyStatus').textContent = '删除失败';
  }
}

function closePopover() {
  if (popover) {
    popover.remove();
    popover = null;
  }
}

function openPopover(anchor, html, className = '') {
  closePopover();
  const el = document.createElement('div');
  el.className = `popover ${className}`;
  el.innerHTML = html;
  document.body.appendChild(el);
  const rect = anchor.getBoundingClientRect();
  let left = rect.right - el.offsetWidth;
  let top = rect.bottom + 5;
  left = Math.max(6, Math.min(left, window.innerWidth - el.offsetWidth - 6));
  if (top + el.offsetHeight > window.innerHeight - 6) top = Math.max(6, rect.top - el.offsetHeight - 5);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  popover = el;
  setTimeout(() => {
    const onDown = (event) => {
      if (!popover) return;
      if (!popover.contains(event.target) && !anchor.contains(event.target)) {
        closePopover();
        document.removeEventListener('mousedown', onDown, true);
      }
    };
    document.addEventListener('mousedown', onDown, true);
  }, 0);
  return el;
}

function segHtml(group, options, current) {
  return `<div class="seg" data-group="${group}">${options.map(([value, label]) => `
    <button data-value="${value}" class="${String(current) === String(value) ? 'active' : ''}">${label}</button>`).join('')}</div>`;
}

function openColorMenu(anchor) {
  const html = `<div class="color-grid">${Object.entries(COLORS).map(([key, c]) => `
    <button class="color-swatch${note.color === key ? ' selected' : ''}" data-color="${key}" title="${c.label}">
      <span style="background:${c.dot}"></span>
    </button>`).join('')}</div>`;
  const el = openPopover(anchor, html);
  el.addEventListener('click', async (event) => {
    const swatch = event.target.closest('[data-color]');
    if (!swatch) return;
    closePopover();
    try {
      const updated = await call(api.updateNote(note.id, { color: swatch.dataset.color }));
      note = { ...note, ...updated };
      render();
    } catch (err) { toast(err.message, 'error'); }
  });
}

function paperLabel(value) {
  const hit = APPEARANCE_STYLES.find(([key]) => key === value);
  return hit ? hit[1] : APPEARANCE_STYLES[0][1];
}

function openAppearanceMenu(anchor) {
  const s = state.settings || {};
  const curStyle = APPEARANCE_STYLES.some(([key]) => key === s.noteStyle) ? s.noteStyle : 'paper';
  const curColor = COLORS[note.color] ? note.color : 'butter';
  const html = `
    <div class="appearance">
      <div class="appearance-block">
        <div class="appearance-label">便签颜色<span class="appearance-value" data-val="color">${COLORS[curColor].label}</span></div>
        <div class="appearance-colors">${Object.entries(COLORS).map(([key, c]) => `
          <button class="color-swatch${note.color === key ? ' selected' : ''}" data-color="${key}" title="${c.label}">
            <span style="background:linear-gradient(150deg, ${c.bg || c.dot}, ${c.bg2 || c.dot})"></span>
          </button>`).join('')}</div>
      </div>
      <div class="appearance-block">
        <div class="appearance-label">纸张模式<span class="appearance-value" data-val="paper">${paperLabel(curStyle)}</span></div>
        <div class="appearance-papers">${APPEARANCE_STYLES.map(([value, label]) => `
          <button class="paper-tile${curStyle === value ? ' active' : ''}" data-paper="${value}" title="${label}">
            <i class="paper-prev pp-${value}"></i><span>${label}</span>
          </button>`).join('')}</div>
      </div>
      <div class="appearance-row"><span class="appearance-label">字体</span>${segHtml('noteFont', APPEARANCE_FONTS, s.noteFont || 'kai')}</div>
      <div class="appearance-row"><span class="appearance-label">字号</span>${segHtml('fontScale', APPEARANCE_SCALES, Number(s.fontScale) || 1)}</div>
      <div class="appearance-row"><span class="appearance-label">圆角</span>${segHtml('noteRadius', APPEARANCE_RADII, Number(s.noteRadius === undefined ? 14 : s.noteRadius))}</div>
      <div class="appearance-row"><span class="appearance-label">阴影</span>${segHtml('noteShadow', APPEARANCE_SHADOWS, s.noteShadow || 'soft')}</div>
      <div class="appearance-row"><span class="appearance-label">纸纹</span>${segHtml('noteTexture', [['on', '开'], ['off', '关']], s.noteTexture === false ? 'off' : 'on')}</div>
      <div class="appearance-row"><span class="appearance-label">紧凑模式</span>${segHtml('noteCompact', [['on', '开'], ['off', '关']], s.noteCompact ? 'on' : 'off')}</div>
      <div class="appearance-hint">颜色属于当前这张便签；纸张、字体、字号等对所有桌面便签生效。牛皮纸使用固定的牛皮色。</div>
    </div>`;
  const el = openPopover(anchor, html, 'appearance-popover');
  el.addEventListener('click', async (event) => {
    const swatch = event.target.closest('[data-color]');
    if (swatch) {
      el.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('selected', x === swatch));
      const lab = el.querySelector('[data-val="color"]');
      if (lab && COLORS[swatch.dataset.color]) lab.textContent = COLORS[swatch.dataset.color].label;
      try {
        const updated = await call(api.updateNote(note.id, { color: swatch.dataset.color }));
        note = { ...note, ...updated };
        render();
        toast('已换颜色');
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const paper = event.target.closest('[data-paper]');
    if (paper) {
      const value = paper.dataset.paper;
      el.querySelectorAll('[data-paper]').forEach((x) => x.classList.toggle('active', x === paper));
      const lab = el.querySelector('[data-val="paper"]');
      if (lab) lab.textContent = paperLabel(value);
      try {
        const settings = await call(api.updateSettings({ noteStyle: value }));
        state.settings = { ...state.settings, ...settings };
        applyTypography();
        render();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const btn = event.target.closest('.seg button');
    if (!btn) return;
    const group = btn.closest('.seg').dataset.group;
    const raw = btn.dataset.value;
    const patch = {};
    if (group === 'noteFont') patch.noteFont = raw;
    if (group === 'fontScale') patch.fontScale = Number(raw);
    if (group === 'noteRadius') patch.noteRadius = Number(raw);
    if (group === 'noteShadow') patch.noteShadow = raw;
    if (group === 'noteTexture') patch.noteTexture = raw === 'on';
    if (group === 'noteCompact') patch.noteCompact = raw === 'on';
    btn.closest('.seg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === btn));
    try {
      const settings = await call(api.updateSettings(patch));
      state.settings = { ...state.settings, ...settings };
      applyTypography();
      render();
    } catch (err) { toast(err.message, 'error'); }
  });
}

function openMoreMenu(anchor) {
  const html = `
    <button class="menu-item" data-menu="main">${svg('external', 13)} 在主窗口打开</button>
    <button class="menu-item" data-menu="refresh">${svg('refresh', 13)} 刷新内容</button>
    <button class="menu-item" data-menu="appearance">${svg('palette', 13)} 外观设置…</button>
    <button class="menu-item" data-menu="opacity">${svg('sliders', 13)} 便签透明度</button>
    <button class="menu-item" data-menu="siyuan" ${note.docId ? '' : 'disabled'}>${svg('note', 13)} 在思源中打开</button>
    <div class="menu-sep"></div>
    <button class="menu-item" data-menu="hide">${svg('close', 13)} 藏起这张便签</button>`;
  const el = openPopover(anchor, html);
  el.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    const action = item.dataset.menu;
    closePopover();
    if (action === 'main') call(api.windowOpenMain(noteId)).catch((e) => toast(e.message, 'error'));
    if (action === 'refresh') loadDoc(true);
    if (action === 'appearance') openAppearanceMenu(anchor);
    if (action === 'opacity') openOpacityMenu(anchor);
    if (action === 'siyuan' && note.docId) call(api.openInSiYuan(note.docId)).catch((e) => toast(e.message, 'error'));
    if (action === 'hide') call(api.windowHideSticky()).catch((e) => toast(e.message, 'error'));
  });
}

function openOpacityMenu(anchor) {
  const current = (note.sticky && note.sticky.opacity) || 1;
  const html = `<div class="opacity-grid">${[1, 0.92, 0.84, 0.75].map((value) => `
    <button class="opacity-option${Math.abs(current - value) < 0.02 ? ' selected' : ''}" data-opacity="${value}">
      <span class="opacity-preview" style="opacity:${value}"></span>
      ${Math.round(value * 100)}%
    </button>`).join('')}</div>`;
  const el = openPopover(anchor, html, 'opacity-popover');
  el.addEventListener('click', async (event) => {
    const option = event.target.closest('[data-opacity]');
    if (!option) return;
    closePopover();
    try {
      const updated = await call(api.updateSticky(noteId, { opacity: Number(option.dataset.opacity) }));
      if (updated) note = { ...note, ...updated };
      render();
    } catch (err) { toast(err.message, 'error'); }
  });
}

function bindResize() {
  document.querySelectorAll('[data-resize]').forEach((handle) => {
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const dir = handle.dataset.resize;
      resizeState = { dir, lastX: event.screenX, lastY: event.screenY };
      try { handle.setPointerCapture(event.pointerId); } catch {}
    });
  });
  window.addEventListener('pointermove', (event) => {
    if (!resizeState) return;
    const dx = event.screenX - resizeState.lastX;
    const dy = event.screenY - resizeState.lastY;
    if (!dx && !dy) return;
    resizeState.lastX = event.screenX;
    resizeState.lastY = event.screenY;
    const dir = resizeState.dir;
    let w = 0;
    let h = 0;
    if (dir === 'e' || dir === 'se') w = dx;
    if (dir === 's' || dir === 'se') h = dy;
    if (w || h) {
      try { window.resizeBy(w, h); } catch {}
    }
  });
  window.addEventListener('pointerup', () => { resizeState = null; });
}

const APPEARANCE_STYLES = [['paper', '纸感'], ['plain', '素纸'], ['ruled', '横线'], ['grid', '方格'], ['journal', '手账'], ['kraft', '牛皮纸'], ['sticky', '便利贴']];
const APPEARANCE_FONTS = [['kai', '手写'], ['sans', '无衬线'], ['song', '宋体']];
const APPEARANCE_SCALES = [[0.9, '小'], [1, '标准'], [1.15, '大'], [1.3, '特大']];
const APPEARANCE_RADII = [[0, '直角'], [8, '小'], [14, '中'], [22, '大']];
const APPEARANCE_SHADOWS = [['none', '无'], ['soft', '轻柔'], ['strong', '立体']];

function applyTypography() {
  const settings = state.settings || {};
  const font = ['kai', 'sans', 'song'].includes(settings.noteFont) ? settings.noteFont : 'kai';
  const style = ['paper', 'plain', 'ruled', 'grid', 'journal', 'kraft', 'sticky'].includes(settings.noteStyle) ? settings.noteStyle : 'paper';
  const scale = Math.min(1.35, Math.max(0.85, Number(settings.fontScale) || 1));
  const radius = [0, 8, 14, 22].includes(Number(settings.noteRadius)) ? Number(settings.noteRadius) : 14;
  const shadow = ['none', 'soft', 'strong'].includes(settings.noteShadow) ? settings.noteShadow : 'soft';
  document.documentElement.dataset.noteFont = font;
  document.documentElement.dataset.noteStyle = style;
  document.documentElement.dataset.accent = resolveAccent(settings.accent);
  document.documentElement.dataset.noteRadius = String(radius);
  document.documentElement.dataset.noteShadow = shadow;
  document.documentElement.dataset.noteTexture = settings.noteTexture === false ? 'off' : 'on';
  document.documentElement.dataset.noteCompact = settings.noteCompact ? 'on' : 'off';
  document.documentElement.style.setProperty('--note-font-scale', String(scale));
}

function applyState(next) {
  state = { ...state, ...next };
  if (!note && next.note) note = next.note;
  if (next.app && next.app.theme) document.documentElement.dataset.theme = next.app.theme;
  applyTypography();
  render();
}

function subscribe() {
  unsubs.push(api.on('state:changed', (next) => {
    state = { ...state, ...next };
    if (note) {
      const fresh = (state.notes || []).find((n) => n.id === note.id);
      if (fresh) note = { ...note, ...fresh };
    }
    render();
  }));
  unsubs.push(api.on('note:changed', (updated) => {
    if (!updated || updated.id !== noteId) return;
    const previousDocId = (note && note.docId) || '';
    note = { ...note, ...updated };
    if (updated.docId && updated.docId !== previousDocId) loadDoc(true);
    else render();
  }));
  unsubs.push(api.on('notes:changed', (notes) => {
    state.notes = notes || state.notes;
    const fresh = (state.notes || []).find((n) => n.id === noteId);
    if (fresh) {
      const previousDocId = (note && note.docId) || '';
      note = { ...note, ...fresh };
      if (fresh.docId && fresh.docId !== previousDocId) loadDoc(true);
      else render();
    }
  }));
  unsubs.push(api.on('doc:changed', ({ noteId: id, payload: data }) => {
    if (id !== noteId || !data) return;
    if (blockView.isEditing()) { pending = data; $('stickyStatus').textContent = '有更新'; return; }
    payload = data;
    if (data.note) note = { ...note, ...data.note };
    render(true);
  }));
  unsubs.push(api.on('connection:changed', (status) => {
    state.connection = status;
    render();
    if (status.state === 'online' && payload && payload.readOnly) loadDoc(true);
  }));
  unsubs.push(api.on('settings:changed', (settings) => {
    state.settings = { ...state.settings, ...settings };
    applyTypography();
    render();
  }));
  unsubs.push(api.on('theme:changed', (theme) => {
    state.app.theme = theme;
    document.documentElement.dataset.theme = theme;
    render();
  }));
  unsubs.push(api.on('app:toast', (payload) => {
    if (payload && payload.message) toast(payload.message, payload.type || 'info');
  }));
}

async function init() {
  blockView = new BlockView($('stickyBlocks'), {
    onSaveEdit: saveEdit,
    onToggle: toggleItem,
    onDelete: deleteEntity,
    onLink: (url) => {
      if (url.startsWith('siyuan://')) {
        const id = url.split('/').pop();
        if (id) call(api.openInSiYuan(id)).catch((e) => toast(e.message, 'error'));
      } else {
        call(api.openExternal(url)).catch((e) => toast(e.message, 'error'));
      }
    },
  });

  setIcon('btnStickyMain', 'external', 14);
  setIcon('btnStickyPin', 'pin', 14);
  setIcon('btnStickyColor', 'palette', 14);
  setIcon('btnStickyMore', 'more', 15);
  setIcon('btnStickyClose', 'x', 13);
  setIcon('btnStickyRefresh', 'refresh', 13);
  setIcon('stickyBannerIcon', 'cloudOff', 11);

  $('btnStickyMain').addEventListener('click', () => call(api.windowOpenMain(noteId)).catch((e) => toast(e.message, 'error')));
  $('btnStickyPin').addEventListener('click', async () => {
    try {
      const onTop = !(note.sticky && note.sticky.onTop);
      const updated = await call(api.updateSticky(noteId, { onTop }));
      if (updated) note = { ...note, ...updated };
      render();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('btnStickyColor').addEventListener('click', (event) => openAppearanceMenu(event.currentTarget));
  $('btnStickyMore').addEventListener('click', (event) => openMoreMenu(event.currentTarget));
  $('btnStickyClose').addEventListener('click', () => call(api.closeSticky(noteId)).catch((e) => toast(e.message, 'error')));
  $('btnStickyAddTask').addEventListener('click', addTask);
  const highlightBtn = $('btnStickyHighlight');
  highlightBtn.addEventListener('mousedown', (event) => event.preventDefault());
  highlightBtn.addEventListener('click', () => {
    if (!blockView.markSelection()) toast('双击要标记的文字，选中后再点荧光笔');
  });
  $('btnStickyRefresh').addEventListener('click', () => loadDoc(true));
  $('stickyBannerAction').addEventListener('click', () => call(api.windowOpenMain(noteId)).catch((e) => toast(e.message, 'error')));
  $('stickyTitle').addEventListener('dblclick', () => call(api.windowOpenMain(noteId)).catch((e) => toast(e.message, 'error')));
  $('stickyEmpty').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-empty]');
    if (!btn) return;
    if (btn.dataset.empty === 'add') addTask();
    else call(api.windowOpenMain(noteId)).catch((e) => toast(e.message, 'error'));
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (popover) { closePopover(); return; }
      if (blockView.isEditing()) return;
      call(api.windowHideSticky()).catch(() => {});
    }
  });

  bindResize();
  subscribe();

  const query = new URLSearchParams(window.location.search);
  noteId = query.get('noteId') || '';
  if (!noteId) {
    $('stickyTitle').textContent = '便签参数丢失';
    return;
  }
  try {
    const boot = await call(api.bootstrap());
    state = { ...state, ...boot };
    note = boot.note || (state.notes || []).find((n) => n.id === noteId) || null;
    if (!note) throw new Error('便签不存在');
    document.documentElement.dataset.theme = (state.app && state.app.theme) || 'light';
    applyTypography();
    render();
    await loadDoc(true);
    call(api.ready()).catch(() => {});
  } catch (err) {
    $('stickyTitle').textContent = '无法打开便签';
    $('stickyKicker').textContent = '思源便签';
    $('stickyStatus').textContent = err.message || '加载失败';
    $('stickyEmpty').classList.remove('hidden');
    $('stickyEmpty').innerHTML = `<div class="empty-symbol">!</div><div class="empty-title">无法打开</div><div class="empty-desc">${escapeHtml(err.message || '')}</div>`;
  }
}

window.addEventListener('DOMContentLoaded', init);

