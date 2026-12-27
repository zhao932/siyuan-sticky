'use strict';

import { svg, NOTE_COLORS } from '../shared/icons.js';
import {
  escapeHtml, timeAgo, fullDate, progressLabel, debounce, shortDate, emojiInText,
} from '../shared/format.js';
import { BlockView } from '../shared/blocks.js';

const api = window.stickyAPI;
const COLORS = NOTE_COLORS;
const $ = (id) => document.getElementById(id);

const ACCENTS = {
  teal: { label: '黛青' },
  blue: { label: '墨蓝' },
  green: { label: '松绿' },
  amber: { label: '暖赭' },
  graphite: { label: '石墨' },
};

function resolveAccent(value) {
  return Object.prototype.hasOwnProperty.call(ACCENTS, value) ? value : 'teal';
}

function applyAccent(value) {
  document.documentElement.dataset.accent = resolveAccent(value);
}

let state = {
  settings: {},
  notes: [],
  today: null,
  connection: { state: 'checking' },
  notebooks: [],
  app: { theme: 'light', firstRun: false },
};
let currentNoteId = '';
let currentDoc = null;
let loadSeq = 0;
let blockView = null;
let searchQuery = '';
let popover = null;
let modalStack = [];
let settingsOverlay = null;
let onboardingEl = null;
let pendingPayload = null;
let lastDocError = null;
let titleEditing = false;
let dragNoteId = '';
let unsubs = [];
let weekState = { open: false, data: null, fromWeek: false };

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

function setIcon(target, name, size = 18) {
  const el = typeof target === 'string' ? $(target) : target;
  if (!el) return;
  el.innerHTML = svg(name, size);
}

function colorInfo(name) {
  return COLORS[name] || COLORS.butter;
}

function noteById(id) {
  return (state.notes || []).find((n) => n.id === id) || null;
}

function noteByDocId(docId) {
  return (state.notes || []).find((n) => n.docId === docId) || null;
}

function noteEmoji(note) {
  if (!note) return '🗒';
  const icon = note.icon || '';
  let iconEmoji = '';
  if (icon && /\p{Extended_Pictographic}/u.test(icon)) iconEmoji = icon;
  else if (/^[0-9a-f]{4,6}$/i.test(icon)) {
    try { iconEmoji = String.fromCodePoint(parseInt(icon, 16)); } catch {}
  }
  const titleEmoji = emojiInText(note.title || note.todayDocTitle || '');
  if (iconEmoji && !['📄', '🗒'].includes(iconEmoji)) return iconEmoji;
  if (titleEmoji) return titleEmoji;
  return iconEmoji || (note.kind === 'today' ? '📅' : '🗒');
}

function noteTitle(note) {
  if (!note) return '未命名';
  if (note.kind === 'today') return '今日工作';
  return note.title || '未命名';
}

function noteSnippet(note) {
  if (!note) return '';
  return String(note.snippet || '').replace(/\s+/g, ' ').trim();
}

function totalNotes() {
  return (state.notes || []).filter((n) => n.kind !== 'today').length;
}

function activeNote() {
  return noteById(currentNoteId) || (currentDoc && currentDoc.note) || null;
}

function formatLocalDate(date = new Date()) {
  const week = ['日', '一', '二', '三', '四', '五', '六'];
  return `${date.getMonth() + 1}月${date.getDate()}日 周${week[date.getDay()]}`;
}

function debounceSearch() {
  return debounce(() => {
    renderSidebar();
  }, 80);
}

// ---------------------------------------------------------------- rendering

function applyState(next) {
  if (!next) return;
  state = { ...state, ...next };
  if (!state.connection) state.connection = { state: 'checking' };
  if (!Array.isArray(state.notes)) state.notes = [];
  if (state.settings && state.settings.fontScale) {
    document.documentElement.style.setProperty('--block-font-size', `${15.5 * Number(state.settings.fontScale || 1)}px`);
  }
  setTheme(state.app && state.app.theme ? state.app.theme : (state.settings && state.settings.theme) || 'light');
  applyAccent(state.settings && state.settings.accent);
  renderTitlebar();
  renderSidebar();
  renderToday();
  renderHeader();
  renderBanner();
  renderFootStatus();
  if (state.app && state.app.firstRun && !onboardingEl) showOnboarding();
  if (onboardingEl) updateOnboarding();
}

function setTheme(theme) {
  const value = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = value;
  document.documentElement.style.background = value === 'dark' ? '#16181b' : '#f5f6f7';
}

function renderTitlebar() {
  const conn = state.connection || {};
  const pill = $('connPill');
  const label = $('connLabel');
  pill.classList.remove('online', 'offline', 'checking');
  if (conn.state === 'online') {
    pill.classList.add('online');
    label.textContent = '已连接思源';
  } else if (conn.state === 'disk') {
    pill.classList.add('online');
    label.textContent = '磁盘直读';
  } else if (conn.state === 'checking') {
    pill.classList.add('checking');
    label.textContent = '正在连接…';
  } else {
    pill.classList.add('offline');
    label.textContent = '思源未连接';
  }
  pill.title = conn.state === 'online'
    ? `已连接 ${conn.baseUrl || ''} · 点击测试连接`
    : '点击重新连接 / 启动思源';

  const pin = $('btnMainPin');
  pin.classList.toggle('active', Boolean(state.settings && state.settings.mainOnTop));
  setIcon($('btnWeek'), 'calendar', 16);
  setIcon(pin, 'pin', 16);
  pin.title = state.settings && state.settings.mainOnTop ? '取消窗口置顶' : '窗口置顶';

  const dark = (state.app && state.app.theme) === 'dark';
  setIcon($('btnTheme'), dark ? 'sun' : 'moon', 17);
  $('btnTheme').title = dark ? '切换到浅色' : '切换到深色';
  setIcon($('btnSettings'), 'settings', 17);
  setIcon($('btnFootSettings'), 'settings', 16);
  setIcon($('btnMin'), 'minimize', 15);
  setIcon($('btnMax'), 'maximize', 14);
  setIcon($('btnClose'), 'close', 15);
  setIcon($('btnQuickSearch'), 'search', 16);
  setIcon($('searchWrapIcon'), 'search', 15);
}

function renderSidebar() {
  const all = (state.notes || []).filter((n) => n.kind !== 'today');
  const q = searchQuery.trim().toLowerCase();
  const match = (n) => !q
    || noteTitle(n).toLowerCase().includes(q)
    || noteSnippet(n).toLowerCase().includes(q)
    || String(n.hpath || '').toLowerCase().includes(q);

  const sorted = all.slice().sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
    const ao = Number.isFinite(a.order) ? a.order : 9999;
    const bo = Number.isFinite(b.order) ? b.order : 9999;
    if (ao !== bo) return ao - bo;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });
  const pinned = sorted.filter((n) => n.pinned && match(n));
  const regular = sorted.filter((n) => !n.pinned && match(n));
  const total = totalNotes();
  $('noteCount').textContent = String(total);
  $('pinnedSection').classList.toggle('hidden', !sorted.some((n) => n.pinned));
  $('pinnedCount').textContent = sorted.filter((n) => n.pinned).length ? String(sorted.filter((n) => n.pinned).length) : '';
  $('allCount').textContent = regular.length ? String(regular.length) : '';
  $('pinnedList').innerHTML = pinned.map(noteItemHtml).join('');
  $('allList').innerHTML = regular.map(noteItemHtml).join('');

  const nothing = all.length === 0;
  $('sidebarEmpty').classList.toggle('hidden', all.length > 0);
  if (!all.length) {
    $('sidebarEmpty').innerHTML = `<div class="empty-mark">✳</div><p>还没有便签</p><span>从思源添加一篇文档，或新建一张便签。</span>`;
  } else if (!pinned.length && !regular.length) {
    $('sidebarEmpty').classList.remove('hidden');
    $('sidebarEmpty').innerHTML = `<div class="empty-mark">⌕</div><p>没有找到「${escapeHtml(searchQuery)}」</p><span>换个关键词试试。</span>`;
  }
  if (nothing) {
    $('pinnedSection').classList.add('hidden');
  }
  bindNoteDrag();
}

function noteItemHtml(note) {
  const color = colorInfo(note.color);
  const active = note.id === currentNoteId;
  const progress = note.progress || { done: 0, total: 0 };
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const sticky = note.sticky && note.sticky.open;
  const emoji = noteEmoji(note);
  const snippet = noteSnippet(note) || (note.docId ? '还没有内容' : '还没有绑定文档');
  const stamp = note.lastSyncedAt || note.updatedAt || note.createdAt;
  return `<div class="note-item${active ? ' active' : ''}" data-note-id="${escapeHtml(note.id)}" draggable="true" style="--dot:${color.dot}">
    <span class="note-rail"></span>
    <div class="note-content">
      <div class="note-title-row">
        <div class="note-title"><span class="note-emoji">${escapeHtml(emoji)}</span>${escapeHtml(noteTitle(note))}</div>
        ${sticky ? `<span class="note-sticky-mark" title="已贴到桌面">${svg('sticky', 12)}</span>` : ''}
      </div>
      <div class="note-snippet">${escapeHtml(snippet)}</div>
      <div class="note-meta-row">
        ${progress.total ? `<span class="note-progress"><span class="note-progress-bar"><i style="width:${pct}%"></i></span>${progress.done}/${progress.total}</span><span>·</span>` : ''}
        <span>${escapeHtml(timeAgo(stamp) || '刚刚')}</span>
      </div>
    </div>
    <button class="note-more" data-more="${escapeHtml(note.id)}" title="便签操作">${svg('more', 14)}</button>
  </div>`;
}

function renderToday() {
  const t = state.today || (state.notes || []).find((n) => n.kind === 'today');
  const card = $('todayCard');
  if (!t) {
    $('todayKicker').textContent = '今日工作';
    $('todayDate').textContent = formatLocalDate();
    $('todayDoc').textContent = '正在读取…';
    return;
  }
  const progress = t.progress || { done: 0, total: 0 };
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  $('todayKicker').textContent = '今日工作';
  $('todayDate').textContent = t.todayDateLabel || formatLocalDate();
  $('todayRing').style.setProperty('--p', String(pct));
  $('todayRing').querySelector('span').textContent = progress.total ? `${progress.done}/${progress.total}` : '—';
  $('todayWeek').textContent = t.todayWeekLabel || '日工作记录';
  $('todayDoc').textContent = t.todayDocTitle || (t.docId ? '已绑定日工作记录' : '今天还没有记录');
  const stateEl = $('todayState');
  stateEl.classList.remove('stale');
  if (t.todayIsToday) {
    stateEl.textContent = '今日';
  } else if (t.docId) {
    stateEl.textContent = '最近一篇';
    stateEl.classList.add('stale');
  } else {
    stateEl.textContent = '未创建';
    stateEl.classList.add('stale');
  }
  card.classList.toggle('active', currentNoteId === t.id);
}

