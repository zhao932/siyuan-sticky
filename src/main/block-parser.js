'use strict';

const { sha1 } = require('./fs-utils');

const IAL_RE = /^\{:\s*([^}]*)\}\s*$/;
const ATTR_RE = /([A-Za-z_][\w:-]*)="([^"]*)"/g;
const ITEM_RE = /^([ \t]*)([-*+]|\d+[.)])(?=\s|$)(?:[ \t]+(\{:[^}]*\}))?[ \t]*(?:\[([ xX])\][ \t]*)?(.*)$/;

function normalize(text) {
  return String(text || '').replace(/\r\n?/g, '\n');
}

function parseAttrs(body) {
  const attrs = {};
  let m;
  while ((m = ATTR_RE.exec(body))) attrs[m[1]] = m[2];
  return attrs;
}

function stripIalLines(text) {
  return normalize(text)
    .split('\n')
    .filter((line) => !IAL_RE.test(line))
    .join('\n');
}

function stripAllIal(text) {
  return normalize(text)
    .split('\n')
    .filter((line) => !IAL_RE.test(line))
    .join('\n')
    .replace(/\{:\s*[^}]*\}/g, '');
}

function semanticRaw(text) {
  return stripAllIal(text)
    .replace(/\[X\]/g, '[x]')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

function semanticHash(text) {
  return sha1(semanticRaw(text));
}

function splitTopBlocks(kramdown) {
  const lines = normalize(kramdown).split('\n');
  const blocks = [];
  let buf = [];
  const flush = (ialLine) => {
    const content = buf.join('\n').replace(/^\n+|\n+$/g, '');
    const attrs = parseAttrs((ialLine || '').replace(/^\{:\s*|\}\s*$/g, ''));
    if (attrs.type === 'doc') {
      buf = [];
      return;
    }
    if (!content && !attrs.id) {
      buf = [];
      return;
    }
    blocks.push({
      id: attrs.id || '',
      attrs,
      content,
      raw: content ? `${content}\n${ialLine}` : ialLine,
    });
    buf = [];
  };
  for (const line of lines) {
    if (IAL_RE.test(line) && !/^[ \t]/.test(line)) {
      flush(line);
    } else {
      buf.push(line);
    }
  }
  if (buf.join('').trim()) {
    const content = buf.join('\n').replace(/^\n+|\n+$/g, '');
    if (content) {
      blocks.push({ id: '', attrs: {}, content, raw: content });
    }
  }
  return blocks;
}

function matchItemLine(line) {
  const m = ITEM_RE.exec(line);
  if (!m) return null;
  const indentText = m[1].replace(/\t/g, '    ');
  const attrs = m[3] ? parseAttrs(m[3].replace(/^\{:\s*|\}\s*$/g, '')) : {};
  return {
    indent: indentText.length,
    indentText: m[1],
    marker: m[2],
    ial: m[3] || '',
    id: attrs.id || '',
    updated: attrs.updated || '',
    checked: m[4] === 'x' || m[4] === 'X',
    task: m[4] !== undefined,
    text: m[5] || '',
  };
}

function parseList(raw) {
  const lines = normalize(raw).split('\n');
  const containerLine = lines.length && IAL_RE.test(lines[lines.length - 1]) && !/^[ \t]/.test(lines[lines.length - 1])
    ? lines[lines.length - 1]
    : '';
  const bodyLines = containerLine ? lines.slice(0, -1) : lines;
  const flat = [];
  const rootItems = [];
  const stack = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const info = matchItemLine(line);
    if (info) {
      const item = {
        id: info.id,
        text: info.text,
        checked: info.checked,
        task: info.task,
        depth: 0,
        indent: info.indent,
        marker: info.marker,
        start: i,
        end: i,
        raw: '',
        children: [],
        sub: [],
      };
      while (stack.length && stack[stack.length - 1].indent >= info.indent) stack.pop();
      if (stack.length) {
        stack[stack.length - 1].item.children.push(item);
        item.depth = stack[stack.length - 1].item.depth + 1;
      } else {
        rootItems.push(item);
        item.depth = 0;
      }
      stack.push({ indent: info.indent, item });
      flat.push(item);
    }
  }

  for (let i = 0; i < flat.length; i++) {
    const item = flat[i];
    let end = bodyLines.length - 1;
    for (let j = i + 1; j < flat.length; j++) {
      if (flat[j].indent <= item.indent) { end = flat[j].start - 1; break; }
    }
    item.end = end;
    item.raw = bodyLines.slice(item.start, end + 1).join('\n');
    item.hash = semanticHash(item.raw);
    item.updated = (itemFirstLine(item.raw).info || {}).updated || '';
    for (let k = item.start + 1; k <= end; k++) {
      const line = bodyLines[k];
      if (matchItemLine(line)) continue;
      if (IAL_RE.test(line.trim())) continue;
      if (!line.trim()) continue;
      const indent = (line.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '    ').length;
      if (indent > item.indent) item.sub.push(line.trim());
    }
  }

  const containerAttrs = containerLine ? parseAttrs(containerLine.replace(/^\{:\s*|\}\s*$/g, '')) : {};
  const allItems = [];
  const walk = (items) => {
    for (const item of items) {
      allItems.push(item);
      walk(item.children);
    }
  };
  walk(rootItems);
  const taskCount = allItems.filter((item) => item.task).length;
  const doneCount = allItems.filter((item) => item.task && item.checked).length;

  return {
    id: containerAttrs.id || '',
    updated: containerAttrs.updated || '',
    raw: normalize(raw),
    items: rootItems,
    allItems,
    taskCount,
    doneCount,
    task: taskCount > 0,
  };
}

