'use strict';

const { sqlQuote, parseSiYuanTime } = require('./fs-utils');

function pad(n) {
  return String(n).padStart(2, '0');
}

function dateVariants(date = new Date()) {
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return [`${m}.${d}`, `${pad(m)}.${pad(d)}`, `${m}.${pad(d)}`, `${pad(m)}.${d}`];
}

function extractDocDate(content, prefix) {
  let text = String(content || '').trim();
  if (prefix) {
    const idx = text.indexOf(prefix);
    if (idx >= 0) text = text.slice(idx + prefix.length);
  }
  text = text.replace(/^[\s·:：\-—_]+/, '');
  const m = text.match(/(\d{1,2})\s*[.\-/月]\s*(\d{1,2})\s*日?/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return {
    month,
    day,
    paddedMonth: month < 10,
    paddedDay: day < 10,
    raw: m[0],
  };
}

function monthDayNumber(month, day) {
  return month * 100 + day;
}

function parseRangeInPath(hpath) {
  const text = String(hpath || '');
  const m = text.match(/(第[一二三四五六七八九十百\d]+周)[^0-9]*(\d{1,2})[.\-/](\d{1,2})\s*[-–—~～至]\s*(\d{1,2})[.\-/](\d{1,2})/);
  if (!m) return null;
  return {
    weekName: m[1],
    startMonth: Number(m[2]),
    startDay: Number(m[3]),
    endMonth: Number(m[4]),
    endDay: Number(m[5]),
    label: `${m[1]} · ${m[2]}.${m[3]}–${m[4]}.${m[5]}`,
  };
}

function rangeContains(range, month, day) {
  if (!range) return false;
  const target = monthDayNumber(month, day);
  const start = monthDayNumber(range.startMonth, range.startDay);
  const end = monthDayNumber(range.endMonth, range.endDay);
  if (start <= end) return target >= start && target <= end;
  return target >= start || target <= end;
}

function weekdayCN(date) {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
}

function formatDateLabel(date) {
  return `${date.getMonth() + 1}月${date.getDate()}日 ${weekdayCN(date)}`;
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function iconFromIal(ial) {
  const m = String(ial || '').match(/icon="([0-9a-fA-F]+)"/);
  if (!m) return '';
  try { return String.fromCodePoint(parseInt(m[1], 16)); } catch { return ''; }
}

function docFromRow(row, settings) {
  const content = row.content || '';
  const parsed = extractDocDate(content, settings.todayPrefix || '日工作记录');
  const updated = parseSiYuanTime(row.updated) || parseSiYuanTime(row.created) || new Date();
  const date = new Date(updated.getTime());
  if (parsed) {
    date.setMonth(parsed.month - 1, parsed.day);
  }
  return {
    id: row.id,
    title: content,
    hpath: row.hpath || '',
    notebook: row.box || '',
    updated: row.updated || '',
    created: row.created || '',
    tags: String(row.tag || '').split(',').map((s) => s.trim()).filter(Boolean),
    icon: iconFromIal(row.ial),
    date,
    parsedDate: parsed,
    week: parseRangeInPath(row.hpath),
  };
}

async function findTodayDoc(client, settings) {
  const prefix = settings.todayPrefix || '日工作记录';
  const sql = `SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' AND content LIKE '%${sqlQuote(prefix)}%' ORDER BY updated DESC LIMIT 300`;
  const rows = await client.querySql(sql);
  const now = settings.now instanceof Date ? settings.now : new Date();
  const all = (rows || []).map((row) => docFromRow(row, settings));
  const todayMatches = all.filter((doc) => {
    const p = doc.parsedDate;
    return p && p.month === now.getMonth() + 1 && p.day === now.getDate();
  });

  let chosen = null;
  let isToday = false;
  if (todayMatches.length) {
    todayMatches.sort((a, b) => {
      const aw = rangeContains(a.week, now.getMonth() + 1, now.getDate()) ? 1 : 0;
      const bw = rangeContains(b.week, now.getMonth() + 1, now.getDate()) ? 1 : 0;
      if (aw !== bw) return bw - aw;
      const ap = a.parsedDate.paddedMonth || a.parsedDate.paddedDay ? 1 : 0;
      const bp = b.parsedDate.paddedMonth || b.parsedDate.paddedDay ? 1 : 0;
      if (ap !== bp) return ap - bp;
      return String(b.updated).localeCompare(String(a.updated));
    });
    chosen = todayMatches[0];
    isToday = true;
  } else if (all.length) {
    const dated = all.filter((doc) => doc.parsedDate);
    if (dated.length) {
      dated.sort((a, b) => {
        const ta = a.date ? a.date.getTime() : 0;
        const tb = b.date ? b.date.getTime() : 0;
        if (ta !== tb) return tb - ta;
        return String(b.updated).localeCompare(String(a.updated));
      });
      chosen = dated[0];
    } else {
      chosen = all[0];
    }
    isToday = false;
  }

  if (!chosen) {
    return {
      doc: null,
      isToday: false,
      date: now,
      dateLabel: formatDateLabel(now),
      weekLabel: '',
      reason: 'none',
      variants: dateVariants(now),
    };
  }

  let dateLabel;
  if (isToday) dateLabel = formatDateLabel(now);
  else if (chosen.parsedDate) {
    const d = new Date(now.getFullYear(), chosen.parsedDate.month - 1, chosen.parsedDate.day);
    dateLabel = formatDateLabel(d);
  } else dateLabel = formatDateLabel(chosen.date);

  return {
    doc: chosen,
    isToday,
    date: now,
    dateLabel,
    weekLabel: chosen.week ? chosen.week.label : '',
    reason: isToday ? 'today' : 'latest',
    variants: dateVariants(now),
  };
}


function naturalWeekRange(now = new Date()) {
  const weekday = now.getDay();
  const offset = weekday === 0 ? -6 : 1 - weekday;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return {
    startMonth: start.getMonth() + 1,
    startDay: start.getDate(),
    endMonth: end.getMonth() + 1,
    endDay: end.getDate(),
  };
}

async function findWeekDocs(client, settings, { now = new Date(), range = null } = {}) {
  const prefix = settings.todayPrefix || '日工作记录';
  const sql = `SELECT id, content, hpath, box, updated, created, tag, ial FROM blocks WHERE type='d' AND content LIKE '%${sqlQuote(prefix)}%' ORDER BY updated DESC LIMIT 300`;
  const rows = await client.querySql(sql);
  const all = (rows || []).map((row) => docFromRow(row, settings));
  const weekRange = range || naturalWeekRange(now);
  const anchor = new Date(now.getFullYear(), weekRange.startMonth - 1, weekRange.startDay);
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const date = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + i);
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const matches = all.filter((doc) => doc.parsedDate && doc.parsedDate.month === month && doc.parsedDate.day === day);
    matches.sort((a, b) => {
      const aw = rangeContains(a.week, month, day) ? 1 : 0;
      const bw = rangeContains(b.week, month, day) ? 1 : 0;
      if (aw !== bw) return bw - aw;
      const ap = a.parsedDate.paddedMonth || a.parsedDate.paddedDay ? 1 : 0;
      const bp = b.parsedDate.paddedMonth || b.parsedDate.paddedDay ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return String(b.updated).localeCompare(String(a.updated));
    });
    const doc = matches[0] || null;
    days.push({
      month,
      day,
      date: date.toISOString(),
      label: formatDateLabel(date),
      weekday: weekdayCN(date),
      isToday: month === now.getMonth() + 1 && day === now.getDate(),
      doc: doc ? {
        id: doc.id,
        title: doc.title,
        hpath: doc.hpath,
        notebook: doc.notebook,
        updated: doc.updated,
        created: doc.created,
        tags: doc.tags,
        icon: doc.icon,
      } : null,
    });
  }
  return {
    weekName: (range && range.weekName) || '本周',
    label: range ? range.label : `本周 · ${weekRange.startMonth}.${weekRange.startDay}–${weekRange.endMonth}.${weekRange.endDay}`,
    startMonth: weekRange.startMonth,
    startDay: weekRange.startDay,
    endMonth: weekRange.endMonth,
    endDay: weekRange.endDay,
    days,
  };
}

module.exports = {
  dateVariants,
  naturalWeekRange,
  findWeekDocs,
  extractDocDate,
  parseRangeInPath,
  rangeContains,
  formatDateLabel,
  weekdayCN,
  localDateKey,
  findTodayDoc,
  docFromRow,
  iconFromIal,
};