function renderHeader() {
  const note = activeNote();
  const doc = currentDoc && currentDoc.doc;
  if (!note) {
    $('docTitle').textContent = '选择一篇便签';
    $('docCrumb').innerHTML = '<span class="crumb-notebook">思源便签</span><span class="crumb-sep">/</span><span class="crumb-path">从左边开始</span>';
    $('docMeta').innerHTML = '<span>从左侧选择一篇便签，或从思源添加文档。</span>';
    $('btnSticky').disabled = true;
    $('btnDocPin').disabled = true;
    $('btnDocColor').disabled = true;
    $('btnOpenSiYuan').disabled = true;
    $('btnSticky').classList.remove('hidden');
    $('btnDocPin').classList.remove('hidden');
    $('btnDocColor').classList.remove('hidden');
    $('btnDocMore').classList.remove('hidden');
    $('btnAttach').classList.add('hidden');
    $('btnWeekBack').classList.add('hidden');
    return;
  }
  if (!titleEditing) $('docTitle').textContent = noteTitle(note);
  const notebook = (state.notebooks || []).find((n) => n.id === (doc?.notebook || note.notebook));
  const notebookName = notebook ? notebook.name : '思源笔记本';
  const hpath = (doc && doc.hpath) || note.hpath || '';
  const crumbPath = hpath ? hpath.replace(/^\//, '') : (note.docId ? '文档' : '未绑定文档');
  $('docCrumb').innerHTML = `<span class="crumb-notebook">${escapeHtml(notebookName)}</span><span class="crumb-sep">/</span><span class="crumb-path">${escapeHtml(crumbPath)}</span>`;

  const meta = [];
  if (doc && doc.updated) meta.push(`<span>更新于 ${escapeHtml(fullDate(doc.updated) || timeAgo(doc.updated))}</span>`);
  if (currentDoc && currentDoc.today && currentDoc.today.isToday) meta.push('<span class="meta-tag">今日记录</span>');
  if (currentDoc && currentDoc.readOnly) meta.push(`<span class="meta-source">${svg('lock', 11)} ${currentDoc.source === 'disk' ? '磁盘只读' : '缓存只读'}</span>`);
  const tags = (doc && doc.tags) || note.tags || [];
  if (tags.length) {
    for (const tag of tags.slice(0, 3)) meta.push(`<span class="meta-tag">${escapeHtml(tag)}</span>`);
    if (tags.length > 3) meta.push(`<span class="meta-tag">+${tags.length - 3}</span>`);
  }
  $('docMeta').innerHTML = meta.join('<span class="meta-dot"></span>');

  const pin = $('btnDocPin');
  pin.disabled = false;
  pin.classList.toggle('active', Boolean(note.pinned));
  setIcon(pin, note.pinned ? 'pinOff' : 'pin', 16);
  pin.title = note.pinned ? '取消置顶' : '置顶便签';

  const sticky = $('btnSticky');
  sticky.disabled = !note.docId;
  sticky.classList.toggle('active', Boolean(note.sticky && note.sticky.open));
  setIcon(sticky.querySelector('.pill-icon') || $('stickyIcon'), 'sticky', 14);
  $('stickyLabel').textContent = note.sticky && note.sticky.open ? '已贴桌面' : '贴到桌面';

  const color = $('btnDocColor');
  color.disabled = false;
  setIcon(color, 'palette', 16);
  color.style.color = colorInfo(note.color).dot;

  const open = $('btnOpenSiYuan');
  open.disabled = !note.docId;
  setIcon(open, 'external', 15);
  setIcon($('btnDocMore'), 'more', 17);

  const virtual = Boolean(note.virtual);
  $('btnSticky').classList.toggle('hidden', virtual);
  $('btnDocPin').classList.toggle('hidden', virtual);
  $('btnDocColor').classList.toggle('hidden', virtual);
  $('btnDocMore').classList.toggle('hidden', virtual);
  $('btnAttach').classList.toggle('hidden', !virtual);
  $('btnWeekBack').classList.toggle('hidden', !weekState.fromWeek);
}

function renderBanner() {
  const banner = $('offlineBanner');
  const conn = state.connection || {};
  const doc = currentDoc;
  let show = false;
  let text = '';
  let action = '';
  let mode = '';
  if (conn.state === 'sleeping') return;
  if (doc && doc.source === 'cache') {
    show = true;
    text = '思源离线 · 正在显示上次缓存的内容，当前只读。';
    action = '重新连接';
    mode = 'retry';
  } else if (doc && doc.source === 'disk') {
    show = true;
    text = doc.readOnly
      ? '思源未启动 · 正在从磁盘直接读取，当前只读。'
      : '思源未启动 · 已开启磁盘直写，改动会直接写入思源。';
    action = '启动思源';
    mode = 'launch';
  } else if (conn.state === 'offline') {
    show = true;
    text = '思源未启动。可以启动思源；离线阅读需要本地缓存。';
    action = '启动思源';
    mode = 'launch';
  } else if (conn.state === 'checking') {
    show = false;
  }
  banner.classList.toggle('hidden', !show);
  if (!show) return;
  setIcon($('offlineIcon'), 'cloudOff', 15);
  $('offlineText').textContent = text;
  $('offlineAction').textContent = action;
  $('offlineAction').dataset.mode = mode;
}

function renderFootStatus() {
  const conn = state.connection || {};
  const el = $('footStatus');
  el.classList.remove('online', 'offline', 'disk');
  let text = '正在连接思源…';
  if (conn.state === 'online') {
    el.classList.add('online');
    text = conn.version ? `已连接思源 ${conn.version}` : '已连接思源';
  } else if (conn.state === 'disk') {
    el.classList.add('disk');
    text = '思源未启动 · 磁盘直读';
  } else if (conn.state === 'offline') {
    el.classList.add('offline');
    text = '思源未启动';
  }
  $('footStatusText').textContent = text;
}

function setDocStatus(kind, text) {
  const el = $('docStatus');
  el.classList.remove('saving', 'error');
  if (kind) el.classList.add(kind);
  el.innerHTML = `<span class="status-dot"></span><span>${escapeHtml(text)}</span>`;
}

function setAddEnabled(enabled) {
  for (const id of ['btnAddTask', 'btnAddText', 'btnAddHeading', 'btnHighlight']) {
    const btn = $(id);
    btn.disabled = !enabled;
    btn.classList.toggle('disabled', !enabled);
  }
}

function mergeNote(note) {
  if (!note || !note.id) return;
  if (note.virtual) return;
  const idx = state.notes.findIndex((n) => n.id === note.id);
  if (idx >= 0) state.notes[idx] = { ...state.notes[idx], ...note };
  else state.notes.push(note);
  if (note.kind === 'today') state.today = { ...(state.today || {}), ...note };
}

function applyDoc(payload) {
  if (!payload) return;
  const previousId = currentDoc && currentDoc.note && currentDoc.note.id;
  currentDoc = payload;
  lastDocError = null;
  pendingPayload = null;
  const note = payload.note;
  if (note) mergeNote(note);
  blockView.setReadOnly(Boolean(payload.readOnly));
  blockView.setBlocks(payload.blocks || [], { force: true });
  renderHeader();
  renderSidebar();
  renderToday();
  renderBanner();
  renderFootStatus();
  renderEmpty();
  setAddEnabled(Boolean(note && note.docId) && !payload.readOnly);
  const sourceText = payload.readOnly
    ? (payload.source === 'disk' ? '只读 · 磁盘直读' : '只读 · 缓存')
    : `已同步${payload.fetchedAt ? ' · ' + timeAgo(payload.fetchedAt) : ''}`;
  setDocStatus(payload.readOnly ? 'error' : '', sourceText);
  if (previousId !== (note && note.id)) {
    $('docScroll').scrollTop = 0;
  }
}

function renderEmpty() {
  const empty = $('docEmpty');
  const blocks = (currentDoc && currentDoc.blocks) || [];
  const note = activeNote();
  let show = false;
  let html = '';
  if (lastDocError) {
    show = true;
    html = `<div class="empty-glyph">!</div><h2>这篇便签暂时读不出来</h2><p>${escapeHtml(lastDocError.message || String(lastDocError))}</p><div class="empty-actions"><button class="btn primary" data-empty="reload">重试</button><button class="btn" data-empty="open-siyuan">在思源打开</button></div>`;
  } else if (!currentDoc) {
    show = true;
    html = `<div class="empty-glyph">…</div><h2>正在读取</h2><p>稍等一下。</p>`;
  } else if (!currentDoc.doc) {
    show = true;
    if (note && note.kind === 'today') {
      html = `<div class="empty-glyph">☀</div><h2>今天还没有日工作记录</h2><p>在思源里创建「${escapeHtml(state.settings.todayPrefix || '日工作记录')}」后，这里会自动出现；也可以在设置里调整匹配前缀。</p><div class="empty-actions"><button class="btn primary" data-empty="reload">刷新</button><button class="btn" data-empty="open-siyuan">打开思源</button></div>`;
    } else {
      html = `<div class="empty-glyph">🗒</div><h2>还没有绑定文档</h2><p>这张便签还没有关联思源文档。从左侧「从思源添加」选一篇文档。</p><div class="empty-actions"><button class="btn primary" data-empty="pick-doc">添加文档</button></div>`;
    }
  } else if (!blocks.length) {
    show = true;
    html = `<div class="empty-glyph">✳</div><h2>这篇文档还是空的</h2><p>从下面的「＋」添加第一段文字，或者直接在思源里写，这边会自动同步。</p><div class="empty-actions"><button class="btn primary" data-empty="add-first">写第一段</button><button class="btn" data-empty="reload">刷新</button></div>`;
  }
  empty.classList.toggle('hidden', !show);
  $('docBlocks').classList.toggle('hidden', show && !blocks.length);
  if (show) empty.innerHTML = html;
}

// ---------------------------------------------------------------- week view

function showWeekView() {
  weekState.open = true;
  $('weekView').classList.remove('hidden');
  $('docHead').classList.add('hidden');
  $('docScroll').classList.add('hidden');
  $('docFoot').classList.add('hidden');
  loadWeekOverview();
}

function showDocArea() {
  weekState.open = false;
  $('weekView').classList.add('hidden');
  $('docHead').classList.remove('hidden');
  $('docScroll').classList.remove('hidden');
  $('docFoot').classList.remove('hidden');
}

async function loadWeekOverview() {
  const list = $('weekList');
  const sub = $('weekSub');
  sub.textContent = '正在读取本周的日工作记录…';
  list.innerHTML = '<div class="skeleton-line" style="width:42%"></div><div class="skeleton-line"></div><div class="skeleton-line" style="width:78%"></div>';
  try {
    const data = await call(api.getWeekOverview({ force: true }));
    weekState.data = data;
    renderWeek(data);
  } catch (err) {
    sub.textContent = err.message || '读取失败';
    list.innerHTML = '';
  }
}

function renderWeek(data) {
  const days = data.days || [];
  let done = 0;
  let total = 0;
  let created = 0;
  for (const day of days) {
    if (!day.doc) continue;
    created += 1;
    done += (day.progress && day.progress.done) || 0;
    total += (day.progress && day.progress.total) || 0;
  }
  const range = `${data.startMonth}.${data.startDay}–${data.endMonth}.${data.endDay}`;
  $('weekTitle').textContent = '本周概览';
  $('weekSub').textContent = `${data.weekName || '本周'} · ${range} · 已写 ${created}/7 天 · 完成 ${done}/${total} 条`;
  $('weekList').innerHTML = days.map((day) => {
    const p = day.progress || { done: 0, total: 0 };
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    const doc = day.doc;
    const meta = doc ? (doc.hpath || '').replace(/^\//, '') : '这一天还没有写记录';
    return `<button class="week-row${day.isToday ? ' today' : ''}${doc ? '' : ' empty'}" data-doc-id="${doc ? doc.id : ''}" data-note-id="${day.noteId || ''}">
      <span class="week-date"><span class="week-day">${escapeHtml(day.weekday)}</span><span class="week-md">${day.month}.${day.day}</span></span>
      <span class="week-main"><span class="week-doc">${doc ? escapeHtml(doc.title) : '未创建'}</span><span class="week-meta">${escapeHtml(meta)}</span></span>
      <span class="week-progress"><span class="week-bar"><i style="width:${pct}%"></i></span><span class="week-count">${p.total ? `${p.done}/${p.total}` : '—'}</span></span>
      ${day.added ? '<span class="week-tag">便签</span>' : ''}
    </button>`;
  }).join('');
}

function openWeekDay(row) {
  const docId = row.dataset.docId;
  if (!docId) {
    showToast('这一天还没有日工作记录');
    return;
  }
  const noteId = row.dataset.noteId;
  if (noteId) {
    selectNote(noteId, { fromWeek: true });
    return;
  }
  weekState.fromWeek = true;
  showDocArea();
  if (blockView.isEditing()) blockView.cancelEdit();
  currentNoteId = `doc:${docId}`;
  currentDoc = {
    note: { id: currentNoteId, kind: 'doc', docId, virtual: true, title: '正在读取…', hpath: '', tags: [] },
    doc: null,
    blocks: [],
    progress: { done: 0, total: 0 },
    readOnly: false,
    source: 'online',
  };
  lastDocError = null;
  pendingPayload = null;
  renderSidebar();
  renderToday();
  renderHeader();
  $('docBlocks').innerHTML = '<div class="skeleton-line" style="width:38%"></div><div class="skeleton-line"></div><div class="skeleton-line" style="width:82%"></div>';
  $('docEmpty').classList.add('hidden');
  setDocStatus('saving', '读取中…');
  setAddEnabled(false);
  loadDoc(currentNoteId, { force: true });
}

// ---------------------------------------------------------------- navigation

function selectInitial() {
  const settings = state.settings || {};
  const candidates = [
    noteById(settings.lastNoteId),
    state.today,
    (state.notes || []).find((n) => n.kind !== 'today'),
  ].filter(Boolean);
  const target = candidates[0];
  if (target) selectNote(target.id, { force: true });
}

function selectNote(noteId, { force = false, fromWeek = false } = {}) {
  const note = noteById(noteId);
  if (!note) return;
  closePopover();
  weekState.fromWeek = fromWeek;
  showDocArea();
  if (currentNoteId === noteId && currentDoc && !force) {
    renderSidebar();
    renderHeader();
    renderToday();
    return;
  }
  if (blockView.isEditing()) blockView.cancelEdit();
  currentNoteId = noteId;
  currentDoc = null;
  lastDocError = null;
  pendingPayload = null;
  renderSidebar();
  renderToday();
  renderHeader();
  $('docBlocks').innerHTML = '<div class="skeleton-line" style="width:38%"></div><div class="skeleton-line"></div><div class="skeleton-line" style="width:82%"></div><div class="skeleton-line" style="width:64%"></div>';
  $('docEmpty').classList.add('hidden');
  setDocStatus('saving', '读取中…');
  setAddEnabled(false);
  loadDoc(noteId, { force: true });
}

async function loadDoc(noteId, { force = false, silent = false } = {}) {
  const seq = ++loadSeq;
  try {
    const payload = await call(api.getDoc(noteId, { force }));
    if (seq !== loadSeq || noteId !== currentNoteId) return;
    applyDoc(payload);
  } catch (err) {
    if (seq !== loadSeq || noteId !== currentNoteId) return;
    lastDocError = err;
    currentDoc = null;
    renderHeader();
    renderBanner();
    renderEmpty();
    setAddEnabled(false);
    setDocStatus('error', err.readOnly ? '只读' : '读取失败');
    if (!silent && !err.offline) showToast(err.message || '读取失败', 'error');
    if (err.offline) renderBanner();
  }
}

async function refreshCurrent(force = true, silent = false) {
  if (!currentNoteId) return;
  await loadDoc(currentNoteId, { force, silent });
}

// ---------------------------------------------------------------- actions

async function togglePin() {
  const note = activeNote();
  if (!note) return;
  try {
    const updated = await call(api.updateNote(note.id, { pinned: !note.pinned }));
    mergeNote(updated);
    renderSidebar();
    renderHeader();
    showToast(updated.pinned ? '已置顶' : '已取消置顶');
  } catch (err) { showToast(err.message, 'error'); }
}

async function toggleSticky() {
  const note = activeNote();
  if (!note || !note.docId) return;
  try {
    if (note.sticky && note.sticky.open) {
      await call(api.closeSticky(note.id));
      mergeNote({ ...note, sticky: { ...(note.sticky || {}), open: false } });
      showToast('已收回桌面便签');
    } else {
      const updated = await call(api.openSticky(note.id));
      if (updated) mergeNote(updated);
      showToast('已贴到桌面');
    }
    renderSidebar();
    renderHeader();
    renderToday();
  } catch (err) { showToast(err.message, 'error'); }
}

async function updateNoteColor(noteId, color) {
  try {
    const updated = await call(api.updateNote(noteId, { color }));
    mergeNote(updated);
    renderSidebar();
    renderHeader();
    renderToday();
    showToast(`颜色已改为${colorInfo(color).label}`);
  } catch (err) { showToast(err.message, 'error'); }
}

function lastBlock() {
  const blocks = (currentDoc && currentDoc.blocks) || [];
  return blocks[blocks.length - 1] || null;
}

function firstList() {
  return ((currentDoc && currentDoc.blocks) || []).find((b) => b.type === 'l' && b.list && b.list.items && b.list.items.length) || null;
}

function lastRootItem(list) {
  const items = (list && list.list && list.list.items) || [];
  return items[items.length - 1] || null;
}

function lastAnyItem(list) {
  let last = null;
  const walk = (items) => {
    for (const item of items || []) {
      last = item;
      walk(item.children);
    }
  };
  walk(list && list.list ? list.list.items : []);
  return last;
}

async function addTask() {
  if (!currentDoc || !currentDoc.note || !currentDoc.note.docId || currentDoc.readOnly) return;
  const note = activeNote();
  const list = firstList();
  try {
    setDocStatus('saving', '保存中…');
    let payload;
    if (list) {
      const item = lastRootItem(list);
      payload = await call(api.addTask(note.id, {
        listId: list.id,
        afterItemId: item ? item.id : '',
        text: '新任务',
      }));
    } else {
      const last = lastBlock();
      payload = await call(api.addBlock(note.id, {
        afterId: last ? last.id : '',
        markdown: '- [ ] 新任务',
        type: 'p',
      }));
    }
    applyDoc(payload);
    const newList = firstList() || (payload.blocks || []).find((b) => b.type === 'l');
    const item = lastAnyItem(newList);
    if (item) blockView.editItem(item.id);
    showToast('已添加待办');
  } catch (err) {
    setDocStatus('error', '保存失败');
    if (err.conflict) { showToast('内容已在别处修改，正在刷新', 'error'); refreshCurrent(true, true); }
    else showToast(err.message, 'error');
  }
}

async function addText() {
  if (!currentDoc || !currentDoc.note || !currentDoc.note.docId || currentDoc.readOnly) return;
  const note = activeNote();
  const last = lastBlock();
  try {
    setDocStatus('saving', '保存中…');
    const payload = await call(api.addBlock(note.id, { afterId: last ? last.id : '', markdown: '', type: 'p' }));
    applyDoc(payload);
    const added = (payload.blocks || [])[payload.blocks.length - 1];
    if (added) blockView.editBlock(added.id);
    showToast('已添加文本');
  } catch (err) {
    setDocStatus('error', '保存失败');
    showToast(err.message, 'error');
  }
}

async function addHeading() {
  if (!currentDoc || !currentDoc.note || !currentDoc.note.docId || currentDoc.readOnly) return;
  const note = activeNote();
  const last = lastBlock();
  try {
    setDocStatus('saving', '保存中…');
    const payload = await call(api.addBlock(note.id, { afterId: last ? last.id : '', markdown: '新标题', type: 'h' }));
    applyDoc(payload);
    const added = (payload.blocks || [])[payload.blocks.length - 1];
    if (added) blockView.editBlock(added.id);
    showToast('已添加标题');
  } catch (err) {
    setDocStatus('error', '保存失败');
    showToast(err.message, 'error');
  }
}

async function saveBlockEdit({ kind, block, item, text, baselineHash }) {
  const note = activeNote();
  if (!note) throw new Error('便签不存在');
  setDocStatus('saving', '保存中…');
  try {
    let payload;
    if (kind === 'item') {
      payload = await call(api.updateItem(note.id, {
        itemId: item.id,
        text,
        checked: item.checked,
        baselineHash,
      }));
    } else {
      payload = await call(api.updateBlock(note.id, {
        blockId: block.id,
        markdown: text,
        baselineHash,
      }));
    }
    applyDoc(payload);
    showToast('已保存');
  } catch (err) {
    if (err.conflict) {
      showToast('内容已在别处修改，正在刷新', 'error');
      await refreshCurrent(true, true);
      return;
    }
    setDocStatus('error', err.readOnly ? '只读' : '保存失败');
    throw err;
  }
}

async function toggleItem(item, checked) {
  const note = activeNote();
  if (!note) return;
  try {
    setDocStatus('saving', '保存中…');
    const payload = await call(api.updateItem(note.id, {
      itemId: item.id,
      text: item.text,
      checked,
      baselineHash: item.hash,
    }));
    applyDoc(payload);
    setDocStatus('', '已同步');
  } catch (err) {
    if (err.conflict) {
      showToast('内容已在别处修改，正在刷新', 'error');
      refreshCurrent(true, true);
    } else {
      showToast(err.message, 'error');
      renderSidebar();
      renderHeader();
      if (currentDoc) blockView.setBlocks(currentDoc.blocks || [], { force: true });
    }
  }
}

async function deleteEntity({ kind, item, block }) {
  const note = activeNote();
  if (!note || !currentDoc || currentDoc.readOnly) return;
  const label = kind === 'item' ? (item.text || '这个任务') : (block.plain || '这个段落');
  const yes = await openConfirm({
    title: kind === 'item' ? '删除这个任务？' : '删除这个段落？',
    text: `将删除「${label}」并同步到思源。`,
    confirm: '删除',
    danger: true,
  });
  if (!yes) return;
  try {
    setDocStatus('saving', '保存中…');
    const payload = await call(api.deleteBlock(note.id, kind === 'item' ? item.id : block.id));
    applyDoc(payload);
    showToast('已删除');
  } catch (err) {
    showToast(err.message, 'error');
    setDocStatus('error', '删除失败');
  }
}

async function startTitleEdit() {
  const note = activeNote();
  if (!note || !note.docId || currentDoc?.readOnly) return;
  if (titleEditing) return;
  titleEditing = true;
  const title = $('docTitle');
  const original = noteTitle(note);
  title.contentEditable = 'true';
  title.focus();
  const range = document.createRange();
  range.selectNodeContents(title);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const finish = async (save) => {
    if (!titleEditing) return;
    titleEditing = false;
    title.contentEditable = 'false';
    const value = title.textContent.trim();
    if (!save || !value || value === original) {
      renderHeader();
      return;
    }
    try {
      setDocStatus('saving', '保存中…');
      const payload = await call(api.renameNote(note.id, value));
      applyDoc(payload);
      showToast('标题已更新');
    } catch (err) {
      showToast(err.message, 'error');
      renderHeader();
    }
  };
  const onKey = (event) => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  };
  const onBlur = () => finish(true);
  title.addEventListener('keydown', onKey, { once: false });
  title.addEventListener('blur', onBlur, { once: true });
  const cleanup = () => {
    title.removeEventListener('keydown', onKey);
    title.removeEventListener('blur', onBlur);
  };
  title.addEventListener('blur', cleanup, { once: true });
}

function handleOfflineAction(mode) {
  if (mode === 'launch') {
    showToast('正在启动思源…');
    call(api.launchSiYuan())
      .then((status) => {
        state.connection = status;
        renderTitlebar();
        renderFootStatus();
        renderBanner();
        if (status.state === 'online') refreshCurrent(true, true);
        showToast(status.state === 'online' ? '思源已连接' : '还没有连上，请稍后重试', status.state === 'online' ? 'info' : 'error');
      })
      .catch((err) => showToast(err.message, 'error'));
  } else {
    call(api.reconnect())
      .then((status) => {
        state.connection = status;
        renderTitlebar();
        renderFootStatus();
        renderBanner();
        if (status.state === 'online') refreshCurrent(true, true);
        showToast(status.state === 'online' ? '已重新连接' : '仍无法连接思源', status.state === 'online' ? 'info' : 'error');
      })
      .catch((err) => showToast(err.message, 'error'));
  }
}

// ---------------------------------------------------------------- popovers & menus

function closePopover() {
  if (popover) {
    popover.remove();
    popover = null;
  }
}

function openPopover(anchor, contentHtml, className = '') {
  closePopover();
  const el = document.createElement('div');
  el.className = `popover ${className}`;
  el.innerHTML = contentHtml;
  document.body.appendChild(el);
  const rect = anchor.getBoundingClientRect();
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  let left = rect.right - width;
  let top = rect.bottom + 6;
  if (left < 8) left = 8;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  popover = el;
  setTimeout(() => {
    const onDown = (event) => {
      if (!popover) return;
      if (popover.contains(event.target) || anchor.contains(event.target)) return;
      closePopover();
      document.removeEventListener('mousedown', onDown, true);
    };
    document.addEventListener('mousedown', onDown, true);
  }, 0);
  return el;
}

function openNoteMenu(note, anchor) {
  const stickyOpen = Boolean(note.sticky && note.sticky.open);
  const html = `
    <button class="menu-item" data-menu="open">${svg('note', 15)} 打开便签</button>
    <button class="menu-item" data-menu="sticky">${svg('sticky', 15)} ${stickyOpen ? '收回桌面便签' : '贴到桌面'}</button>
    <button class="menu-item" data-menu="pin">${svg(note.pinned ? 'pinOff' : 'pin', 15)} ${note.pinned ? '取消置顶' : '置顶便签'}</button>
    <button class="menu-item" data-menu="color">${svg('palette', 15)} 便签颜色</button>
    <div class="menu-sep"></div>
    <button class="menu-item" data-menu="siyuan" ${note.docId ? '' : 'disabled'}>${svg('external', 15)} 在思源中打开</button>
    <button class="menu-item" data-menu="copy" ${note.docId ? '' : 'disabled'}>${svg('copy', 15)} 复制文档链接</button>
    <div class="menu-sep"></div>
    <button class="menu-item danger" data-menu="remove" ${note.kind === 'today' ? 'disabled' : ''}>${svg('trash', 15)} 从便签列表移除</button>`;
  const el = openPopover(anchor, html);
  el.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    const action = item.dataset.menu;
    closePopover();
    if (action === 'open') selectNote(note.id);
    if (action === 'sticky') {
      if (stickyOpen) { await call(api.closeSticky(note.id)).catch(() => {}); mergeNote({ ...note, sticky: { ...(note.sticky || {}), open: false } }); }
      else { const updated = await call(api.openSticky(note.id)).catch((e) => { showToast(e.message, 'error'); return null; }); if (updated) mergeNote(updated); }
      renderSidebar(); renderHeader(); renderToday();
    }
    if (action === 'pin') {
      try { const updated = await call(api.updateNote(note.id, { pinned: !note.pinned })); mergeNote(updated); renderSidebar(); renderHeader(); } catch (e) { showToast(e.message, 'error'); }
    }
    if (action === 'color') openColorMenu(anchor, note, (color) => updateNoteColor(note.id, color));
    if (action === 'siyuan') call(api.openInSiYuan(note.docId)).catch((e) => showToast(e.message, 'error'));
    if (action === 'copy') {
      call(api.copyText(`siyuan://blocks/${note.docId}`)).then(() => showToast('文档链接已复制')).catch((e) => showToast(e.message, 'error'));
    }
    if (action === 'remove') {
      const yes = await openConfirm({ title: '从便签列表移除？', text: `只会移除这张便签，不会删除思源里的「${noteTitle(note)}」文档。`, confirm: '移除', danger: true });
      if (!yes) return;
      try {
        await call(api.removeNote(note.id));
        state.notes = state.notes.filter((n) => n.id !== note.id);
        if (currentNoteId === note.id) {
          currentNoteId = '';
          currentDoc = null;
          selectInitial();
        }
        renderSidebar(); renderHeader(); renderToday();
        showToast('已移除便签');
      } catch (e) { showToast(e.message, 'error'); }
    }
  });
}

