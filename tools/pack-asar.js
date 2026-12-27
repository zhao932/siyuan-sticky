'use strict';
// Pack a source directory into an Electron app.asar (with integrity fields).
// Usage: node tools/pack-asar.js <srcDir> <out.asar>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BLOCK = 4 * 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function collect(dir, rel, out) {
  const names = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const abs = path.join(dir, name);
    const relPath = rel ? rel + '/' + name : name;
    const st = fs.statSync(abs);
    if (st.isDirectory()) collect(abs, relPath, out);
    else if (st.isFile()) out.push({ abs, rel: relPath, buf: fs.readFileSync(abs) });
  }
  return out;
}

function buildHeader(files) {
  const root = { files: {} };
  let offset = 0;
  for (const f of files) {
    f.offset = offset;
    offset += f.buf.length;
    const parts = f.rel.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!node.files[part]) node.files[part] = { files: {} };
      node = node.files[part];
    }
    const blocks = [];
    for (let i = 0; i < f.buf.length; i += BLOCK) blocks.push(sha256(f.buf.subarray(i, Math.min(i + BLOCK, f.buf.length))));
    node.files[parts[parts.length - 1]] = {
      size: f.buf.length,
      offset: String(f.offset),
      integrity: { algorithm: 'SHA256', hash: sha256(f.buf), blockSize: BLOCK, blocks },
    };
  }
  return root;
}

function pack(srcDir, outAsar) {
  const files = collect(srcDir, '', []);
  const header = buildHeader(files);
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const padded = Math.ceil(json.length / 4) * 4;
  const headerBuf = Buffer.alloc(8 + padded);
  headerBuf.writeUInt32LE(4 + padded, 0);
  headerBuf.writeUInt32LE(json.length, 4);
  json.copy(headerBuf, 8);
  const sizeBuf = Buffer.alloc(8);
  sizeBuf.writeUInt32LE(4, 0);
  sizeBuf.writeUInt32LE(headerBuf.length, 4);
  fs.mkdirSync(path.dirname(outAsar), { recursive: true });
  const fd = fs.openSync(outAsar, 'w');
  fs.writeSync(fd, sizeBuf);
  fs.writeSync(fd, headerBuf);
  for (const f of files) fs.writeSync(fd, f.buf);
  fs.closeSync(fd);
  return { files: files.length, size: fs.statSync(outAsar).size };
}

if (require.main === module) {
  const [srcDir, outAsar] = process.argv.slice(2);
  if (!srcDir || !outAsar) {
    console.error('usage: node pack-asar.js <srcDir> <out.asar>');
    process.exit(2);
  }
  console.log(JSON.stringify(pack(srcDir, outAsar)));
}
module.exports = { pack };
