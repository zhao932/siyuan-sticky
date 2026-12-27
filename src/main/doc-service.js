'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { ensureDir, readJson, writeJsonAtomic, sha1, sqlQuote } = require('./fs-utils');
const { parseDoc, semanticHash, editItemRaw, makeItemMarkdown, countProgress, snippetOf } = require('./block-parser');
const { findTodayDoc, findWeekDocs, parseRangeInPath, formatDateLabel, docFromRow, iconFromIal, localDateKey } = require('./today');
const { SiYuanOfflineError, SiYuanApiError } = require('./siyuan-client');

class DocConflictError extends Error {
  constructor(message = '内容已在别处被修改，请刷新后再试') {
    super(message);
    this.name = 'DocConflictError';
    this.conflict = true;
  }
}

class DocMissingError extends Error {
  constructor(message = '这篇文档已不存在') {
    super(message);
    this.name = 'DocMissingError';
    this.missing = true;
  }
}

class ReadOnlyError extends Error {
  constructor(message = '当前是只读模式') {
    super(message);
    this.name = 'ReadOnlyError';
    this.readOnly = true;
  }
}

function tagsFromRow(row) {
  const raw = String((row && row.tag) || '').trim();
  if (!raw) return [];
  const hashed = [...raw.matchAll(/#([^#]+)#/g)].map((m) => `#${m[1]}#`);
  if (hashed.length) return [...new Set(hashed)];
  return [...new Set(raw.split(/[,，\s]+/).filter(Boolean))];
}

function docMetaFromRow(row) {
  const parsed = docFromRow(row, { todayPrefix: '' });
  return {
    id: row.id,
    title: row.content || '',
    hpath: row.hpath || '',
    notebook: row.box || '',
    updated: row.updated || '',
    created: row.created || '',
    tags: tagsFromRow(row),
    icon: iconFromIal(row.ial) || parsed.icon || '',
  };
}

class DocService extends EventEmitter {
  constructor({ config, notes, connection, cacheDir, logger }) {
    super();
    this.config = config;
    this.notes = notes;
    this.connection = connection;
    this.cacheDir = ensureDir(cacheDir);
    this.log = logger || (() => {});
    this.memory = new Map();
    this._todayBusy = null;
    this._weekCache = null;
    this._loggedOnce = {};
  }

  // 思源没开 / 内核不可达属于正常状态，不当成错误刷日志。
  _isOfflineError(err) {
    if (!err) return false;
    if (err instanceof SiYuanOfflineError || err.offline) return true;
    const msg = String(err.message || err);
    return /思源没有在运行|ECONNREFUSED|ECONNRESET|ECONNABORTED|无法连接思源|连接思源超时/.test(msg);
  }

  // 同一条原因只记一次；错误内容变了、或恢复之后再记。
  _logOnce(key, message) {
    if (!this._loggedOnce) this._loggedOnce = {};
    if (this._loggedOnce[key] === message) return;
    this._loggedOnce[key] = message;
    this.log(message);
  }

  _resetLogOnce(key) {
    if (!this._loggedOnce) this._loggedOnce = {};
    this._loggedOnce[key] = '';
  }

  _sameValue(a, b) {
    if (a === b) return true;
    if (a == null || b == null) return false;
    if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
    return false;
  }

  _cacheFile(docId) {
    return path.join(this.cacheDir, `${docId}.json`);
  }

  readCache(docId) {
    if (!docId) return null;
    if (this.memory.has(docId)) return this.memory.get(docId);
    const data = readJson(this._cacheFile(docId), null);
    if (data && data.docId === docId && data.kramdown) {
      this.memory.set(docId, data);
      return data;
    }
    return null;
  }

  writeCache(docId, data) {
    if (!docId) return;
    const payload = { ...data, docId, version: 1 };
    this.memory.set(docId, payload);
    try {
      writeJsonAtomic(this._cacheFile(docId), payload);
    } catch (err) {
      this.log('cache write failed: ' + err.message);
    }
  }

  invalidate(docId) {
    if (docId) this.memory.delete(docId);
  }

  pruneCache(maxAgeDays = 60, maxFiles = 300) {
    try {
      const files = fs.readdirSync(this.cacheDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const full = path.join(this.cacheDir, f);
          const stat = fs.statSync(full);
          return { full, mtime: stat.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      const cutoff = Date.now() - maxAgeDays * 24 * 3600 * 1000;
      for (let i = 0; i < files.length; i++) {
        if (i >= maxFiles || files[i].mtime < cutoff) {
          try { fs.unlinkSync(files[i].full); } catch {}
        }
      }
    } catch {}
  }

  _resolveNote(noteId) {
    const note = this.notes.get(noteId);
    if (note) return note;
    const id = String(noteId || '');
    if (id.startsWith('doc:')) {
      const docId = id.slice(4);
      if (!docId) return null;
      return {
        id,
        kind: 'doc',
        docId,
        title: '',
        hpath: '',
        notebook: '',
        tags: [],
        icon: '',
        color: 'butter',
        pinned: false,
        order: 0,
        createdAt: '',
        lastSyncedAt: '',
        snippet: '',
        progress: { done: 0, total: 0 },
        sticky: { open: false },
        virtual: true,
      };
    }
    return null;
  }

  async _fetchNetwork(docId) {
    const client = this.connection.getClient();
    let row = null;
    for (let i = 0; i < 4; i++) {
      row = await client.docRow(docId);
      if (row) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (!row) throw new DocMissingError();
    const [kramdown, children] = await Promise.all([
      client.getBlockKramdown(docId),
      client.getChildBlocks(docId).catch(() => []),
    ]);
    if (!kramdown) throw new DocMissingError();
    const meta = docMetaFromRow(row);
    const blocks = parseDoc(kramdown, children);
    const progress = countProgress(blocks);
    const snippet = snippetOf(blocks);
    // 语义指纹：忽略 IAL（updated 之类），只认真正的内容变化。
    const fingerprint = semanticHash(kramdown);
    const cached = this.readCache(docId);
    const unchanged = Boolean(cached && cached.fingerprint && cached.fingerprint === fingerprint);
    const data = {
      doc: meta,
      kramdown,
      children,
      blocks,
      progress,
      snippet,
      fingerprint,
      fetchedAt: new Date().toISOString(),
      source: 'online',
    };
    this._resetLogOnce('network');
    if (unchanged) {
      // 内容没变：只更新内存，不再把缓存文件重写一遍。
      this.memory.set(docId, { ...cached, ...data });
    } else {
      this.writeCache(docId, data);
    }
    data.changed = !unchanged;
    return data;
  }

  async _fetchDisk(docId) {
    const data = await this.connection.cliRead(async (cli) => {
      const rows = await cli.querySql(`SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' AND id='${sqlQuote(docId)}' LIMIT 1`);
      const row = (rows && rows[0]) || { id: docId, content: '', hpath: '', box: '', updated: '', created: '', tag: '', ial: '' };
      const kramdown = await cli.getKramdown(docId);
      return { row, kramdown };
    });
    const blocks = parseDoc(data.kramdown, []);
    const meta = docMetaFromRow(data.row);
    const payload = {
      doc: meta,
      kramdown: data.kramdown,
      children: [],
      blocks,
      progress: countProgress(blocks),
      snippet: snippetOf(blocks),
      fetchedAt: new Date().toISOString(),
      source: 'disk',
    };
    this.writeCache(docId, payload);
    return payload;
  }

  async _fetchAny(docId) {
    const status = this.connection.getStatus();
    if (status.state === 'online' || status.state === 'checking') {
      try {
        return await this._fetchNetwork(docId);
      } catch (err) {
        if (err instanceof DocMissingError) throw err;
        if (!this._isOfflineError(err)) {
          this._logOnce('network', 'network read failed: ' + err.message);
          const cache = this.readCache(docId);
          if (cache) return { ...cache, source: 'cache' };
          throw err;
        }
        // 思源没开：正常状态，直接落到磁盘/缓存，不刷错误日志。
      }
    }
    try {
      if (await this.connection.canUseDisk()) return await this._fetchDisk(docId);
    } catch (err) {
      this.log('disk read failed: ' + err.message);
    }
    const cache = this.readCache(docId);
    if (cache) return { ...cache, source: 'cache' };
    throw new SiYuanOfflineError('思源未启动，也没有本地缓存');
  }

  async _payloadFor(note, data, source) {
    const settings = this.config.get();
    const readOnly = source === 'cache' || (source === 'disk' && !settings.offlineWrite);
    const notePayload = { ...note };
    return {
      note: notePayload,
      doc: data.doc,
      blocks: data.blocks,
      progress: data.progress,
      snippet: data.snippet,
      today: note.kind === 'today' ? {
        isToday: Boolean(note.todayIsToday),
        dateLabel: note.todayDateLabel || formatDateLabel(new Date()),
        weekLabel: note.todayWeekLabel || '',
        docTitle: note.todayDocTitle || (data.doc && data.doc.title) || '',
      } : null,
      source,
      readOnly,
      stale: source !== 'online',
      fetchedAt: data.fetchedAt,
      changed: data.changed !== false,
    };
  }

  async refreshToday({ force = false } = {}) {
    const note = this.notes.getToday();
    const todayKey = localDateKey(new Date());
    if (!force && note.todayResolvedDate === todayKey && note.docId) return note;
    if (this._todayBusy) return this._todayBusy;

    const run = (async () => {
      const status = this.connection.getStatus();
      if (status.state !== 'online' && status.state !== 'checking') {
        // Offline at midnight: move the note to the new day instead of leaving
        // yesterday's document pinned as "today" until the app restarts.
        if (note.todayResolvedDate !== todayKey) {
          this.notes.update(note.id, {
            todayResolvedDate: todayKey,
            todayDateLabel: formatDateLabel(new Date()),
            todayWeekLabel: '',
            todayIsToday: false,
            todayDocTitle: '',
            docId: '',
            hpath: '',
            notebook: '',
            tags: [],
          });
          this.emit('note-updated', this.notes.get(note.id));
        }
        return this.notes.get(note.id);
      }
      try {
        const settings = this.config.get();
        const result = await findTodayDoc(this.connection.getClient(), settings);
        const patch = {
          todayResolvedDate: todayKey,
          todayDateLabel: result.dateLabel,
          todayWeekLabel: result.weekLabel,
          todayIsToday: result.isToday,
          todayDocTitle: result.doc ? result.doc.title : '',
          lastSyncedAt: new Date().toISOString(),
        };
        if (result.doc) {
          Object.assign(patch, {
            docId: result.doc.id,
            notebook: result.doc.notebook,
            hpath: result.doc.hpath,
            icon: result.doc.icon || note.icon || '1f4c5',
            tags: result.doc.tags || [],
          });
        } else {
          Object.assign(patch, { docId: '', hpath: '', notebook: '', tags: [] });
        }
        this._resetLogOnce('today');
        this.notes.update(note.id, patch);
        this.emit('note-updated', this.notes.get(note.id));
        return this.notes.get(note.id);
      } catch (err) {
        // 思源没开属于正常状态，不当成错误刷屏；同一原因也只记一次。
        if (!this._isOfflineError(err)) {
          this._logOnce('today', 'today resolve failed: ' + (err.message || err));
        }
        return note;
      }
    })();

    this._todayBusy = run;
    try {
      return await run;
    } finally {
      if (this._todayBusy === run) this._todayBusy = null;
    }
  }

  async getNoteDoc(noteId, { force = false } = {}) {
    let note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    if (note.kind === 'today') {
      note = await this.refreshToday({ force });
    }
    if (!note.docId) {
      return {
        note,
        doc: null,
        blocks: [],
        progress: { done: 0, total: 0 },
        snippet: '',
        today: note.kind === 'today' ? {
          isToday: false,
          dateLabel: note.todayDateLabel || formatDateLabel(new Date()),
          weekLabel: note.todayWeekLabel || '',
          docTitle: '',
        } : null,
        source: this.connection.getStatus().state === 'online' ? 'online' : 'cache',
        readOnly: true,
        stale: false,
        fetchedAt: '',
        empty: true,
      };
    }
    const data = await this._fetchAny(note.docId);
    const source = data.source === 'online' || data.source === 'disk' ? data.source : 'cache';
    // Refresh cached metadata on the note so the sidebar stays useful.
    const patch = {
      docId: note.docId,
      notebook: data.doc.notebook || note.notebook,
      hpath: data.doc.hpath || note.hpath,
      icon: data.doc.icon || note.icon,
      tags: data.doc.tags || note.tags,
      snippet: data.snippet || note.snippet,
      progress: data.progress || note.progress,
      lastSyncedAt: data.fetchedAt,
    };
    if (note.kind !== 'today' && data.doc.title) {
      const overrideFresh = note.titleOverride && (Date.now() - new Date(note.titleOverrideAt || 0).getTime() < 30000);
      if (overrideFresh && data.doc.title !== note.titleOverride) {
        patch.title = note.titleOverride;
      } else if (data.doc.title) {
        patch.title = data.doc.title;
        if (note.titleOverride) patch.titleOverride = '';
      }
    }
    if (note.kind === 'today') {
      const overrideFresh = note.titleOverride && (Date.now() - new Date(note.titleOverrideAt || 0).getTime() < 30000);
      patch.todayDocTitle = overrideFresh && data.doc.title !== note.titleOverride ? note.titleOverride : data.doc.title;
      if (!overrideFresh && note.titleOverride) patch.titleOverride = '';
    }
    if (note.virtual) {
      note = { ...note, ...patch };
    } else {
      // 内容与元数据都没变时不必重写 notes.json（原来每 30 秒写一次）。
      const metaSame = Object.entries(patch)
        .every(([key, value]) => key === 'lastSyncedAt' || this._sameValue(note[key], value));
      if (data.changed !== false || !metaSame) {
        this.notes.update(note.id, patch);
        note = this.notes.get(note.id);
      } else {
        // 内容没变：只把内存里的同步时间推进，磁盘上不写。
        note.lastSyncedAt = data.fetchedAt;
      }
    }
    const payload = await this._payloadFor(note, data, source);
    this.emit('doc-updated', { noteId, payload });
    return payload;
  }

  _clientForWrite() {
    // Verify the endpoint once so a closed SiYuan immediately goes to the disk path.
    return this.connection.getClient();
  }

  async _writeOnline(note, fn) {
    const client = this._clientForWrite();
    const result = await fn(client);
    if (note.docId) this.invalidate(note.docId);
    return result;
  }

  async _writeWithFallback(note, onlineFn, cliFn) {
    try {
      return await this._writeOnline(note, onlineFn);
    } catch (err) {
      if (!(err instanceof SiYuanOfflineError) && !err.offline) throw err;
      const settings = this.config.get();
      if (!settings.offlineWrite) {
        throw new ReadOnlyError('思源未连接，当前为只读模式。可在设置里允许离线写入。');
      }
      if (!(await this.connection.canUseDisk())) {
        throw new ReadOnlyError('思源未连接，无法写回。请先启动思源。');
      }
      const cli = this.connection.getCli();
      const result = await this.connection.cliWrite(() => cliFn(cli));
      if (note.docId) this.invalidate(note.docId);
      return result;
    }
  }

  async _readCurrentRaw(note, blockId) {
    const status = this.connection.getStatus();
    try {
      if (status.state !== 'offline') {
        return await this.connection.getClient().getBlockKramdown(blockId);
      }
    } catch (err) {
      if (!(err instanceof SiYuanOfflineError) && !err.offline) throw err;
    }
    if (await this.connection.canUseDisk()) {
      return this.connection.cliRead((cli) => cli.getKramdown(blockId));
    }
    throw new ReadOnlyError('无法读取当前内容，已取消写入');
  }

  async updateBlock(noteId, { blockId, markdown, baselineHash }) {
    const note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    const data = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n');
    const apply = async (client) => {
      const current = await client.getBlockKramdown(blockId);
      if (baselineHash && semanticHash(current) !== baselineHash) throw new DocConflictError();
      await client.updateBlock(blockId, data);
    };
    const applyCli = async (cli) => {
      const current = await cli.getKramdown(blockId);
      if (baselineHash && semanticHash(current) !== baselineHash) throw new DocConflictError();
      await cli.updateBlock(blockId, data);
    };
    await this._writeWithFallback(note, apply, applyCli);
    return this.getNoteDoc(noteId, { force: true });
  }

  async updateItem(noteId, { itemId, text, checked, baselineHash }) {
    const note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    const apply = async (client) => {
      const current = await client.getBlockKramdown(itemId);
      if (baselineHash && semanticHash(current) !== baselineHash) throw new DocConflictError();
      const next = editItemRaw(current, { text, checked });
      if (!next.trim()) throw new Error('内容不能为空');
      await client.updateBlock(itemId, next);
    };
    const applyCli = async (cli) => {
      const current = await cli.getKramdown(itemId);
      if (baselineHash && semanticHash(current) !== baselineHash) throw new DocConflictError();
      const next = editItemRaw(current, { text, checked });
      if (!next.trim()) throw new Error('内容不能为空');
      await cli.updateBlock(itemId, next);
    };
    await this._writeWithFallback(note, apply, applyCli);
    return this.getNoteDoc(noteId, { force: true });
  }

  async addTask(noteId, { listId, afterItemId, text = '' }) {
    const note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    const md = makeItemMarkdown(text || '新任务');
    const apply = async (client) => {
      if (listId) await client.insertBlock({ parentID: listId, previousID: afterItemId || '', markdown: md });
      else await client.insertBlock({ parentID: note.docId, previousID: afterItemId || '', markdown: md });
    };
    const applyCli = async (cli) => {
      if (listId) await cli.insertBlock(listId, afterItemId || '', md);
      else await cli.insertBlock(note.docId, afterItemId || '', md);
    };
    await this._writeWithFallback(note, apply, applyCli);
    return this.getNoteDoc(noteId, { force: true });
  }

  async addBlock(noteId, { afterId, markdown = '', type = 'p' }) {
    const note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    let data = String(markdown || '');
    if (type === 'h') data = data.startsWith('#') ? data : `## ${data}`;
    const apply = async (client) => {
      if (afterId) {
        await client.insertBlock({ parentID: note.docId, previousID: afterId, markdown: data || ' ' });
      } else {
        await client.appendBlock({ parentID: note.docId, markdown: data || ' ' });
      }
    };
    const applyCli = async (cli) => {
      if (afterId) await cli.insertBlock(note.docId, afterId, data || ' ');
      else await cli.appendBlock(note.docId, data || ' ');
    };
    await this._writeWithFallback(note, apply, applyCli);
    return this.getNoteDoc(noteId, { force: true });
  }

  async deleteBlock(noteId, blockId) {
    const note = this._resolveNote(noteId);
    if (!note) throw new Error('便签不存在');
    const apply = async (client) => { await client.deleteBlock(blockId); };
    const applyCli = async (cli) => { await cli.deleteBlock(blockId); };
    await this._writeWithFallback(note, apply, applyCli);
    return this.getNoteDoc(noteId, { force: true });
  }

  async renameNote(noteId, title) {
    const note = this._resolveNote(noteId);
    if (!note || !note.docId) throw new Error('没有可改名的文档');
    const clean = String(title || '').trim();
    if (!clean) throw new Error('标题不能为空');
    const apply = async (client) => { await client.renameDoc(note.docId, clean); };
    const applyCli = async (cli) => { await cli.renameDoc(note.docId, clean); };
    await this._writeWithFallback(note, apply, applyCli);
    if (note.virtual) {
      // Virtual documents live outside the notes store; nothing to persist locally.
    } else if (note.kind !== 'today') {
      this.notes.update(note.id, { title: clean, titleOverride: clean, titleOverrideAt: new Date().toISOString() });
    } else {
      this.notes.update(note.id, { todayDocTitle: clean, titleOverride: clean, titleOverrideAt: new Date().toISOString() });
    }
    const payload = await this.getNoteDoc(noteId, { force: true });
    // The SQL index can lag a moment behind renameDocByID; keep the UI truthful.
    if (payload && payload.doc) payload.doc.title = clean;
    if (payload && payload.note && note.kind !== 'today') payload.note.title = clean;
    if (payload && payload.note && note.kind === 'today') payload.note.todayDocTitle = clean;
    if (payload && payload.today) payload.today.docTitle = clean;
    return payload;
  }

  async createNote({ title, notebookId, color, markdown = '' }) {
    const client = this.connection.getClient();
    const cleanTitle = String(title || '').trim() || `便签 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
    const safeTitle = cleanTitle.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || '便签';
    const safePath = '/' + safeTitle;
    let docId = '';
    let lastErr = null;
    for (let i = 0; i < 4; i++) {
      try {
        docId = await client.createDoc({ notebook: notebookId, path: safePath, markdown });
        if (docId) break;
      } catch (err) {
        lastErr = err;
        if (!/metadata is not ready|indexUnavailable/i.test(err.message)) break;
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
    }
    if (!docId) throw lastErr || new Error('创建文档失败');
    await new Promise((resolve) => setTimeout(resolve, 450));
    if (!String(markdown || '').trim()) {
      try {
        const tree = await client.getChildBlocks(docId);
        for (const child of tree || []) {
          if (child.type === 'p' && !String(child.content || '').trim()) {
            await client.deleteBlock(child.id);
          }
        }
      } catch {}
    }
    const note = this.notes.addDoc({ id: docId, content: cleanTitle, hpath: safePath, box: notebookId }, {
      color,
      notebook: notebookId,
      title: cleanTitle,
      hpath: safePath,
    });
    this.emit('note-updated', note);
    try {
      return await this.getNoteDoc(note.id, { force: true });
    } catch {
      return {
        note,
        doc: { id: docId, title: cleanTitle, hpath: safePath, notebook: notebookId, tags: [], icon: '' },
        blocks: [],
        progress: { done: 0, total: 0 },
        snippet: '',
        today: null,
        source: 'online',
        readOnly: false,
        stale: false,
        fetchedAt: new Date().toISOString(),
        empty: true,
      };
    }
  }

  async getWeekOverview({ force = false } = {}) {
    const now = new Date();
    if (!force && this._weekCache && Date.now() - this._weekCache.at < 60000) {
      return this._weekCache.data;
    }
    const status = this.connection.getStatus();
    if (status.state !== 'online') throw new Error('思源未连接，无法查看本周概览');
    const settings = this.config.get();
    const client = this.connection.getClient();
    const todayNote = this.notes.getToday();
    const parsedRange = parseRangeInPath((todayNote && todayNote.hpath) || '');
    const week = await findWeekDocs(client, settings, { now, range: parsedRange });
    const days = await Promise.all(week.days.map(async (day) => {
      if (!day.doc) return { ...day, progress: { done: 0, total: 0 }, added: false };
      let progress = { done: 0, total: 0 };
      try {
        const kramdown = await client.getBlockKramdown(day.doc.id);
        progress = countProgress(parseDoc(kramdown, []));
      } catch (err) {
        this.log('week progress failed: ' + err.message);
      }
      return {
        ...day,
        progress,
        added: Boolean(this.notes.getByDocId(day.doc.id)),
        noteId: (this.notes.getByDocId(day.doc.id) || {}).id || '',
      };
    }));
    const data = { ...week, days, generatedAt: new Date().toISOString() };
    this._weekCache = { at: Date.now(), data };
    return data;
  }

  async searchDocs(keyword) {
    const client = this.connection.getClient();
    const rows = await client.searchDocs(keyword, 50);
    const notebookMap = new Map((this.connection.notebooks || []).map((n) => [n.id, n]));
    return rows.map((row) => {
      const meta = docMetaFromRow(row);
      const nb = notebookMap.get(row.box);
      return {
        ...meta,
        notebookName: nb ? nb.name : '',
        notebookClosed: nb ? Boolean(nb.closed) : false,
        added: Boolean(this.notes.getByDocId(row.id)),
      };
    });
  }

  async recentDocs() {
    const client = this.connection.getClient();
    const rows = await client.recentDocs(40);
    const notebookMap = new Map((this.connection.notebooks || []).map((n) => [n.id, n]));
    return rows.map((row) => {
      const meta = docMetaFromRow(row);
      const nb = notebookMap.get(row.box);
      return {
        ...meta,
        notebookName: nb ? nb.name : '',
        notebookClosed: nb ? Boolean(nb.closed) : false,
        added: Boolean(this.notes.getByDocId(row.id)),
      };
    });
  }

  async attachDoc(metaRow, { color } = {}) {
    if (!metaRow || !metaRow.id) throw new Error('文档不存在');
    let row = metaRow;
    if (!row.content) {
      row = await this.connection.getClient().docRow(metaRow.id);
    }
    if (!row) throw new DocMissingError();
    const memo = docMetaFromRow(row);
    const note = this.notes.addDoc({
      id: memo.id,
      content: memo.title,
      hpath: memo.hpath,
      box: memo.notebook,
      icon: memo.icon,
      tags: memo.tags,
    }, {
      color,
      notebook: memo.notebook,
      title: memo.title,
      hpath: memo.hpath,
    });
    this.emit('note-updated', note);
    return note;
  }
}

module.exports = {
  DocService,
  DocConflictError,
  DocMissingError,
  ReadOnlyError,
  tagsFromRow,
  docMetaFromRow,
};