function openColorMenu(anchor, note, onPick) {
  const html = `<div class="color-grid">${Object.entries(COLORS).map(([key, c]) => `
    <button class="color-swatch${note.color === key ? ' selected' : ''}" data-color="${key}" title="${c.label}">
      <span style="background:${c.dot}"></span>
    </button>`).join('')}</div>`;
  const el = openPopover(anchor, html, 'color-popover');
  el.addEventListener('click', (event) => {
    const swatch = event.target.closest('[data-color]');
    if (!swatch) return;
    closePopover();
    onPick(swatch.dataset.color);
  });
}

function openDocMenu(anchor) {
  const note = activeNote();
  if (!note) return;
  const docId = note.docId;
  const html = `
    <button class="menu-item" data-menu="rename" ${docId ? '' : 'disabled'}>${svg('edit', 15)} 重命名文档</button>
    <button class="menu-item" data-menu="refresh">${svg('refresh', 15)} 刷新内容</button>
    <button class="menu-item" data-menu="copy" ${docId ? '' : 'disabled'}>${svg('copy', 15)} 复制文档链接</button>
    <div class="menu-sep"></div>
    <button class="menu-item" data-menu="open" ${docId ? '' : 'disabled'}>${svg('external', 15)} 在思源中打开</button>
    <button class="menu-item" data-menu="desktop" ${docId ? '' : 'disabled'}>${svg('sticky', 15)} ${note.sticky && note.sticky.open ? '收回桌面便签' : '贴到桌面'}</button>
    <div class="menu-sep"></div>
    <button class="menu-item danger" data-menu="remove">${svg('trash', 15)} 从便签列表移除</button>`;
  const el = openPopover(anchor, html);
  el.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    const action = item.dataset.menu;
    closePopover();
    if (action === 'rename') startTitleEdit();
    if (action === 'refresh') { refreshCurrent(true); showToast('正在刷新'); }
    if (action === 'copy') call(api.copyText(`siyuan://blocks/${docId}`)).then(() => showToast('文档链接已复制')).catch((e) => showToast(e.message, 'error'));
    if (action === 'open') call(api.openInSiYuan(docId)).catch((e) => showToast(e.message, 'error'));
    if (action === 'desktop') toggleSticky();
    if (action === 'remove') {
      const yes = await openConfirm({ title: '从便签列表移除？', text: `只会移除这张便签，不会删除思源里的「${noteTitle(note)}」文档。`, confirm: '移除', danger: true });
      if (!yes) return;
      try {
        await call(api.removeNote(note.id));
        state.notes = state.notes.filter((n) => n.id !== note.id);
        currentNoteId = '';
        currentDoc = null;
        selectInitial();
        renderSidebar(); renderHeader(); renderToday();
        showToast('已移除便签');
      } catch (e) { showToast(e.message, 'error'); }
    }
  });
}

