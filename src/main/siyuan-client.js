'use strict';

const { sqlQuote } = require('./fs-utils');

class SiYuanError extends Error {
  constructor(message, { code = -1, endpoint = '', cause = null } = {}) {
    super(message);
    this.name = 'SiYuanError';
    this.code = code;
    this.endpoint = endpoint;
    this.cause = cause;
  }
}

class SiYuanOfflineError extends SiYuanError {
  constructor(message = '无法连接思源内核', options = {}) {
    super(message, options);
    this.name = 'SiYuanOfflineError';
    this.offline = true;
  }
}

class SiYuanApiError extends SiYuanError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'SiYuanApiError';
  }
}

class SiYuanClient {
  constructor({ baseUrl, token, timeout = 9000 } = {}) {
    this.baseUrl = (baseUrl || 'http://127.0.0.1:6806').replace(/\/+$/, '');
    this.token = token || '';
    this.timeout = timeout;
  }

  configure({ baseUrl, token, timeout } = {}) {
    if (baseUrl) this.baseUrl = baseUrl.replace(/\/+$/, '');
    if (typeof token === 'string') this.token = token;
    if (timeout) this.timeout = timeout;
  }

  async request(endpoint, payload = {}, { timeout } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout || this.timeout);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (this.token) headers.Authorization = `Token ${this.token}`;
      const res = await fetch(this.baseUrl + endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload || {}),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new SiYuanApiError(`内核返回 HTTP ${res.status}`, { endpoint, code: res.status });
      }
      let json;
      try {
        json = text ? JSON.parse(text) : { code: 0, data: null };
      } catch {
        throw new SiYuanApiError('内核返回了无法解析的内容', { endpoint });
      }
      if (json.code !== 0) {
        throw new SiYuanApiError(json.msg || `内核错误 ${json.code}`, { endpoint, code: json.code });
      }
      return json.data;
    } catch (err) {
      if (err instanceof SiYuanError) throw err;
      if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
        throw new SiYuanOfflineError('连接思源超时', { endpoint, cause: err });
      }
      const code = err && err.cause && err.cause.code ? err.cause.code : '';
      if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH') {
        throw new SiYuanOfflineError('思源没有在运行', { endpoint, cause: err });
      }
      throw new SiYuanOfflineError(err && err.message ? err.message : '无法连接思源', { endpoint, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  async version() {
    return this.request('/api/system/version', {});
  }

  async notebooks() {
    const data = await this.request('/api/notebook/lsNotebooks', {});
    return (data && data.notebooks) || [];
  }

  async querySql(stmt) {
    const data = await this.request('/api/query/sql', { stmt });
    return Array.isArray(data) ? data : [];
  }

  async getBlockKramdown(id) {
    const data = await this.request('/api/block/getBlockKramdown', { id });
    return data && typeof data.kramdown === 'string' ? data.kramdown : '';
  }

  async getChildBlocks(id) {
    const data = await this.request('/api/block/getChildBlocks', { id });
    return Array.isArray(data) ? data : [];
  }

  async updateBlock(id, markdown) {
    return this.request('/api/block/updateBlock', { id, dataType: 'markdown', data: markdown });
  }

  async insertBlock({ parentID, previousID = '', markdown, dataType = 'markdown' }) {
    return this.request('/api/block/insertBlock', {
      parentID,
      previousID,
      dataType,
      data: markdown,
    });
  }

  async appendBlock({ parentID, markdown, dataType = 'markdown' }) {
    return this.request('/api/block/appendBlock', { parentID, dataType, data: markdown });
  }

  async deleteBlock(id) {
    return this.request('/api/block/deleteBlock', { id });
  }

  async renameDoc(id, title) {
    return this.request('/api/filetree/renameDocByID', { id, title });
  }

  async createDoc({ notebook, path: docPath, markdown = '' }) {
    return this.request('/api/filetree/createDocWithMd', {
      notebook,
      path: docPath,
      markdown,
    });
  }

  async searchDocs(keyword, limit = 40) {
    const k = String(keyword || '').trim();
    const where = k
      ? `AND (content LIKE '%${sqlQuote(k)}%' OR hpath LIKE '%${sqlQuote(k)}%')`
      : '';
    const sql = `SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' ${where} ORDER BY updated DESC LIMIT ${Number(limit) || 40}`;
    return this.querySql(sql);
  }

  async recentDocs(limit = 30) {
    return this.querySql(`SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' ORDER BY updated DESC LIMIT ${Number(limit) || 30}`);
  }

  async docRow(id) {
    const rows = await this.querySql(`SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' AND id='${sqlQuote(id)}' LIMIT 1`);
    return rows[0] || null;
  }

  async openNotebook(id) {
    return this.request('/api/notebook/openNotebook', { notebook: id });
  }
}

module.exports = {
  SiYuanClient,
  SiYuanError,
  SiYuanOfflineError,
  SiYuanApiError,
};
