'use strict';

export function emojiInText(text) {
  const match = String(text || '').match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  return match ? match[0] : '';
}

export function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  try {
    const u = new URL(url, 'https://local.invalid');
    if (['http:', 'https:', 'mailto:', 'siyuan:'].includes(u.protocol)) return url;
  } catch {}
  return '#';
}

export function renderInline(text) {
  let src = String(text == null ? '' : text);
  src = src.replace(/\{:\s*[^}]*\}/g, '');
  const slots = [];
  const keep = (html) => {
    const token = `\u0000${slots.length}\u0000`;
    slots.push(html);
    return token;
  };

  src = src.replace(/`([^`]+)`/g, (_m, code) => keep(`<code>${escapeHtml(code)}</code>`));
  src = escapeHtml(src);

  // images become a quiet placeholder; remote embedding needs SiYuan auth
  src = src.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt) => keep(`<span class="inline-image" title="${escapeHtml(alt || '图片')}">🖼 ${escapeHtml(alt || '图片')}</span>`));
  src = src.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, url) => {
    const href = safeUrl(url);
    return keep(`<a href="${escapeHtml(href)}" class="inline-link" data-href="${escapeHtml(href)}">${escapeHtml(label)}</a>`);
  });

  src = src.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  src = src.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  src = src.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  src = src.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  src = src.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  src = src.replace(/(^|\s)#([^#\s][^#]*)#/g, '$1<span class="inline-tag">#$2#</span>');
  src = src.replace(/\$([^$\n]+)\$/g, '<span class="inline-math">$1</span>');

  src = src.replace(/\u0000(\d+)\u0000/g, (_m, i) => slots[Number(i)] || '');
  return src;
}

export function plainText(text) {
  return String(text == null ? '' : text)
    .replace(/^\s*>\s?/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`=^]/g, '')
    .replace(/\{:\s*[^}]*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSiYuanTime(value) {
  const m = String(value || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseIso(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function timeAgo(value) {
  const d = typeof value === 'string' && /^\d{14}$/.test(value) ? parseSiYuanTime(value) : parseIso(value);
  if (!d) return '';
  const diff = Date.now() - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function shortDate(value) {
  const d = typeof value === 'string' && /^\d{14}$/.test(value) ? parseSiYuanTime(value) : parseIso(value);
  if (!d) return '';
  return `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`;
}

export function fullDate(value) {
  const d = typeof value === 'string' && /^\d{14}$/.test(value) ? parseSiYuanTime(value) : parseIso(value);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function debounce(fn, ms = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function themeClass(theme) {
  return theme === 'dark' ? 'dark' : 'light';
}

export function progressLabel(progress) {
  const total = Number(progress && progress.total) || 0;
  const done = Number(progress && progress.done) || 0;
  if (!total) return '';
  return `${done}/${total}`;
}
