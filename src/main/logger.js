'use strict';

const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./fs-utils');

function createLogger(stateDir) {
  const dir = ensureDir(path.join(stateDir, 'logs'));
  const file = path.join(dir, 'main.log');
  let stream = null;
  try { stream = fs.createWriteStream(file, { flags: 'a' }); } catch {}

  function write(level, args) {
    const line = `[${new Date().toISOString()}] [${level}] ` + args.map((a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch { return String(a); }
      }
      return String(a);
    }).join(' ');
    try { stream && stream.write(line + '\n'); } catch {}
    if (process.env.STICKY_DEBUG || level === 'ERROR') {
      // eslint-disable-next-line no-console
      console[level === 'ERROR' ? 'error' : 'log'](line);
    }
    try {
      const stat = fs.statSync(file);
      if (stat.size > 2 * 1024 * 1024) {
        stream && stream.end();
        fs.renameSync(file, path.join(dir, 'main.old.log'));
        stream = fs.createWriteStream(file, { flags: 'a' });
      }
    } catch {}
  }

  const log = (...args) => write('INFO', args);
  log.warn = (...args) => write('WARN', args);
  log.error = (...args) => write('ERROR', args);
  log.file = file;
  log.dir = dir;
  return log;
}

module.exports = { createLogger };
