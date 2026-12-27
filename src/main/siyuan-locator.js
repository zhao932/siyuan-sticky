'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

function firstExisting(paths) {
  for (const p of paths) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return '';
}

function readTextLines(file) {
  try {
    return fs.readFileSync(file, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function isWorkspace(dir) {
  if (!dir) return false;
  try {
    return fs.existsSync(path.join(dir, 'conf', 'conf.json'));
  } catch {
    return false;
  }
}

function readConf(workspace) {
  const confPath = path.join(workspace, 'conf', 'conf.json');
  let conf = {};
  try {
    conf = JSON.parse(fs.readFileSync(confPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { workspace, confPath, token: '', port: 6806, exists: false };
  }
  const api = conf.api || {};
  const token = typeof api.token === 'string' ? api.token : '';
  const portNum = Number(api.port || api.portNum || 6806);
  const port = Number.isFinite(portNum) && portNum > 0 && portNum < 65536 ? portNum : 6806;
  return { workspace, confPath, token, port, exists: true };
}

function findWorkspace({ appRoot, stateDir, configured } = {}) {
  const candidates = [];

  if (process.env.SIYUAN_WORKSPACE) candidates.push(process.env.SIYUAN_WORKSPACE);
  if (configured) candidates.push(configured);

  const txtFiles = [
    appRoot && path.join(appRoot, 'workspace.txt'),
    stateDir && path.join(stateDir, 'workspace.txt'),
  ].filter(Boolean);
  for (const file of txtFiles) {
    for (const line of readTextLines(file)) {
      candidates.push(line.replace(/^"|"$/g, ''));
    }
  }

  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  candidates.push(
    path.join(home, 'SiYuan'),
    path.join(home, 'Documents', 'SiYuan'),
    path.join(home, 'Desktop', 'SiYuan'),
    path.join(home, 'OneDrive', 'SiYuan'),
    path.join(home, 'OneDrive', '文档', 'SiYuan'),
    path.join(home, '文档', 'SiYuan'),
    path.join(local, 'SiYuan'),
    path.join(roaming, 'SiYuan'),
    'D:\\SiYuan',
    'E:\\SiYuan',
    'F:\\SiYuan',
    'D:\\siyuan',
    'E:\\siyuan',
    'D:\\SiYuanData',
    'E:\\SiYuanData',
    'D:\\Program Files\\SiYuan',
    path.join(programFiles, 'SiYuan'),
    path.join(programFilesX86, 'SiYuan'),
  );

  const seen = new Set();
  for (const raw of candidates) {
    if (!raw) continue;
    let dir = raw;
    try { dir = path.resolve(dir); } catch {}
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isWorkspace(dir)) return readConf(dir);
  }

  // Shallow scan of fixed drives (max depth 2) as a last resort.
  const roots = ['C:\\', 'D:\\', 'E:\\', 'F:\\'];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const names = ['SiYuan', 'siyuan', 'SiYuanData', '思源', '思源笔记'];
    for (const name of names) {
      const dir = path.join(root, name);
      if (isWorkspace(dir)) return readConf(dir);
    }
  }

  return {
    workspace: configured || '',
    confPath: configured ? path.join(configured, 'conf', 'conf.json') : '',
    token: '',
    port: 6806,
    exists: false,
  };
}

function findGuiExe() {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const candidates = [
    process.env.SIYUAN_GUI,
    path.join(local, 'Programs', 'SiYuan', 'SiYuan.exe'),
    path.join(local, 'Programs', 'siyuan', 'SiYuan.exe'),
    path.join(programFiles, 'SiYuan', 'SiYuan.exe'),
    path.join(programFilesX86, 'SiYuan', 'SiYuan.exe'),
    'D:\\Program Files\\SiYuan\\SiYuan.exe',
    'E:\\Program Files\\SiYuan\\SiYuan.exe',
    'D:\\SiYuan\\SiYuan.exe',
    'E:\\SiYuan\\SiYuan.exe',
  ];
  return firstExisting(candidates);
}

function findKernelExe(guiExe) {
  const candidates = [];
  if (process.env.SIYUAN_KERNEL) candidates.push(process.env.SIYUAN_KERNEL);
  if (guiExe) {
    candidates.push(path.join(path.dirname(guiExe), 'resources', 'kernel', 'siyuan.exe'));
  }
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  candidates.push(
    path.join(local, 'Programs', 'SiYuan', 'resources', 'kernel', 'siyuan.exe'),
    path.join(local, 'Programs', 'siyuan', 'resources', 'kernel', 'siyuan.exe'),
  );
  return firstExisting(candidates);
}

function findKernelOnPath() {
  const pathVar = process.env.PATH || '';
  for (const dir of pathVar.split(';')) {
    if (!dir) continue;
    const candidate = path.join(dir, 'siyuan.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function resolve({ appRoot, stateDir, configured } = {}) {
  const ws = findWorkspace({ appRoot, stateDir, configured });
  const guiExe = findGuiExe();
  const kernelExe = findKernelExe(guiExe) || findKernelOnPath();
  return {
    workspace: ws.workspace,
    confPath: ws.confPath,
    token: ws.token,
    port: ws.port,
    exists: ws.exists,
    guiExe,
    kernelExe,
    baseUrl: `http://127.0.0.1:${ws.port}`,
  };
}

module.exports = {
  resolve,
  readConf,
  isWorkspace,
  findGuiExe,
  findKernelExe,
};