// ---------------------------------------------------------------- modal base

function closeModal() {
  const top = modalStack.pop();
  if (top) top.remove();
  if (!modalStack.length) document.removeEventListener('keydown', modalEscape, true);
}

function modalEscape(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeModal();
  }
}

function openModal({ title, subtitle = '', body = '', foot = '', width = 620, icon = '' }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal" style="width:${width}px">
    <div class="modal-head">
      ${icon ? `<div class="doc-result-icon" style="width:36px;height:36px;font-size:18px">${icon}</div>` : ''}
      <div class="modal-head-text">
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        ${subtitle ? `<div class="modal-sub">${escapeHtml(subtitle)}</div>` : ''}
      </div>
      <button class="icon-btn" data-close title="关闭">${svg('close', 16)}</button>
    </div>
    <div class="modal-body">${body}</div>
    ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
  </div>`;
  const root = $('modalRoot');
  root.appendChild(backdrop);
  modalStack.push(backdrop);
  if (modalStack.length === 1) document.addEventListener('keydown', modalEscape, true);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal();
  });
  backdrop.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', closeModal));
  return {
    root: backdrop,
    modal: backdrop.querySelector('.modal'),
    body: backdrop.querySelector('.modal-body'),
    foot: backdrop.querySelector('.modal-foot'),
    close: closeModal,
  };
}

function openConfirm({ title, text, confirm = '确定', danger = false }) {
  return new Promise((resolve) => {
    const m = openModal({
      title,
      width: 400,
      body: `<div class="confirm-text" style="padding:0 0 4px">${escapeHtml(text)}</div>`,
      foot: `<button class="btn" data-cancel>取消</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${escapeHtml(confirm)}</button>`,
    });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      m.close();
      resolve(value);
    };
    m.foot.querySelector('[data-ok]').addEventListener('click', () => finish(true));
    m.foot.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    m.root.querySelector('[data-close]')?.addEventListener('click', () => finish(false));
    m.root.addEventListener('mousedown', (event) => {
      if (event.target === m.root) finish(false);
    });
  });
}

function showToast(message, type = 'info', ms = 3000) {
  const box = document.createElement('div');
  box.className = `toast ${type === 'error' ? 'error' : ''}`;
  box.innerHTML = `<span class="toast-icon">${svg(type === 'error' ? 'warning' : 'info', 15)}</span><span>${escapeHtml(message)}</span>`;
  $('toasts').appendChild(box);
  setTimeout(() => {
    box.style.opacity = '0';
    box.style.transform = 'translateY(5px)';
    setTimeout(() => box.remove(), 200);
  }, ms);
}

// ---------------------------------------------------------------- doc picker

function openDocPicker() {
  const m = openModal({
    title: '从思源添加文档',
    subtitle: '搜索标题或路径，选中后会把这篇文档变成一张便签。',
    width: 660,
    icon: '↗',
    body: `<div class="modal-search"><span class="search-icon">${svg('search', 16)}</span><input id="docSearchInput" placeholder="搜索思源文档…" autocomplete="off" spellcheck="false" /><span id="docSearchHint" class="muted" style="font-size:10px">最近更新</span></div><div id="docResults"></div>`,
  });
  const input = m.body.querySelector('#docSearchInput');
  const results = m.body.querySelector('#docResults');
  input.focus();
  let seq = 0;
  let current = [];
  const renderResults = () => {
    if (!current.length) {
      results.innerHTML = `<div class="modal-empty">没有找到文档。可以试试更短的关键词。</div>`;
      return;
    }
    results.innerHTML = current.map((r, i) => {
      const existing = noteByDocId(r.id);
      const emoji = r.icon || emojiInText(r.title) || '🗒';
      const path = String(r.hpath || '').replace(/^\//, '');
      return `<div class="doc-result" data-index="${i}" data-id="${escapeHtml(r.id)}">
        <div class="doc-result-icon">${escapeHtml(emoji)}</div>
        <div class="doc-result-main">
          <div class="doc-result-title">${escapeHtml(r.title)}</div>
          <div class="doc-result-path">${escapeHtml(path)}</div>
        </div>
        <div class="doc-result-meta">${existing ? '<span class="doc-result-added">已在便签</span>' : `<span>${escapeHtml(timeAgo(r.updated))}</span>`}</div>
      </div>`;
    }).join('');
  };
  const load = async (keyword) => {
    const my = ++seq;
    results.innerHTML = '<div class="modal-empty">正在搜索…</div>';
    try {
      const data = keyword.trim() ? await call(api.searchDocs(keyword)) : await call(api.recentDocs());
      if (my !== seq) return;
      current = data || [];
      $('docSearchHint').textContent = keyword.trim() ? `搜索「${keyword.trim()}」` : '最近更新';
      renderResults();
      if (current.length) results.querySelector('.doc-result')?.classList.add('active');
    } catch (err) {
      if (my === seq) results.innerHTML = `<div class="modal-empty">${escapeHtml(err.message)}</div>`;
    }
  };
  const choose = async (row) => {
    if (!row) return;
    const existing = noteByDocId(row.id);
    if (existing) {
      m.close();
      selectNote(existing.id, { force: true });
      return;
    }
    try {
      const meta = {
        id: row.id,
        content: row.title,
        hpath: row.hpath,
        box: row.notebook,
        updated: row.updated,
        created: row.created,
        tag: (row.tags || []).join(' '),
        ial: '',
      };
      const note = await call(api.attachDoc({ meta }));
      const fresh = await call(api.getState());
      state = { ...state, ...fresh };
      renderSidebar();
      renderHeader();
      renderToday();
      m.close();
      selectNote(note.id, { force: true });
      showToast('已添加便签');
    } catch (err) { showToast(err.message, 'error'); }
  };
  results.addEventListener('click', (event) => {
    const row = event.target.closest('.doc-result');
    if (!row) return;
    choose(current[Number(row.dataset.index)]);
  });
  input.addEventListener('input', debounce(() => load(input.value), 240));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(current[0]);
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [...results.querySelectorAll('.doc-result')];
      const active = items.findIndex((x) => x.classList.contains('active'));
      let next = active + (event.key === 'ArrowDown' ? 1 : -1);
      next = Math.max(0, Math.min(items.length - 1, next));
      items.forEach((x, i) => x.classList.toggle('active', i === next));
      if (items[next]) items[next].scrollIntoView({ block: 'nearest' });
    }
  });
  load('');
}

// ---------------------------------------------------------------- new note

function openNewNote() {
  const notebooks = (state.notebooks || []).filter((n) => !n.closed);
  const defaultNotebook = (state.settings && state.settings.notebookId) || (notebooks[0] || {}).id || '';
  const color = (state.settings && state.settings.defaultColor) || 'butter';
  const notebookOptions = notebooks.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === defaultNotebook ? 'selected' : ''}>${escapeHtml(n.name)}</option>`).join('');
  const m = openModal({
    title: '新建便签',
    subtitle: '会在思源里创建一篇空文档，然后把它贴到便签里。',
    width: 500,
    body: `<div class="field" style="margin-bottom:15px">
        <label>标题</label>
        <input class="input" id="newNoteTitle" placeholder="比如：下周待办 / 读书摘录" autocomplete="off" maxlength="120" />
      </div>
      <div class="field" style="margin-bottom:15px">
        <label>笔记本</label>
        ${notebookOptions ? `<select class="select" id="newNoteNotebook">${notebookOptions}</select>` : `<div class="settings-note">还没有读取到笔记本。请先连接思源，或在设置里选择笔记本。</div>`}
      </div>
      <div class="field" style="margin-bottom:15px">
        <label>便签颜色</label>
        <div class="swatch-row" id="newNoteColors">${Object.entries(COLORS).map(([key, c]) => `<button class="color-swatch${key === color ? ' selected' : ''}" data-color="${key}" title="${c.label}"><span style="background:${c.dot}"></span></button>`).join('')}</div>
      </div>
      <label class="settings-row" style="padding:0;border:0;gap:9px;cursor:pointer">
        <input type="checkbox" id="newNoteSticky" />
        <span class="settings-row-text"><span class="settings-row-label">创建后贴到桌面</span><span class="settings-row-desc">方便马上开始写。</span></span>
      </label>`,
    foot: `<button class="btn" data-close>取消</button><button class="btn primary" id="newNoteCreate" ${notebooks.length ? '' : 'disabled'}>创建便签</button>`,
  });
  const title = m.body.querySelector('#newNoteTitle');
  const notebook = m.body.querySelector('#newNoteNotebook');
  const sticky = m.body.querySelector('#newNoteSticky');
  let selectedColor = color;
  title.focus();
  m.body.querySelector('#newNoteColors').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-color]');
    if (!btn) return;
    selectedColor = btn.dataset.color;
    m.body.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('selected', x === btn));
  });
  const create = async () => {
    const btn = m.foot.querySelector('#newNoteCreate');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = '创建中…';
    try {
      const payload = await call(api.createNote({
        title: title.value.trim(),
        notebookId: notebook ? notebook.value : defaultNotebook,
        color: selectedColor,
        markdown: '',
      }));
      const fresh = await call(api.getState());
      state = { ...state, ...fresh };
      renderSidebar();
      renderHeader();
      renderToday();
      m.close();
      selectNote(payload.note.id, { force: true });
      if (sticky && sticky.checked) {
        await call(api.openSticky(payload.note.id)).catch((e) => showToast(e.message, 'error'));
        mergeNote({ ...payload.note, sticky: { ...(payload.note.sticky || {}), open: true } });
        renderSidebar();
        renderHeader();
      }
      showToast('便签已创建');
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '创建便签';
      showToast(err.message, 'error');
    }
  };
  m.foot.querySelector('#newNoteCreate').addEventListener('click', create);
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); create(); }
  });
}

