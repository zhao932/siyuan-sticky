'use strict';

const path = require('path');
const { readJson, writeJsonAtomic, backupFile, nowIso } = require('./fs-utils');
const { NOTE_COLOR_NAMES } = require('./constants');

function makeId(prefix = 'n') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultSticky() {
  return {
    open: false,
    x: null,
    y: null,
    width: 344,
    height: 430,
    onTop: false,
    opacity: 1,
    initialized: false,
  };
}

class NotesStore {
  constructor(stateDir) {
    this.stateDir = stateDir;
    this.file = path.join(stateDir, 'notes.json');
    this.data = { version: 1, notes: [], todayId: 'today' };
    this._load();
  }

  _load() {
    const loaded = readJson(this.file, null);
    if (loaded && Array.isArray(loaded.notes)) {
      this.data = {
        version: 1,
        notes: loaded.notes.filter((n) => n && typeof n === 'object' && n.id),
        todayId: loaded.todayId || 'today',
      };
    } else {
      this.data = { version: 1, notes: [], todayId: 'today' };
    }
    for (const note of this.data.notes) {
      note.sticky = { ...defaultSticky(), ...(note.sticky || {}) };
      if (!NOTE_COLOR_NAMES.includes(note.color)) note.color = 'butter';
      if (!note.kind) note.kind = 'doc';
      if (typeof note.order !== 'number') note.order = 0;
      if (typeof note.pinned !== 'boolean') note.pinned = false;
    }
    this.ensureToday();
    this.save();
  }

  save() {
    writeJsonAtomic(this.file, this.data);
  }

  backup() {
    backupFile(this.file);
  }

  ensureToday() {
    let today = this.data.notes.find((n) => n.id === this.data.todayId || n.kind === 'today');
    if (!today) {
      const minOrder = this.data.notes.reduce((min, n) => Math.min(min, n.order || 0), 0);
      today = {
        id: 'today',
        kind: 'today',
        docId: '',
        notebook: '',
        title: '今日工作',
        hpath: '',
        icon: '1f4c5',
        tags: [],
        color: 'butter',
        pinned: true,
        order: minOrder - 10,
        createdAt: nowIso(),
        lastOpenedAt: '',
        lastSyncedAt: '',
        snippet: '',
        progress: { done: 0, total: 0 },
        sticky: { ...defaultSticky(), onTop: false },
      };
      this.data.notes.unshift(today);
      this.data.todayId = today.id;
    }
    this.data.todayId = today.id;
    return today;
  }

  list() {
    return this.data.notes
      .slice()
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        const ao = Number.isFinite(a.order) ? a.order : 0;
        const bo = Number.isFinite(b.order) ? b.order : 0;
        if (ao !== bo) return ao - bo;
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      });
  }

  get(id) {
    return this.data.notes.find((n) => n.id === id) || null;
  }

  getByDocId(docId) {
    return this.data.notes.find((n) => n.docId === docId) || null;
  }

  getToday() {
    return this.ensureToday();
  }

  addDoc(doc, { color, pinned = false, notebook = '', title = '', hpath = '' } = {}) {
    if (!doc || !doc.id) throw new Error('缺少文档 ID');
    const existing = this.getByDocId(doc.id);
    if (existing) return existing;
    const maxOrder = this.data.notes.reduce((max, n) => Math.max(max, Number(n.order) || 0), 0);
    const note = {
      id: makeId(),
      kind: 'doc',
      docId: String(doc.id),
      notebook: notebook || doc.box || '',
      title: title || doc.content || doc.title || '未命名便签',
      hpath: hpath || doc.hpath || '',
      icon: doc.icon || '1f4c4',
      tags: doc.tags || [],
      color: NOTE_COLOR_NAMES.includes(color) ? color : this.data.notes.length % NOTE_COLOR_NAMES.length === 0 ? 'butter' : NOTE_COLOR_NAMES[this.data.notes.length % NOTE_COLOR_NAMES.length],
      pinned: Boolean(pinned),
      order: maxOrder + 10,
      createdAt: nowIso(),
      lastOpenedAt: '',
      lastSyncedAt: '',
      snippet: '',
      progress: { done: 0, total: 0 },
      sticky: defaultSticky(),
    };
    this.data.notes.push(note);
    this.save();
    return note;
  }

  update(id, patch) {
    const note = this.get(id);
    if (!note) return null;
    const immutable = new Set(['id', 'kind', 'createdAt']);
    for (const [key, value] of Object.entries(patch || {})) {
      if (immutable.has(key)) continue;
      if (key === 'sticky') note.sticky = { ...defaultSticky(), ...(note.sticky || {}), ...(value || {}) };
      else note[key] = value;
    }
    this.save();
    return note;
  }

  updateSticky(id, patch) {
    const note = this.get(id);
    if (!note) return null;
    note.sticky = { ...defaultSticky(), ...(note.sticky || {}), ...(patch || {}) };
    this.save();
    return note;
  }

  setDocMeta(id, meta = {}) {
    const note = this.get(id);
    if (!note) return null;
    if (meta.docId) note.docId = String(meta.docId);
    if (meta.notebook !== undefined) note.notebook = meta.notebook || '';
    if (meta.title !== undefined && meta.title !== '') note.title = meta.title;
    if (meta.hpath !== undefined) note.hpath = meta.hpath || '';
    if (meta.icon !== undefined) note.icon = meta.icon || note.icon;
    if (meta.tags !== undefined) note.tags = meta.tags || [];
    if (meta.snippet !== undefined) note.snippet = meta.snippet || '';
    if (meta.progress !== undefined) note.progress = meta.progress || { done: 0, total: 0 };
    note.lastSyncedAt = nowIso();
    this.save();
    return note;
  }

  touch(id) {
    const note = this.get(id);
    if (!note) return null;
    note.lastOpenedAt = nowIso();
    this.data.settingsLastNote = id;
    this.save();
    return note;
  }

  reorder(ids) {
    const positions = new Map(ids.map((id, index) => [id, index * 10]));
    for (const note of this.data.notes) {
      if (positions.has(note.id)) note.order = positions.get(note.id);
    }
    this.save();
    return this.list();
  }

  remove(id) {
    const note = this.get(id);
    if (!note) return false;
    if (note.kind === 'today') return false;
    this.data.notes = this.data.notes.filter((n) => n.id !== id);
    this.save();
    return true;
  }

  nextColor() {
    const count = this.data.notes.filter((n) => n.kind !== 'today').length;
    return NOTE_COLOR_NAMES[count % NOTE_COLOR_NAMES.length];
  }
}

module.exports = { NotesStore, defaultSticky, makeId };