function headingLevel(markdown) {
  const m = normalize(markdown).match(/^(#{1,6})\s/);
  return m ? m[1].length : 0;
}

function inferType(markdown) {
  const text = normalize(markdown).trimStart();
  if (!text) return 'p';
  if (/^#{1,6}\s/.test(text)) return 'h';
  if (/^>\s?/.test(text)) return 'b';
  if (/^```/.test(text)) return 'c';
  if (/^\|/.test(text)) return 't';
  if (/^---+$/.test(text)) return 'hr';
  if (/^\$\$/.test(text)) return 'm';
  if (matchItemLine(text.split('\n')[0])) return 'l';
  return 'p';
}

function stripInlineMarkdown(text) {
  return String(text || '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`=^]/g, '')
    .replace(/\{:\s*[^}]*\}/g, '')
    .replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanBlockMarkdown(type, content) {
  let text = normalize(content);
  if (type === 'b' || type === 's') {
    text = text
      .split('\n')
      .filter((line) => !/^\s*(?:>\s*)?\{:\s*[^}]*\}\s*$/.test(line))
      .join('\n');
    if (type === 'b') {
      text = text.split('\n').filter((line) => !/^>\s*$/.test(line)).join('\n');
    }
  }
  return text.replace(/\n{3,}/g, '\n\n').trimEnd();
}

function snippetOf(blocks, max = 86) {
  const candidates = [];
  for (const block of blocks) {
    if (block.type === 'l') {
      for (const item of block.list ? flattenItems(block.list.items) : []) {
        const text = stripInlineMarkdown(item.text);
        if (text) candidates.push({ text, weight: 0 });
      }
    } else if (block.type === 'p') {
      const text = stripInlineMarkdown(block.markdown);
      if (text) candidates.push({ text, weight: 1 });
    } else if (block.type === 'b' || block.type === 'h') {
      const text = stripInlineMarkdown(block.markdown);
      if (text) candidates.push({ text, weight: 2 });
    }
  }
  candidates.sort((a, b) => a.weight - b.weight);
  const first = candidates.find((c) => c.text.length > 1);
  return first ? first.text.slice(0, max) : '';
}

function flattenItems(items) {
  const out = [];
  const walk = (list) => {
    for (const item of list || []) {
      out.push(item);
      walk(item.children);
    }
  };
  walk(items);
  return out;
}

function countProgress(blocks) {
  let done = 0;
  let total = 0;
  for (const block of blocks) {
    if (block.type !== 'l' || !block.list) continue;
    for (const item of flattenItems(block.list.items)) {
      if (!item.task) continue;
      total += 1;
      if (item.checked) done += 1;
    }
  }
  return { done, total };
}

function parseDoc(kramdown, children = []) {
  const split = splitTopBlocks(kramdown);
  const byId = new Map(split.filter((b) => b.id).map((b) => [b.id, b]));
  const childList = Array.isArray(children) ? children : [];
  const blocks = [];

  const add = (rawBlock, child) => {
    const raw = rawBlock.raw;
    const content = rawBlock.content;
    const type = (child && child.type) || inferType(content);
    const display = cleanBlockMarkdown(type, content);
    const block = {
      id: rawBlock.id || (child && child.id) || '',
      type,
      markdown: display,
      rawMarkdown: content,
      raw,
      updated: rawBlock.attrs.updated || '',
      hash: semanticHash(raw),
      attrs: rawBlock.attrs,
      list: null,
      headingLevel: 0,
      plain: stripInlineMarkdown(display).slice(0, 200),
    };
    if (type === 'h') block.headingLevel = headingLevel(content);
    if (type === 'l') {
      block.list = parseList(raw);
      block.plain = block.list.items.length ? stripInlineMarkdown(block.list.items[0].text).slice(0, 200) : '';
    }
    blocks.push(block);
  };

  if (childList.length) {
    for (const child of childList) {
      const rawBlock = byId.get(child.id);
      if (rawBlock) add(rawBlock, child);
    }
    // Fallback: blocks the child list did not mention (e.g. brand-new empty doc).
    for (const rawBlock of split) {
      if (!rawBlock.id || blocks.some((b) => b.id === rawBlock.id)) continue;
      if (rawBlock.attrs.type === 'doc') continue;
      add(rawBlock, null);
    }
  } else {
    for (const rawBlock of split) add(rawBlock, null);
  }

  return blocks;
}

function itemFirstLine(raw) {
  const lines = normalize(raw).split('\n');
  const info = matchItemLine(lines[0] || '');
  return { lines, info };
}

function editItemRaw(raw, { text, checked } = {}) {
  const { lines, info } = itemFirstLine(raw);
  if (!info) throw new Error('这不是一个列表项');
  let body = info.text;
  if (typeof text === 'string') body = String(text).replace(/\r?\n/g, ' ').trim();
  let task = info.task;
  let isChecked = info.checked;
  if (typeof checked === 'boolean' && task) isChecked = checked;
  const prefix = `${info.indentText}${info.marker} ${info.ial ? info.ial : ''}`;
  const taskText = task ? `[${isChecked ? 'x' : ' '}] ` : '';
  lines[0] = `${prefix}${taskText}${body}`;
  return lines.join('\n');
}

function makeItemMarkdown(text, checked = false) {
  return `- [${checked ? 'x' : ' '}] ${String(text || '').replace(/\r?\n/g, ' ')}`;
}

function taskSummary(blocks) {
  const items = [];
  for (const block of blocks) {
    if (block.type !== 'l' || !block.list) continue;
    for (const item of flattenItems(block.list.items)) {
      if (item.task) items.push(item);
    }
  }
  return items;
}

module.exports = {
  IAL_RE,
  normalize,
  parseAttrs,
  stripIalLines,
  stripAllIal,
  semanticRaw,
  semanticHash,
  splitTopBlocks,
  matchItemLine,
  parseList,
  parseDoc,
  itemFirstLine,
  editItemRaw,
  makeItemMarkdown,
  inferType,
  headingLevel,
  stripInlineMarkdown,
  snippetOf,
  flattenItems,
  countProgress,
  taskSummary,
};
