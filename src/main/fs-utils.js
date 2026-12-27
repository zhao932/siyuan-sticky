'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback = null) {
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const dir = path.dirname(file);
  ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  const text = JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    // Windows may briefly lock the target; retry once after removing it.
    try { fs.unlinkSync(file); } catch {}
    fs.renameSync(tmp, file);
  }
  return true;
}

function backupFile(file, suffix = '.bak') {
  try {
    if (!fs.existsSync(file)) return false;
    const stat = fs.statSync(file);
    if (!stat.size) return false;
    let target = file + suffix;
    if (fs.existsSync(target)) {
      const old = fs.statSync(target);
      if (old.size > 2 * 1024 * 1024) return false;
    }
    fs.copyFileSync(file, target);
    return true;
  } catch {
    return false;
  }
}

function sha1(value) {
  return crypto.createHash('sha1').update(String(value), 'utf8').digest('hex');
}

function formatTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nowIso() {
  return new Date().toISOString();
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sqlQuote(text) {
  return String(text).replace(/'/g, "''");
}

function parseSiYuanTime(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

module.exports = {
  ensureDir,
  readJson,
  writeJsonAtomic,
  backupFile,
  sha1,
  formatTime,
  nowIso,
  clamp,
  sleep,
  escapeRegExp,
  sqlQuote,
  parseSiYuanTime,
};
