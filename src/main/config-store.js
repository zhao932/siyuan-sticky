'use strict';

const path = require('path');
const { DEFAULT_SETTINGS } = require('./constants');
const { readJson, writeJsonAtomic, backupFile, ensureDir } = require('./fs-utils');

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      out[key] = deepMerge(base[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

class ConfigStore {
  constructor(stateDir) {
    this.stateDir = stateDir;
    ensureDir(stateDir);
    this.file = path.join(stateDir, 'config.json');
    this.data = { version: 1, settings: { ...DEFAULT_SETTINGS } };
    this._token = '';
    this._load();
  }

  _load() {
    const loaded = readJson(this.file, null);
    if (loaded && typeof loaded === 'object') {
      this.data = deepMerge({ version: 1, settings: { ...DEFAULT_SETTINGS } }, loaded);
    } else {
      this.data = { version: 1, settings: { ...DEFAULT_SETTINGS } };
      this.save();
    }
    this.settings = deepMerge({ ...DEFAULT_SETTINGS }, this.data.settings || {});
    this.data.settings = this.settings;
    if (process.env.SIYUAN_TOKEN) this._token = process.env.SIYUAN_TOKEN;
    else if (this.settings.tokenEnc) this._token = this._decrypt(this.settings.tokenEnc);
  }

  save() {
    this.data.settings = this.settings;
    writeJsonAtomic(this.file, this.data);
  }

  backup() {
    backupFile(this.file);
  }

  get() {
    return this.settings;
  }

  publicSettings() {
    return {
      ...this.settings,
      tokenEnc: '',
      tokenHint: this._token ? this._mask(this._token) : '',
    };
  }

  update(patch) {
    this.settings = deepMerge(this.settings, patch || {});
    this.save();
    return this.settings;
  }

  set(key, value) {
    this.settings[key] = value;
    this.save();
    return this.settings;
  }

  _mask(token) {
    if (!token) return '';
    if (token.length <= 6) return '••••••';
    return token.slice(0, 3) + '••••••' + token.slice(-2);
  }

  _safeStorage() {
    try {
      const { safeStorage } = require('electron');
      return safeStorage || null;
    } catch {
      return null;
    }
  }

  _encrypt(token) {
    if (!token) return '';
    const storage = this._safeStorage();
    if (storage && storage.isEncryptionAvailable()) {
      try {
        return 'enc:' + storage.encryptString(token).toString('base64');
      } catch {}
    }
    // Only reachable in tests / non-Electron contexts. Never write plaintext
    // from the real app; the in-memory token is enough for auto-detection.
    if (process.env.SIYUAN_ALLOW_PLAIN_TOKEN === '1') return 'plain:' + token;
    return '';
  }

  _decrypt(value) {
    if (!value) return '';
    try {
      if (value.startsWith('enc:')) {
        const storage = this._safeStorage();
        if (storage && storage.isEncryptionAvailable()) {
          return storage.decryptString(Buffer.from(value.slice(4), 'base64'));
        }
        return '';
      }
      if (value.startsWith('plain:')) return value.slice(6);
    } catch {}
    return '';
  }

  setToken(token) {
    this._token = String(token || '');
    this.settings.tokenEnc = this._encrypt(this._token);
    this.save();
    return this._token;
  }

  getToken() {
    if (process.env.SIYUAN_TOKEN) return process.env.SIYUAN_TOKEN;
    if (!this._token && this.settings.tokenEnc) this._token = this._decrypt(this.settings.tokenEnc);
    return this._token || '';
  }

  setManualConnection({ baseUrl, token, workspace }) {
    this.settings.manualConnection = true;
    this.settings.baseUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    this.settings.workspace = String(workspace || '').trim();
    if (typeof token === 'string') this.setToken(token.trim());
    this.save();
  }

  clearManualConnection() {
    this.settings.manualConnection = false;
    this.settings.baseUrl = '';
    this.settings.workspace = '';
    this.settings.tokenEnc = '';
    this._token = '';
    this.save();
  }

  getStateDir() {
    return this.stateDir;
  }
}

module.exports = { ConfigStore, deepMerge };