// ---------------------------------------------------------------- settings

function closeSettings() {
  if (settingsOverlay) {
    settingsOverlay.remove();
    settingsOverlay = null;
  }
}

function settingsRow(label, desc, control) {
  return `<div class="settings-row"><div class="settings-row-text"><div class="settings-row-label">${escapeHtml(label)}</div>${desc ? `<div class="settings-row-desc">${escapeHtml(desc)}</div>` : ''}</div><div class="settings-row-control">${control}</div></div>`;
}

function switchHtml(id, on) {
  return `<button class="switch ${on ? 'on' : ''}" id="${id}" role="switch" aria-checked="${on ? 'true' : 'false'}"></button>`;
}

function openSettings() {
  if (settingsOverlay) return;
  const s = state.settings || {};
  const conn = state.connection || {};
  const notebooks = state.notebooks || [];
  const hotkeys = (state.app && state.app.hotkeys) || {};
  const overlay = document.createElement('div');
  overlay.className = 'drawer-overlay';
  const statusClass = conn.state === 'online' ? 'online' : conn.state === 'disk' ? 'disk' : 'offline';
  const statusText = conn.state === 'online' ? `已连接思源 ${conn.version || ''}` : conn.state === 'disk' ? '磁盘直读（思源未启动）' : conn.state === 'checking' ? '正在连接…' : '思源未连接';
  const notebookOptions = notebooks.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === s.notebookId ? 'selected' : ''} ${n.closed ? 'disabled' : ''}>${escapeHtml(n.name)}${n.closed ? '（已关闭）' : ''}</option>`).join('');
  const themeBtn = (value, label, icon) => `<button data-theme-choice="${value}" class="${s.theme === value ? 'active' : ''}">${svg(icon, 13)} ${label}</button>`;
  const hotkeyRow = (label, value) => {
    const h = hotkeys[value] || {};
    return `<div class="settings-row"><div class="settings-row-text"><div class="settings-row-label">${escapeHtml(label)}</div><div class="settings-row-desc">${h.accel ? escapeHtml(h.accel) : '未设置'}${h.ok ? '' : h.error ? ' · ' + escapeHtml(h.error) : ''}</div></div><div class="settings-row-control"><span class="meta-tag">${h.ok ? '可用' : '未生效'}</span></div></div>`;
  };
  overlay.innerHTML = `<div class="drawer">
    <div class="drawer-head">
      <div class="drawer-title">设置</div>
      <button class="icon-btn" data-settings-close title="关闭">${svg('close', 16)}</button>
    </div>
    <div class="drawer-body">
      <section class="settings-section">
        <h3>连接</h3>
        <div class="conn-card ${statusClass}">
          <div class="conn-card-top"><span class="conn-card-dot"></span><span class="conn-card-state">${escapeHtml(statusText)}</span><span class="meta-tag">${conn.token ? 'Token 已配置' : '无 Token'}</span></div>
          <div class="conn-details">
            <div><b>工作空间</b><span>${escapeHtml(conn.workspace || '未找到')}</span></div>
            <div><b>内核地址</b><span>${escapeHtml(conn.baseUrl || '—')}</span></div>
            <div><b>版本</b><span>${escapeHtml(conn.version || '—')}</span></div>
            <div><b>最近连接</b><span>${escapeHtml(conn.lastOk ? timeAgo(conn.lastOk) : '—')}</span></div>
          </div>
          <div class="conn-actions">
            <button class="btn small" data-conn="test">测试连接</button>
            <button class="btn small" data-conn="launch">启动思源</button>
            <button class="btn small" data-conn="manual">手动连接…</button>
          </div>
        </div>
        <div class="settings-note">默认会自动读取本机思源的 Token 和工作空间。只有思源装在非标准位置、或使用局域网内核时，才需要手动填写。</div>
      </section>

      <section class="settings-section">
        <h3>外观</h3>
        <div class="settings-card">
          ${settingsRow('主题', '跟随系统，或固定浅色 / 深色。', `<div class="theme-choice">${themeBtn('system', '跟随', 'monitor')}${themeBtn('light', '浅色', 'sun')}${themeBtn('dark', '深色', 'moon')}</div>`)}
          ${settingsRow('强调色', '按钮、选中状态与今日卡片的强调色。', `<div class="theme-choice" id="accentRow">${Object.entries(ACCENTS).map(([key, a]) => `<button data-accent-choice="${key}" class="${resolveAccent(s.accent) === key ? 'active' : ''}">${a.label}</button>`).join('')}</div>`)}
          ${settingsRow('便签样式', '纸张的底色和质感。', `<div class="theme-choice" id="noteStyleRow">${[['paper', '纸感'], ['plain', '素纸'], ['ruled', '横线'], ['grid', '方格'], ['journal', '手账'], ['kraft', '牛皮纸'], ['sticky', '便利贴']].map(([key, label]) => `<button data-note-style="${key}" class="${(s.noteStyle || 'journal') === key ? 'active' : ''}">${label}</button>`).join('')}</div>`)}
          ${settingsRow('字号', '便签正文的显示大小。', `<input class="input settings-input-num" id="fontScale" type="number" min="0.85" max="1.35" step="0.05" value="${Number(s.fontScale || 1).toFixed(2)}" />`)}
          ${settingsRow('便签字体', '桌面便签正文的字体。', `<div class="theme-choice font-choice"><button data-note-font="kai" class="${(s.noteFont || 'kai') === 'kai' ? 'active' : ''}">手写</button><button data-note-font="sans" class="${s.noteFont === 'sans' ? 'active' : ''}">无衬线</button><button data-note-font="song" class="${s.noteFont === 'song' ? 'active' : ''}">宋体</button></div>`)}
          ${settingsRow('便签圆角', '桌面便签的圆角大小。', `<div class="theme-choice" id="noteRadiusRow">${[[0, '直角'], [8, '小'], [14, '中'], [22, '大']].map(([v, l]) => `<button data-note-radius="${v}" class="${Number(s.noteRadius === undefined ? 14 : s.noteRadius) === v ? 'active' : ''}">${l}</button>`).join('')}</div>`)}
          ${settingsRow('阴影', '桌面便签投影的强弱。', `<div class="theme-choice" id="noteShadowRow">${[['none', '无'], ['soft', '轻柔'], ['strong', '立体']].map(([v, l]) => `<button data-note-shadow="${v}" class="${(s.noteShadow || 'soft') === v ? 'active' : ''}">${l}</button>`).join('')}</div>`)}
          ${settingsRow('纸纹', '便签表面的细微纸质纹理。', switchHtml('noteTextureSwitch', s.noteTexture !== false))}
          ${settingsRow('紧凑模式', '隐藏进度条和日期贴纸，正文更紧凑。', switchHtml('noteCompactSwitch', Boolean(s.noteCompact)))}
          ${settingsRow('默认便签颜色', '新建便签时使用。', `<div class="swatch-row" id="defaultColorRow">${Object.entries(COLORS).map(([key, c]) => `<button class="color-swatch${s.defaultColor === key ? ' selected' : ''}" data-default-color="${key}" title="${c.label}"><span style="background:${c.dot}"></span></button>`).join('')}</div>`)}
          ${settingsRow('主窗口置顶', '让便签管理器一直浮在其他窗口上面。', switchHtml('mainOnTopSwitch', Boolean(s.mainOnTop)))}
        </div>
      </section>

      <section class="settings-section">
        <h3>桌面便签</h3>
        <div class="settings-card">
          ${settingsRow('默认置顶', '新贴到桌面的便签浮在其他窗口上面。', switchHtml('defaultOnTopSwitch', Boolean(s.defaultOnTop)))}
          ${settingsRow('桌面便签不透明度', '0.5 到 1.0，越低越透。', `<input class="input settings-input-num" id="stickyOpacity" type="number" min="0.5" max="1" step="0.05" value="${Number(s.stickyOpacity || 1).toFixed(2)}" />`)}
          ${settingsRow('开机自动贴出今日便签', '程序启动时自动把「今日工作」贴到桌面；打开后立即生效一次。', switchHtml('stickyOnStartSwitch', Boolean(s.stickyOnStart)))}
          ${settingsRow('关闭主窗口时隐藏到托盘', '关掉后关闭主窗口会直接退出程序。', switchHtml('closeToTraySwitch', Boolean(s.closeToTray)))}
          ${settingsRow('自动刷新间隔', '从思源读取内容更新的频率。', `<select class="select" id="refreshSeconds" style="width:96px"><option value="15" ${s.refreshSeconds === 15 ? 'selected' : ''}>15 秒</option><option value="30" ${s.refreshSeconds === 30 ? 'selected' : ''}>30 秒</option><option value="60" ${s.refreshSeconds === 60 ? 'selected' : ''}>1 分钟</option><option value="120" ${s.refreshSeconds === 120 ? 'selected' : ''}>2 分钟</option></select>`)}
        </div>
      </section>

      <section class="settings-section">
        <h3>今日工作</h3>
        <div class="settings-card">
          ${settingsRow('日记录标题前缀', '用标题里的日期匹配当天的日工作记录。', `<input class="input" id="todayPrefix" style="width:120px" value="${escapeHtml(s.todayPrefix || '日工作记录')}" />`)}
          ${settingsRow('周记录标题前缀', '用于读取「第八周 · 10.23–10.29」这样的周名。', `<input class="input" id="weekPrefix" style="width:120px" value="${escapeHtml(s.weekPrefix || '周工作记录')}" />`)}
          ${settingsRow('新建便签的笔记本', '新建文档会放在这里。', notebookOptions ? `<select class="select" id="notebookId" style="width:180px">${notebookOptions}</select>` : `<span class="muted" style="font-size:10.5px">连接后自动读取</span>`)}
        </div>
      </section>

      <section class="settings-section">
        <h3>程序</h3>
        <div class="settings-card">
          ${settingsRow('开机启动', '登录 Windows 后自动运行思源便签。', switchHtml('autoLaunchSwitch', Boolean(state.app && state.app.autoLaunch)))}
          ${settingsRow('思源没开时自动启动', '启动便签时顺带拉起思源。', switchHtml('autoLaunchSiYuanSwitch', Boolean(s.autoLaunchSiYuan)))}
          ${settingsRow('允许离线写入', '思源关闭时通过内核命令行写回磁盘。只建议在确认思源已完全退出时开启。', switchHtml('offlineWriteSwitch', Boolean(s.offlineWrite)))}
          ${settingsRow('桌面快捷方式', '在桌面生成「思源便签」快捷方式。', '<button class="btn small" data-app="shortcut">创建</button>')}
          ${settingsRow('数据文件夹', '配置、缓存和日志都在这里。', '<button class="btn small" data-app="folder">打开</button>')}
          ${settingsRow('备份 / 迁移', '导出便签列表和设置，或从备份导入。', '<div style="display:flex;gap:5px"><button class="btn small" data-app="export">导出</button><button class="btn small" data-app="import">导入</button></div>')}
        </div>
      </section>

      <section class="settings-section">
        <h3>快捷键</h3>
        <div class="settings-card">
          ${hotkeyRow('新建便签', 'newNote')}
          ${hotkeyRow('显示 / 隐藏主窗口', 'toggleMain')}
          ${hotkeyRow('显示 / 隐藏全部桌面便签', 'toggleStickies')}
        </div>
        <div class="settings-note">应用内还支持 Ctrl+N 新建、Ctrl+K 搜索、Ctrl+, 设置、Ctrl+Shift+K 从思源添加、Ctrl+Shift+T 回到今日工作。</div>
      </section>

      <section class="settings-section">
        <h3>关于</h3>
        <div class="settings-card">
          ${settingsRow('思源便签', `版本 ${escapeHtml(state.app && state.app.version ? state.app.version : '—')} · Electron ${escapeHtml((state.app && state.app.electron) || '')}`, '<span class="meta-tag">本地优先</span>')}
          ${settingsRow('数据位置', state.app && state.app.dataDir ? state.app.dataDir : '', '<button class="btn small" data-app="folder">打开</button>')}
        </div>
      </section>
    </div>
    <div class="drawer-foot" style="padding:12px 22px;border-top:1px solid var(--line);display:flex;justify-content:flex-end"><button class="btn" data-settings-close>完成</button></div>
  </div>`;
  document.body.appendChild(overlay);
  settingsOverlay = overlay;
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) closeSettings();
  });
  overlay.querySelectorAll('[data-settings-close]').forEach((b) => b.addEventListener('click', closeSettings));

  const save = async (patch, after) => {
    try {
      const next = await call(api.updateSettings(patch));
      state.settings = { ...state.settings, ...next };
      if (patch.theme) state.app.theme = patch.theme === 'system' ? (state.app.theme || 'light') : patch.theme;
      if (after) after();
      applyState({ ...state, settings: state.settings });
    } catch (err) { showToast(err.message, 'error'); }
  };
  const bindSwitch = (id, key, after) => {
    const btn = overlay.querySelector('#' + id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.setAttribute('aria-checked', next ? 'true' : 'false');
      save({ [key]: next }, after);
    });
  };
  overlay.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-theme-choice]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ theme: btn.dataset.themeChoice });
    });
  });
  overlay.querySelectorAll('[data-accent-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-accent-choice]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ accent: btn.dataset.accentChoice });
    });
  });
  const font = overlay.querySelector('#fontScale');
  if (font) font.addEventListener('change', () => save({ fontScale: Number(font.value) || 1 }));
  overlay.querySelectorAll('[data-note-style]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-note-style]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ noteStyle: btn.dataset.noteStyle });
    });
  });
  overlay.querySelectorAll('[data-note-font]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-note-font]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ noteFont: btn.dataset.noteFont });
    });
  });
  overlay.querySelectorAll('[data-note-radius]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-note-radius]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ noteRadius: Number(btn.dataset.noteRadius) });
    });
  });
  overlay.querySelectorAll('[data-note-shadow]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-note-shadow]').forEach((x) => x.classList.toggle('active', x === btn));
      save({ noteShadow: btn.dataset.noteShadow });
    });
  });
  bindSwitch('noteTextureSwitch', 'noteTexture');
  bindSwitch('noteCompactSwitch', 'noteCompact');
  overlay.querySelectorAll('[data-default-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('[data-default-color]').forEach((x) => x.classList.toggle('selected', x === btn));
      save({ defaultColor: btn.dataset.defaultColor });
    });
  });
  bindSwitch('mainOnTopSwitch', 'mainOnTop', () => renderTitlebar());
  bindSwitch('stickyOnStartSwitch', 'stickyOnStart', () => {
    if (!state.settings.stickyOnStart) return;
    const today = state.today || (state.notes || []).find((n) => n.kind === 'today');
    if (!today) return;
    call(api.openSticky(today.id))
      .then(() => showToast('已把今日便签贴到桌面'))
      .catch((err) => showToast(err.message, 'error'));
  });
  bindSwitch('defaultOnTopSwitch', 'defaultOnTop');
  bindSwitch('closeToTraySwitch', 'closeToTray');
  bindSwitch('autoLaunchSiYuanSwitch', 'autoLaunchSiYuan');
  bindSwitch('offlineWriteSwitch', 'offlineWrite', () => refreshCurrent(true));
  const autoLaunch = overlay.querySelector('#autoLaunchSwitch');
  if (autoLaunch) {
    autoLaunch.addEventListener('click', () => {
      const next = !autoLaunch.classList.contains('on');
      autoLaunch.classList.toggle('on', next);
      call(api.setAutoLaunch(next)).then((value) => { state.app.autoLaunch = value; }).catch((e) => showToast(e.message, 'error'));
    });
  }
  const opacity = overlay.querySelector('#stickyOpacity');
  if (opacity) opacity.addEventListener('change', () => save({ stickyOpacity: Number(opacity.value) || 1 }));
  const refresh = overlay.querySelector('#refreshSeconds');
  if (refresh) refresh.addEventListener('change', () => save({ refreshSeconds: Number(refresh.value) || 30 }));
  const todayPrefix = overlay.querySelector('#todayPrefix');
  if (todayPrefix) todayPrefix.addEventListener('change', () => save({ todayPrefix: todayPrefix.value.trim() }));
  const weekPrefix = overlay.querySelector('#weekPrefix');
  if (weekPrefix) weekPrefix.addEventListener('change', () => save({ weekPrefix: weekPrefix.value.trim() }));
  const notebook = overlay.querySelector('#notebookId');
  if (notebook) notebook.addEventListener('change', () => save({ notebookId: notebook.value }));

  overlay.addEventListener('click', async (event) => {
    const connBtn = event.target.closest('[data-conn]');
    if (connBtn) {
      const action = connBtn.dataset.conn;
      if (action === 'test') {
        showToast('正在测试连接…');
        try { const status = await call(api.testConnection()); state.connection = status; renderTitlebar(); renderFootStatus(); renderBanner(); closeSettings(); openSettings(); showToast(status.state === 'online' ? '连接正常' : '仍无法连接', status.state === 'online' ? 'info' : 'error'); } catch (e) { showToast(e.message, 'error'); }
      }
      if (action === 'launch') {
        showToast('正在启动思源…');
        try { const status = await call(api.launchSiYuan()); state.connection = status; renderTitlebar(); renderFootStatus(); renderBanner(); closeSettings(); openSettings(); showToast(status.state === 'online' ? '思源已连接' : '还没有连上', status.state === 'online' ? 'info' : 'error'); } catch (e) { showToast(e.message, 'error'); }
      }
      if (action === 'manual') openManualConnection();
      return;
    }
    const appBtn = event.target.closest('[data-app]');
    if (appBtn) {
      const action = appBtn.dataset.app;
      if (action === 'shortcut') {
        try { const p = await call(api.createShortcut()); showToast('快捷方式已创建：' + p); } catch (e) { showToast(e.message, 'error'); }
      }
      if (action === 'folder') call(api.openDataFolder()).catch((e) => showToast(e.message, 'error'));
      if (action === 'export') {
        try { const p = await call(api.exportData()); if (p) showToast('已导出到 ' + p); } catch (e) { showToast(e.message, 'error'); }
      }
      if (action === 'import') {
        try { const count = await call(api.importData()); const fresh = await call(api.getState()); state = { ...state, ...fresh }; applyState(state); showToast(count ? `已导入 ${count} 张便签` : '没有新的便签可导入'); } catch (e) { showToast(e.message, 'error'); }
      }
    }
  });
}

function openManualConnection() {
  closeSettings();
  const s = state.settings || {};
  const conn = state.connection || {};
  const m = openModal({
    title: '手动连接思源',
    subtitle: '通常不需要填写。只有自动检测失败，或思源在内网另一台机器上时才用。',
    width: 540,
    body: `<div class="field" style="margin-bottom:13px"><label>内核地址</label><input class="input" id="manualBaseUrl" placeholder="http://127.0.0.1:6806" value="${escapeHtml(s.baseUrl || conn.baseUrl || '')}" /></div>
      <div class="field" style="margin-bottom:13px"><label>API Token</label><input class="input" id="manualToken" type="password" placeholder="${s.tokenHint ? '已保存：' + escapeHtml(s.tokenHint) + '（留空沿用）' : '在思源 设置 → 关于 里查看'}" autocomplete="off" /></div>
      <div class="field" style="margin-bottom:13px"><label>工作空间路径（可选）</label><input class="input" id="manualWorkspace" placeholder="比如 C:\\Users\\你\\SiYuan" value="${escapeHtml(s.workspace || '')}" /></div>
      <div class="settings-note">手动连接会覆盖自动检测。保存后回到设置里点「测试连接」。</div>`,
    foot: `<button class="btn" data-clear>清除手动连接</button><span style="flex:1"></span><button class="btn" data-close>取消</button><button class="btn primary" id="manualSave">保存并连接</button>`,
  });
  const save = m.foot.querySelector('#manualSave');
  save.addEventListener('click', async () => {
    save.disabled = true;
    save.textContent = '连接中…';
    try {
      const status = await call(api.setManualConnection({
        baseUrl: m.body.querySelector('#manualBaseUrl').value.trim(),
        token: m.body.querySelector('#manualToken').value.trim(),
        workspace: m.body.querySelector('#manualWorkspace').value.trim(),
      }));
      state.connection = status;
      const fresh = await call(api.getState());
      state = { ...state, ...fresh };
      applyState(state);
      m.close();
      showToast(status.state === 'online' ? '已连接思源' : '已保存，但暂时连不上：' + (status.message || ''), status.state === 'online' ? 'info' : 'error');
    } catch (err) {
      save.disabled = false;
      save.textContent = '保存并连接';
      showToast(err.message, 'error');
    }
  });
  m.foot.querySelector('[data-clear]').addEventListener('click', async () => {
    try {
      const status = await call(api.clearManualConnection());
      state.connection = status;
      const fresh = await call(api.getState());
      state = { ...state, ...fresh };
      applyState(state);
      m.close();
      showToast('已恢复自动检测');
    } catch (err) { showToast(err.message, 'error'); }
  });
}

// ---------------------------------------------------------------- onboarding

function showOnboarding() {
  if (onboardingEl) return;
  const el = document.createElement('div');
  el.className = 'onboarding';
  el.innerHTML = `<div class="onboard-card">
    <img class="onboard-logo" src="../../../assets/icon.png" alt="" />
    <h1>把思源笔记贴到桌面</h1>
    <div class="onboard-lead">便签会直接读写思源里的文档。今天的日工作记录、待办勾选、临时灵感，都可以从桌面一眼看到。</div>
    <div id="onboardStatus"></div>
    <div class="onboard-field field">
      <label>新建便签放在哪个笔记本？</label>
      <select class="select" id="onboardNotebook"></select>
    </div>
    <div class="onboard-actions">
      <button class="btn" id="onboardRetry">重新检测</button>
      <button class="btn" id="onboardLaunch">启动思源</button>
      <span class="spacer"></span>
      <button class="btn primary" id="onboardStart">开始使用</button>
    </div>
    <div class="onboard-tip">之后可以在「设置」里更改笔记本、主题、快捷键和离线写入。主窗口关闭后程序会留在系统托盘。</div>
  </div>`;
  document.body.appendChild(el);
  onboardingEl = el;
  el.querySelector('#onboardRetry').addEventListener('click', async () => {
    const btn = el.querySelector('#onboardRetry');
    btn.disabled = true;
    try { const status = await call(api.testConnection()); state.connection = status; const fresh = await call(api.getState()); state = { ...state, ...fresh }; applyState(state); } catch (e) { showToast(e.message, 'error'); }
    btn.disabled = false;
  });
  el.querySelector('#onboardLaunch').addEventListener('click', async () => {
    const btn = el.querySelector('#onboardLaunch');
    btn.disabled = true;
    btn.textContent = '正在启动…';
    try { const status = await call(api.launchSiYuan()); state.connection = status; const fresh = await call(api.getState()); state = { ...state, ...fresh }; applyState(state); } catch (e) { showToast(e.message, 'error'); }
    btn.disabled = false;
    btn.textContent = '启动思源';
  });
  el.querySelector('#onboardStart').addEventListener('click', async () => {
    const btn = el.querySelector('#onboardStart');
    btn.disabled = true;
    const nb = el.querySelector('#onboardNotebook').value;
    try {
      await call(api.updateSettings({ firstRunDone: true, notebookId: nb || state.settings.notebookId || '' }));
      el.remove();
      onboardingEl = null;
      const fresh = await call(api.getState());
      state = { ...state, ...fresh };
      applyState(state);
      selectInitial();
    } catch (err) {
      btn.disabled = false;
      showToast(err.message, 'error');
    }
  });
  updateOnboarding();
}

function updateOnboarding() {
  if (!onboardingEl) return;
  const conn = state.connection || {};
  const online = conn.state === 'online';
  const status = onboardingEl.querySelector('#onboardStatus');
  const notebooks = state.notebooks || [];
  const select = onboardingEl.querySelector('#onboardNotebook');
  const chosen = state.settings.notebookId || (notebooks.find((n) => !n.closed) || {}).id || '';
  select.innerHTML = notebooks.length
    ? notebooks.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === chosen ? 'selected' : ''}>${escapeHtml(n.name)}${n.closed ? '（已关闭）' : ''}</option>`).join('')
    : '<option value="">还没有读取到笔记本</option>';
  status.innerHTML = `<div class="onboard-status ${online ? '' : 'offline'}">
    <div class="onboard-status-icon">${online ? svg('check', 16) : svg('cloudOff', 16)}</div>
    <div class="onboard-status-text">
      <div class="onboard-status-title">${online ? '已经连上思源' : conn.state === 'disk' ? '思源未启动 · 可以磁盘直读' : '还没有连上思源'}</div>
      <div class="onboard-status-desc">${online ? `${escapeHtml(conn.workspace || '')}${conn.version ? ' · v' + escapeHtml(conn.version) : ''}` : '可以先启动思源，或者直接开始使用，之后在设置里再连接。'}</div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- drag reorder

function bindNoteDrag() {
  if (searchQuery.trim()) return;
  for (const list of [$('pinnedList'), $('allList')]) {
    if (!list || list.dataset.dragBound) continue;
    list.dataset.dragBound = '1';
    list.addEventListener('dragstart', (event) => {
      const item = event.target.closest('.note-item');
      if (!item) return;
      dragNoteId = item.dataset.noteId;
      item.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      try { event.dataTransfer.setData('text/plain', dragNoteId); } catch {}
    });
    list.addEventListener('dragend', () => {
      dragNoteId = '';
      document.querySelectorAll('.note-item.dragging, .note-item.drag-over').forEach((x) => x.classList.remove('dragging', 'drag-over'));
    });
    list.addEventListener('dragover', (event) => {
      const item = event.target.closest('.note-item');
      if (!item || !dragNoteId) return;
      event.preventDefault();
      list.querySelectorAll('.note-item.drag-over').forEach((x) => x.classList.remove('drag-over'));
      item.classList.add('drag-over');
    });
    list.addEventListener('drop', async (event) => {
      const item = event.target.closest('.note-item');
      if (!item || !dragNoteId) return;
      event.preventDefault();
      const targetId = item.dataset.noteId;
      const ids = state.notes.filter((n) => n.kind !== 'today').sort((a, b) => (a.order || 0) - (b.order || 0)).map((n) => n.id);
      const from = ids.indexOf(dragNoteId);
      const to = ids.indexOf(targetId);
      if (from < 0 || to < 0 || from === to) return;
      ids.splice(from, 1);
      ids.splice(to, 0, dragNoteId);
      try {
        await call(api.reorderNotes(ids));
        const fresh = await call(api.getState());
        state = { ...state, ...fresh };
        renderSidebar();
      } catch (err) { showToast(err.message, 'error'); }
      dragNoteId = '';
    });
  }
}

// ---------------------------------------------------------------- events

function bindChrome() {
  setIcon($('btnQuickSearch'), 'search', 16);
  setIcon($('searchWrapIcon'), 'search', 15);

  $('btnMin').addEventListener('click', () => api.windowMinimize());
  $('btnMax').addEventListener('click', () => api.windowToggleMaximize());
  $('btnClose').addEventListener('click', () => api.windowHide().then(() => {}));
  $('btnSettings').addEventListener('click', openSettings);
  $('btnFootSettings').addEventListener('click', openSettings);
  $('btnTheme').addEventListener('click', () => {
    const dark = (state.app && state.app.theme) === 'dark';
    api.updateSettings({ theme: dark ? 'light' : 'dark' }).then((settings) => {
      state.settings = settings;
      state.app.theme = dark ? 'light' : 'dark';
      applyState(state);
    }).catch((err) => showToast(err.message, 'error'));
  });
  $('btnWeek').addEventListener('click', () => {
    if (weekState.open) {
      weekState.fromWeek = false;
      showDocArea();
      renderHeader();
    } else {
      showWeekView();
    }
  });
  $('btnWeekRefresh').addEventListener('click', () => loadWeekOverview());
  $('btnWeekBack').addEventListener('click', () => {
    weekState.fromWeek = false;
    showWeekView();
  });
  $('btnAttach').addEventListener('click', async () => {
    const docId = (currentDoc && currentDoc.doc && currentDoc.doc.id) || '';
    if (!docId) return;
    try {
      const note = await call(api.attachDoc({ meta: { id: docId } }));
      mergeNote(note);
      weekState.fromWeek = false;
      selectNote(note.id, { force: true });
      showToast('已加入便签');
    } catch (err) { showToast(err.message, 'error'); }
  });
  $('weekList').addEventListener('click', (event) => {
    const row = event.target.closest('[data-doc-id]');
    if (row) openWeekDay(row);
  });
  $('todayWeek').addEventListener('click', (event) => {
    event.stopPropagation();
    showWeekView();
  });
  $('btnMainPin').addEventListener('click', async () => {
    try {
      const next = !(state.settings && state.settings.mainOnTop);
      await call(api.windowSetOnTop(next));
      state.settings.mainOnTop = next;
      applyState(state);
    } catch (err) { showToast(err.message, 'error'); }
  });
  $('connPill').addEventListener('click', () => handleOfflineAction(state.connection?.state === 'online' ? 'retry' : 'launch'));
  $('offlineAction').addEventListener('click', () => handleOfflineAction($('offlineAction').dataset.mode || 'retry'));
  $('btnNewNote').addEventListener('click', openNewNote);
  $('btnAddDoc').addEventListener('click', openDocPicker);
  $('btnQuickSearch').addEventListener('click', openDocPicker);
  $('todayCard').addEventListener('click', () => {
    const t = state.today || (state.notes || []).find((n) => n.kind === 'today');
    if (t) selectNote(t.id);
  });
  $('sidebarScroll').addEventListener('click', (event) => {
    const more = event.target.closest('[data-more]');
    if (more) {
      event.stopPropagation();
      const note = noteById(more.dataset.more);
      if (note) openNoteMenu(note, more);
      return;
    }
    const item = event.target.closest('[data-note-id]');
    if (item && item.dataset.noteId) selectNote(item.dataset.noteId);
  });
  $('sidebarScroll').addEventListener('contextmenu', (event) => {
    const item = event.target.closest('[data-note-id]');
    if (!item || !item.dataset.noteId) return;
    event.preventDefault();
    const note = noteById(item.dataset.noteId);
    if (note) openNoteMenu(note, item);
  });
  $('btnSticky').addEventListener('click', toggleSticky);
  $('btnDocPin').addEventListener('click', togglePin);
  $('btnDocColor').addEventListener('click', (event) => {
    const note = activeNote();
    if (note) openColorMenu(event.currentTarget, note, (color) => updateNoteColor(note.id, color));
  });
  $('btnOpenSiYuan').addEventListener('click', () => {
    const note = activeNote();
    if (note?.docId) call(api.openInSiYuan(note.docId)).catch((e) => showToast(e.message, 'error'));
  });
  $('btnDocMore').addEventListener('click', (event) => openDocMenu(event.currentTarget));
  $('docTitle').addEventListener('dblclick', startTitleEdit);
  $('btnAddTask').addEventListener('click', addTask);
  $('btnAddText').addEventListener('click', addText);
  $('btnAddHeading').addEventListener('click', addHeading);
  $('btnHighlight').addEventListener('mousedown', (event) => event.preventDefault());
  $('btnHighlight').addEventListener('click', () => {
    if (!blockView.markSelection()) showToast('双击一段文字，选中后再点荧光笔');
  });
  $('docEmpty').addEventListener('click', (event) => {
    const action = event.target.closest('[data-empty]');
    if (!action) return;
    const kind = action.dataset.empty;
    if (kind === 'reload' || kind === 'retry') refreshCurrent(true);
    if (kind === 'add-first') addText();
    if (kind === 'pick-doc') openDocPicker();
    if (kind === 'open-siyuan') {
      const note = activeNote();
      if (note?.docId) call(api.openInSiYuan(note.docId)).catch((e) => showToast(e.message, 'error'));
      else showToast('先在思源里创建这篇记录，再回来刷新。');
    }
  });
  const onSearch = debounceSearch();
  $('searchInput').addEventListener('input', () => {
    searchQuery = $('searchInput').value;
    onSearch();
  });
  $('searchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $('searchInput').value = '';
      searchQuery = '';
      renderSidebar();
      $('searchInput').blur();
    }
    if (event.key === 'Enter') {
      const first = document.querySelector('.note-item');
      if (first) selectNote(first.dataset.noteId);
    }
  });
  $('docBlocks').addEventListener('mouseup', () => {});
}

function subscribe() {
  unsubs.push(api.on('state:changed', (next) => applyState(next)));
  unsubs.push(api.on('notes:changed', (notes) => {
    state.notes = Array.isArray(notes) ? notes : state.notes;
    state.today = state.notes.find((n) => n.kind === 'today') || state.today;
    renderSidebar();
    renderToday();
    renderHeader();
    if (onboardingEl) updateOnboarding();
  }));
  unsubs.push(api.on('note:changed', (note) => {
    if (!note) return;
    const previous = noteById(note.id);
    mergeNote(note);
    renderSidebar();
    renderToday();
    renderHeader();
    if (previous && currentNoteId === note.id && note.docId && note.docId !== previous.docId) {
      loadDoc(currentNoteId, { force: true, silent: true });
    }
  }));
  unsubs.push(api.on('doc:changed', ({ noteId, payload }) => {
    if (noteId !== currentNoteId || !payload) return;
    if (blockView.isEditing()) {
      pendingPayload = payload;
      setDocStatus('saving', '有更新 · 保存后刷新');
      return;
    }
    applyDoc(payload);
  }));
  unsubs.push(api.on('connection:changed', (status) => {
    const wasOnline = state.connection && state.connection.state === 'online';
    state.connection = status;
    renderTitlebar();
    renderBanner();
    renderFootStatus();
    if (!wasOnline && status.state === 'online' && currentNoteId) {
      setTimeout(() => { if (!blockView.isEditing()) refreshCurrent(true, true); }, 700);
    }
  }));
  unsubs.push(api.on('settings:changed', (settings) => {
    state.settings = { ...state.settings, ...settings };
    applyState(state);
  }));
  unsubs.push(api.on('theme:changed', (theme) => {
    state.app.theme = theme;
    setTheme(theme);
    renderTitlebar();
  }));
  unsubs.push(api.on('app:toast', (payload) => {
    if (payload && payload.message) showToast(payload.message, payload.type || 'info');
  }));
  unsubs.push(api.on('app:command', (command) => {
    if (!command) return;
    if (command.action === 'new-note') openNewNote();
    if (command.action === 'open-settings') openSettings();
    if (command.action === 'select-note' && command.noteId) selectNote(command.noteId);
    if (command.action === 'focus-search') $('searchInput').focus();
  }));
}

function bindKeyboard() {
  document.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === 'Escape') {
      if (popover) { closePopover(); return; }
      if (modalStack.length) { closeModal(); return; }
      if (settingsOverlay) { closeSettings(); return; }
      return;
    }
    if (mod && event.key.toLowerCase() === 'n' && !event.shiftKey) {
      event.preventDefault();
      openNewNote();
    } else if (mod && event.key.toLowerCase() === 'k' && !event.shiftKey) {
      event.preventDefault();
      $('searchInput').focus();
    } else if (mod && event.key.toLowerCase() === 'k' && event.shiftKey) {
      event.preventDefault();
      openDocPicker();
    } else if (mod && event.key === ',') {
      event.preventDefault();
      openSettings();
    } else if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      refreshCurrent(true);
    } else if (mod && event.shiftKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      const t = state.today || (state.notes || []).find((n) => n.kind === 'today');
      if (t) selectNote(t.id);
    } else if (mod && event.shiftKey && event.key.toLowerCase() === 'w') {
      event.preventDefault();
      if (weekState.open) {
        weekState.fromWeek = false;
        showDocArea();
        renderHeader();
      } else {
        showWeekView();
      }
    } else if (mod && event.shiftKey && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      toggleSticky();
    } else if (event.key === 'F5') {
      event.preventDefault();
      refreshCurrent(true);
    }
  });
}

async function init() {
  blockView = new BlockView($('docBlocks'), {
    onSaveEdit: saveBlockEdit,
    onToggle: toggleItem,
    onDelete: deleteEntity,
    onLink: (url) => {
      if (url.startsWith('siyuan://')) {
        const id = url.split('/').pop();
        if (id) call(api.openInSiYuan(id)).catch((e) => showToast(e.message, 'error'));
      } else {
        call(api.openExternal(url)).catch((e) => showToast(e.message, 'error'));
      }
    },
  });
  bindChrome();
  bindKeyboard();
  subscribe();
  try {
    const boot = await call(api.bootstrap());
    state = { ...state, ...boot };
    applyState(state);
    selectInitial();
  } catch (err) {
    showToast('启动失败：' + err.message, 'error', 6000);
    setDocStatus('error', '启动失败');
  }
}

window.addEventListener('DOMContentLoaded', init);
