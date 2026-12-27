'use strict';

const { EventEmitter } = require('events');
const locator = require('./siyuan-locator');
const { SiYuanClient, SiYuanOfflineError } = require('./siyuan-client');
const { SiYuanCli } = require('./siyuan-cli');

class ConnectionManager extends EventEmitter {
  constructor({ config, appRoot, stateDir, logger }) {
    super();
    this.config = config;
    this.appRoot = appRoot;
    this.stateDir = stateDir;
    this.log = logger || (() => {});
    this.client = new SiYuanClient({});
    this.cli = null;
    this.credentials = null;
    this.notebooks = [];
    this.version = '';
    this.status = {
      state: 'checking',
      message: '正在连接思源…',
      workspace: '',
      baseUrl: '',
      port: 6806,
      token: false,
      version: '',
      lastOk: '',
      checkedAt: '',
      error: '',
      notebooks: [],
    };
    this._timer = null;
    this._probing = null;
    this._failStreak = 0;
    this._lastProbeError = '';
  }

  resolveCredentials() {
    const settings = this.config.get();
    const found = locator.resolve({
      appRoot: this.appRoot,
      stateDir: this.stateDir,
      configured: settings.workspace || '',
    });

    let baseUrl = found.baseUrl;
    let token = found.token;
    let workspace = found.workspace;

    if (settings.manualConnection && settings.baseUrl) {
      baseUrl = settings.baseUrl;
      token = this.config.getToken() || token;
      workspace = settings.workspace || workspace;
    } else if (!token) {
      token = this.config.getToken();
    }

    this.credentials = {
      baseUrl: baseUrl || 'http://127.0.0.1:6806',
      token: token || '',
      workspace: workspace || '',
      confPath: found.confPath || '',
      guiExe: found.guiExe || '',
      kernelExe: found.kernelExe || '',
      port: Number((baseUrl || '').match(/:(\d+)/)?.[1] || found.port || 6806),
      exists: found.exists,
    };
    this.client.configure({ baseUrl: this.credentials.baseUrl, token: this.credentials.token });
    this.cli = new SiYuanCli({
      workspace: this.credentials.workspace,
      kernelExe: this.credentials.kernelExe,
    });
    return this.credentials;
  }

  async probe({ quiet = false } = {}) {
    if (this._probing) return this._probing;
    this._probing = this._doProbe({ quiet }).finally(() => { this._probing = null; });
    return this._probing;
  }

  async _doProbe({ quiet }) {
    this.resolveCredentials();
    if (!quiet) {
      this.status = {
        ...this.status,
        state: 'checking',
        message: '正在连接思源…',
        workspace: this.credentials.workspace,
        baseUrl: this.credentials.baseUrl,
        port: this.credentials.port,
        token: Boolean(this.credentials.token),
      };
      this.emit('status', this.getStatus());
    }
    try {
      const version = await this.client.version();
      let notebooks = [];
      try { notebooks = await this.client.notebooks(); } catch {}
      this.version = typeof version === 'string' ? version : (version && version.version) || '';
      this.notebooks = notebooks;
      if (this._failStreak > 0) {
        this.log('probe recovered after ' + this._failStreak + ' failed attempt(s)');
      }
      this._failStreak = 0;
      this._lastProbeError = '';
      this.status = {
        state: 'online',
        message: '已连接思源',
        workspace: this.credentials.workspace,
        baseUrl: this.credentials.baseUrl,
        port: this.credentials.port,
        token: Boolean(this.credentials.token),
        version: this.version,
        lastOk: new Date().toISOString(),
        checkedAt: new Date().toISOString(),
        error: '',
        notebooks,
      };
      this.emit('status', this.getStatus());
      return this.status;
    } catch (err) {
      const offline = err instanceof SiYuanOfflineError || err.offline;
      this.status = {
        state: 'offline',
        message: offline ? '思源未启动或内核不可达' : (err.message || '连接失败'),
        workspace: this.credentials.workspace,
        baseUrl: this.credentials.baseUrl,
        port: this.credentials.port,
        token: Boolean(this.credentials.token),
        version: this.version,
        lastOk: this.status.lastOk || '',
        checkedAt: new Date().toISOString(),
        error: err.message || String(err),
        notebooks: this.notebooks,
      };
      this._failStreak = (this._failStreak || 0) + 1;
      const probeError = err.message || String(err);
      if (probeError !== this._lastProbeError) {
        this._lastProbeError = probeError;
        this.log('probe failed: ' + probeError);
      }
      this.emit('status', this.getStatus());
      return this.status;
    }
  }

  async refreshNotebooks() {
    try {
      this.notebooks = await this.client.notebooks();
      this.status.notebooks = this.notebooks;
      this.emit('status', this.getStatus());
      return this.notebooks;
    } catch {
      return this.notebooks;
    }
  }

  async cliRead(fn) {
    if (!this.cli || !this.cli.available) throw new SiYuanOfflineError('没有可用的离线内核');
    const gui = await this.cli.guiRunning();
    if (gui) throw new SiYuanOfflineError('思源 GUI 正在运行，离线桥已拒绝');
    try {
      const result = await fn(this.cli);
      this.status = {
        ...this.status,
        state: 'disk',
        message: '思源未启动 · 磁盘直读',
        lastOk: new Date().toISOString(),
        checkedAt: new Date().toISOString(),
      };
      this.emit('status', this.getStatus());
      return result;
    } catch (err) {
      this.log('cli read failed: ' + err.message);
      throw err;
    }
  }

  async cliWrite(fn) {
    if (!this.config.get().offlineWrite) {
      throw new SiYuanOfflineError('思源已关闭，设置里未允许离线写入');
    }
    if (!this.cli || !this.cli.available) throw new SiYuanOfflineError('没有可用的离线内核');
    const gui = await this.cli.guiRunning();
    if (gui) throw new SiYuanOfflineError('思源正在运行，请等待内核恢复');
    return fn(this.cli);
  }

  async canUseDisk() {
    if (!this.cli || !this.cli.available) return false;
    return !(await this.cli.guiRunning());
  }

  getStatus() {
    return {
      ...this.status,
      notebooks: this.status.notebooks || [],
    };
  }

  start() {
    this.stop();
    this._failStreak = 0;
    this._lastProbeError = '';
    this.probe({ quiet: false }).catch(() => {});
    const schedule = () => {
      this._timer = setTimeout(() => {
        const quiet = this.status.state === 'online';
        this.probe({ quiet }).catch(() => {});
        schedule();
      }, this._probeDelay());
      if (this._timer.unref) this._timer.unref();
    };
    schedule();
  }

  // 思源没开时逐步拉长探测间隔（30s -> 5min 封顶），恢复后立刻回到 30s。
  _probeDelay() {
    const base = 30000;
    if (this.status.state === 'online') return base;
    const streak = Math.max(0, this._failStreak || 0);
    return Math.min(base * Math.pow(2, streak), 300000);
  }

  stop() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
  }

  async reconnect() {
    await this.probe({ quiet: false });
    return this.getStatus();
  }

  getClient() {
    return this.client;
  }

  getCredentials() {
    return this.credentials || this.resolveCredentials();
  }

  getCli() {
    return this.cli;
  }

  findGuiExe() {
    return this.credentials && this.credentials.guiExe ? this.credentials.guiExe : locator.findGuiExe();
  }
}

module.exports = { ConnectionManager };
