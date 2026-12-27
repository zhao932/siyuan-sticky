'use strict';

const { spawn, execFile } = require('child_process');

class CliError extends Error {
  constructor(message, { code = -1, stderr = '' } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.stderr = stderr;
  }
}

class SiYuanCli {
  constructor({ workspace, kernelExe }) {
    this.workspace = workspace || '';
    this.kernelExe = kernelExe || '';
    this._guiCache = { at: 0, value: false };
    this._guiPromise = null;
  }

  get available() {
    return Boolean(this.workspace && this.kernelExe);
  }

  async guiRunning(force = false) {
    if (!force && Date.now() - this._guiCache.at < 10000) return this._guiCache.value;
    if (this._guiPromise) return this._guiPromise;
    this._guiPromise = new Promise((resolve) => {
      const script = [
        "$ErrorActionPreference='SilentlyContinue'",
        "$p=@(Get-CimInstance Win32_Process -Filter \"Name='SiYuan.exe'\" | Select-Object -ExpandProperty ExecutablePath)",
        "foreach($x in $p){ if($x -and $x -notmatch '\\\\resources\\\\kernel\\\\'){ Write-Output 'GUI' } }",
      ].join('; ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        timeout: 9000,
        maxBuffer: 1024 * 1024,
      }, (err, stdout) => {
        const value = /GUI/.test(String(stdout || ''));
        this._guiCache = { at: Date.now(), value };
        this._guiPromise = null;
        resolve(value);
      });
    });
    return this._guiPromise;
  }

  run(args, stdin = null, timeout = 45000) {
    return new Promise((resolve, reject) => {
      if (!this.available) {
        reject(new CliError('没有找到思源内核或工作空间'));
        return;
      }
      const fullArgs = ['-w', this.workspace, ...args];
      let child;
      try {
        child = spawn(this.kernelExe, fullArgs, {
          windowsHide: true,
          cwd: this.workspace,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(new CliError(err.message));
        return;
      }
      let stdout = '';
      let stderr = '';
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { child.kill(); } catch {}
        reject(new CliError('思源内核命令超时', { code: -2, stderr }));
      }, timeout);

      child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.on('error', (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new CliError(err.message));
      });
      child.on('close', (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (code === 0) resolve(stdout);
        else reject(new CliError((stderr || stdout || `退出码 ${code}`).trim().slice(0, 500), { code: code || -1, stderr }));
      });

      if (stdin !== null && stdin !== undefined) {
        try {
          child.stdin.write(stdin, 'utf8');
        } catch {}
      }
      try { child.stdin.end(); } catch {}
    });
  }

  async querySql(stmt) {
    const text = await this.run(['sql', stmt, '-f', 'json']);
    let trimmed = String(text || '').trim();
    const start = trimmed.search(/[\[{]/);
    if (start > 0) trimmed = trimmed.slice(start);
    if (!trimmed) return [];
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      throw new CliError('内核返回了无法解析的 SQL 结果', { stderr: trimmed.slice(0, 300) });
    }
  }

  async getKramdown(id) {
    return this.run(['block', 'kramdown', '--id', String(id)]);
  }

  async updateBlock(id, markdown) {
    return this.run(['block', 'update', '--id', String(id), '--file', '-'], String(markdown));
  }

  async insertBlock(parentId, previousId, markdown) {
    const args = ['block', 'insert', '--parent', String(parentId)];
    if (previousId) args.push('--previous', String(previousId));
    args.push('--file', '-');
    return this.run(args, String(markdown || ' '));
  }

  async appendBlock(parentId, markdown) {
    return this.run(['block', 'append', '--parent', String(parentId), '--file', '-'], String(markdown || ' '));
  }

  async deleteBlock(id) {
    return this.run(['block', 'delete', '--id', String(id)]);
  }

  async renameDoc(id, title) {
    return this.run(['document', 'rename', '--id', String(id), '--title', String(title)]);
  }
}

module.exports = { SiYuanCli, CliError };
