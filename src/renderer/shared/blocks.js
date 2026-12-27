'use strict';

import { renderInline, escapeHtml } from './format.js';
import { svg } from './icons.js';

function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

function parseTableSource(markdown) {
  const lines = String(markdown || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const rows = [];
  for (const line of lines) {
    if (!/^\|/.test(line)) continue;
    if (/^\|?[\s:|-]+\|?$/.test(line)) continue;
    const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    rows.push(cells);
  }
  return rows.length ? rows : null;
}

export class BlockView {
  constructor(container, options = {}) {
    this.container = container;
    this.options = options;
    this.blocks = [];
    this.editing = null;
    this.readOnly = Boolean(options.readOnly);
    this._boundClick = this._onClick.bind(this);
    this._boundKey = this._onKeyDown.bind(this);
    this.container.addEventListener('click', this._boundClick);
    this.container.addEventListener('keydown', this._boundKey);
  }

  destroy() {
    this.container.removeEventListener('click', this._boundClick);
    this.container.removeEventListener('keydown', this._boundKey);
  }

  isEditing() {
    return Boolean(this.editing);
  }

  cancelEdit({ rerender = true } = {}) {
    if (!this.editing) return;
    this.editing = null;
    if (rerender) this.render(this.blocks);
  }

  setReadOnly(value) {
    const next = Boolean(value);
    if (this.readOnly === next) return;
    this.readOnly = next;
    this.render(this.blocks);
  }

  setBlocks(blocks, { force = false } = {}) {
    if (this.editing && !force) return false;
    this.blocks = Array.isArray(blocks) ? blocks : [];
    this.render(this.blocks);
    return true;
  }

  render(blocks = this.blocks) {
    this.blocks = Array.isArray(blocks) ? blocks : [];
    this.editing = null;
    this.container.innerHTML = '';
    if (!this.blocks.length) {
      this.container.appendChild(el('div', 'blocks-empty', this.readOnly ? '这篇文档还没有内容' : '还没有内容，点下方的「＋」开始写'));
      return;
    }
    for (const block of this.blocks) {
      this.container.appendChild(this._renderBlock(block));
    }
  }

  _renderBlock(block) {
    const wrap = el('div', `block block-${block.type}`);
    wrap.dataset.blockId = block.id || '';
    wrap.dataset.blockType = block.type || 'p';
    if (block.type === 'l') {
      wrap.appendChild(this._renderList(block));
    } else {
      const content = el('div', 'block-main');
      content.appendChild(this._renderBlockContent(block));
      content.addEventListener('click', (event) => {
        if (this.readOnly) return;
        if (event.target.closest('a')) return;
        if (event.target.closest('.block-tools')) return;
        this._beginEdit({ kind: 'block', block, host: content });
      });
      wrap.appendChild(content);
    }
    if (!this.readOnly) wrap.appendChild(this._blockTools(block));
    return wrap;
  }

  _renderBlockContent(block) {
    const type = block.type || 'p';
    const md = block.markdown || '';
    if (type === 'h') {
      const level = Math.min(6, Math.max(1, block.headingLevel || 1));
      const h = el(`h${level}`, 'block-heading');
      h.innerHTML = renderInline(md.replace(/^#{1,6}\s+/, ''));
      return h;
    }
    if (type === 'b') {
      const quote = el('blockquote', 'block-quote');
      const lines = md.split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        const p = el('p');
        p.innerHTML = renderInline(line.replace(/^>\s?/, ''));
        quote.appendChild(p);
      }
      return quote;
    }
    if (type === 'c') {
      const pre = el('pre', 'block-code');
      const m = md.match(/^```([^\n]*)\n([\s\S]*?)\n?```$/);
      const lang = m ? m[1].trim() : '';
      const code = m ? m[2] : md;
      pre.innerHTML = `<div class="code-lang">${escapeHtml(lang || 'code')}</div><code>${escapeHtml(code)}</code>`;
      return pre;
    }
    if (type === 't') {
      const rows = parseTableSource(md);
      if (!rows) {
        const p = el('p', 'block-para');
        p.innerHTML = renderInline(md);
        return p;
      }
      const table = el('table', 'block-table');
      const thead = el('thead');
      const trh = el('tr');
      for (const cell of rows[0]) {
        const th = el('th');
        th.innerHTML = renderInline(cell);
        trh.appendChild(th);
      }
      thead.appendChild(trh);
      table.appendChild(thead);
      const tbody = el('tbody');
      for (const row of rows.slice(1)) {
        const tr = el('tr');
        for (const cell of row) {
          const td = el('td');
          td.innerHTML = renderInline(cell);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }
    if (type === 'hr') return el('hr', 'block-hr');
    if (type === 'm') {
      const div = el('div', 'block-math');
      div.textContent = md;
      return div;
    }
    if (type === 's') {
      const div = el('div', 'block-super');
      div.innerHTML = renderInline(md);
      return div;
    }
    const p = el('p', 'block-para');
    if (!md.trim()) {
      p.classList.add('block-empty', 'block-blank');
      p.innerHTML = '<br>';
    } else {
      p.innerHTML = renderInline(md).replace(/\n/g, '<br>');
    }
    return p;
  }

  _renderList(block) {
    const wrap = el('div', 'list-block');
    const list = block.list || { items: [] };
    if (!list.items || !list.items.length) {
      wrap.innerHTML = '<div class="blocks-empty">空列表</div>';
      return wrap;
    }
    const renderItems = (items, depth = 0) => {
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const itemBox = el('div', 'list-item');
        itemBox.dataset.itemId = item.id || '';
        itemBox.dataset.depth = String(depth);
        const main = el('div', 'list-item-main');
        if (item.task) {
          const btn = el('button', 'task-box' + (item.checked ? ' checked' : ''));
          btn.type = 'button';
          btn.dataset.action = 'toggle';
          btn.dataset.itemId = item.id || '';
          btn.setAttribute('aria-label', item.checked ? '取消勾选' : '勾选');
          btn.setAttribute('aria-pressed', item.checked ? 'true' : 'false');
          btn.innerHTML = item.checked ? svg('check', 13) : '';
          main.appendChild(btn);
        } else {
          const marker = el('span', 'list-marker');
          marker.textContent = /^\d/.test(item.marker || '') ? item.marker : '•';
          main.appendChild(marker);
        }
        const text = el('div', 'item-text' + (item.checked ? ' is-done' : ''));
        text.innerHTML = renderInline(item.text) || '<span class="muted">空任务</span>';
        text.dataset.action = 'edit-item';
        text.dataset.itemId = item.id || '';
        main.appendChild(text);
        if (!this.readOnly) {
          const tools = el('div', 'item-tools');
          tools.innerHTML = `<button class="mini-btn" data-action="edit-item" data-item-id="${escapeHtml(item.id || '')}" title="编辑">${svg('edit', 13)}</button>
            <button class="mini-btn danger" data-action="delete-item" data-item-id="${escapeHtml(item.id || '')}" title="删除">${svg('trash', 13)}</button>`;
          main.appendChild(tools);
        }
        itemBox.appendChild(main);
        if (item.sub && item.sub.length) {
          const sub = el('div', 'item-sub');
          sub.innerHTML = item.sub.map((line) => renderInline(line)).join('<br>');
          itemBox.appendChild(sub);
        }
        if (item.children && item.children.length) {
          const child = el('div', 'list-children');
          child.appendChild(renderItems(item.children, depth + 1));
          itemBox.appendChild(child);
        }
        frag.appendChild(itemBox);
      }
      return frag;
    };
    wrap.appendChild(renderItems(list.items));
    return wrap;
  }

  _blockTools(block) {
    const tools = el('div', 'block-tools');
    tools.innerHTML = `<button class="mini-btn" data-action="edit-block" data-block-id="${escapeHtml(block.id || '')}" title="编辑">${svg('edit', 14)}</button>
      <button class="mini-btn danger" data-action="delete-block" data-block-id="${escapeHtml(block.id || '')}" title="删除">${svg('trash', 14)}</button>`;
    return tools;
  }

  _findBlock(id) {
    return this.blocks.find((b) => b.id === id);
  }

  _findItem(id) {
    for (const block of this.blocks) {
      if (block.type !== 'l' || !block.list) continue;
      const walk = (items) => {
        for (const item of items) {
          if (item.id === id) return item;
          const found = walk(item.children || []);
          if (found) return found;
        }
        return null;
      };
      const found = walk(block.list.items || []);
      if (found) return { item: found, block };
    }
    return null;
  }

  _onClick(event) {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) {
      const link = event.target.closest('a[data-href]');
      if (link) {
        event.preventDefault();
        if (this.options.onLink) this.options.onLink(link.dataset.href);
      }
      return;
    }
    const action = actionEl.dataset.action;
    if (action === 'toggle') {
      if (this.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      const found = this._findItem(actionEl.dataset.itemId);
      if (!found) return;
      const next = !found.item.checked;
      actionEl.classList.toggle('checked', next);
      actionEl.setAttribute('aria-pressed', next ? 'true' : 'false');
      actionEl.innerHTML = next ? svg('check', 13) : '';
      if (this.options.onToggle) this.options.onToggle(found.item, next, found.block);
      return;
    }
    if (action === 'edit-item') {
      if (this.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      const found = this._findItem(actionEl.dataset.itemId);
      if (!found) return;
      const text = actionEl.closest('.list-item')?.querySelector('.item-text');
      if (text) this._beginEdit({ kind: 'item', item: found.item, block: found.block, host: text });
      return;
    }
    if (action === 'edit-block') {
      if (this.readOnly) return;
      event.preventDefault();
      const block = this._findBlock(actionEl.dataset.blockId);
      if (!block) return;
      const content = actionEl.closest('.block')?.querySelector('.block-main');
      if (content) this._beginEdit({ kind: 'block', block, host: content });
      return;
    }
    if (action === 'delete-item') {
      if (this.readOnly) return;
      event.preventDefault();
      const found = this._findItem(actionEl.dataset.itemId);
      if (found && this.options.onDelete) this.options.onDelete({ kind: 'item', item: found.item, block: found.block });
      return;
    }
    if (action === 'delete-block') {
      if (this.readOnly) return;
      event.preventDefault();
      const block = this._findBlock(actionEl.dataset.blockId);
      if (block && this.options.onDelete) this.options.onDelete({ kind: 'block', block });
      return;
    }
    const link = event.target.closest('a[data-href]');
    if (link) {
      event.preventDefault();
      if (this.options.onLink) this.options.onLink(link.dataset.href);
    }
  }

  _onKeyDown(event) {
    if (!this.editing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.cancelEdit();
    }
  }

  _beginEdit({ kind, block, item, host }) {
    if (this.readOnly) return;
    if (this.editing) this.cancelEdit();
    const original = kind === 'item' ? item.text : block.markdown;
    const multiline = kind === 'block' && ['c', 't', 'b', 'm'].includes(block.type);
    const wrap = el('div', 'inline-editor');
    const textarea = el('textarea', 'edit-textarea');
    textarea.value = original || '';
    textarea.rows = 1;
    textarea.spellcheck = false;
    const actions = el('div', 'edit-actions');
    const hint = el('span', 'edit-hint', multiline ? 'Ctrl+Enter 保存 · Esc 取消' : 'Enter 保存 · Shift+Enter 换行 · Esc 取消');
    const cancel = el('button', 'mini-btn', '取消');
    cancel.type = 'button';
    const save = el('button', 'mini-btn primary', '保存');
    save.type = 'button';
    actions.append(hint, cancel, save);
    wrap.append(textarea, actions);
    host.innerHTML = '';
    host.appendChild(wrap);
    host.classList.add('editing');

    const autoSize = () => {
      textarea.style.height = 'auto';
      textarea.style.height = Math.min(320, Math.max(28, textarea.scrollHeight)) + 'px';
    };
    autoSize();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.addEventListener('input', autoSize);

    let busy = false;
    const close = () => {
      this.editing = null;
      this.render(this.blocks);
    };
    const doSave = async () => {
      if (busy) return;
      const value = textarea.value.replace(/\r\n?/g, '\n');
      if (kind === 'item' && !value.trim()) {
        hint.textContent = '内容不能为空';
        hint.classList.add('warn');
        textarea.focus();
        return;
      }
      if (kind === 'block' && !value.trim() && block.type !== 'p') {
        hint.textContent = '内容不能为空';
        hint.classList.add('warn');
        textarea.focus();
        return;
      }
      if (value === original) {
        close();
        return;
      }
      busy = true;
      wrap.classList.add('saving');
      save.disabled = true;
      cancel.disabled = true;
      textarea.readOnly = true;
      try {
        if (this.options.onSaveEdit) {
          await this.options.onSaveEdit({
            kind,
            block,
            item,
            text: value,
            baselineHash: kind === 'item' ? item.hash : block.hash,
          });
        }
        this.editing = null;
      } catch (err) {
        busy = false;
        wrap.classList.remove('saving');
        save.disabled = false;
        cancel.disabled = false;
        textarea.readOnly = false;
        hint.textContent = err && err.message ? err.message : '保存失败';
        hint.classList.add('warn');
        textarea.focus();
      }
    };

    this.editing = { kind, block, item, wrap, doSave, close };
    save.addEventListener('click', (event) => { event.stopPropagation(); doSave(); });
    cancel.addEventListener('click', (event) => { event.stopPropagation(); close(); });
    textarea.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === 'Enter') {
        const needCtrl = multiline;
        if ((needCtrl && (event.ctrlKey || event.metaKey)) || (!needCtrl && !event.shiftKey)) {
          event.preventDefault();
          doSave();
        }
      }
    });
    textarea.addEventListener('click', (event) => event.stopPropagation());
    textarea.addEventListener('mousedown', (event) => event.stopPropagation());
    textarea.addEventListener('blur', () => {
      setTimeout(() => {
        if (!this.editing || this.editing.wrap !== wrap) return;
        if (wrap.contains(document.activeElement)) return;
        doSave();
      }, 140);
    });
  }

  markSelection() {
    const editing = this.editing;
    if (!editing) return false;
    const textarea = editing.wrap.querySelector('textarea');
    if (!textarea) return false;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    const selected = value.slice(start, end);
    const inserted = selected ? `==${selected}==` : '====';
    textarea.value = value.slice(0, start) + inserted + value.slice(end);
    textarea.focus();
    const caret = start + (selected ? inserted.length : 2);
    textarea.setSelectionRange(caret, caret);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  focusLastEditable() {
    const blocks = [...this.container.querySelectorAll('.block')];
    const last = blocks[blocks.length - 1];
    if (!last) return false;
    const content = last.querySelector('.block-main');
    if (!content) return false;
    content.click();
    return true;
  }

  editBlock(blockId) {
    const block = this._findBlock(blockId);
    if (!block) return false;
    const wrap = this.container.querySelector(`.block[data-block-id="${CSS.escape(blockId)}"]`);
    const content = wrap && wrap.querySelector('.block-main');
    if (!content) return false;
    this._beginEdit({ kind: 'block', block, host: content });
    return true;
  }

  editItem(itemId) {
    const found = this._findItem(itemId);
    if (!found) return false;
    const wrap = this.container.querySelector(`.list-item[data-item-id="${CSS.escape(itemId)}"]`);
    const text = wrap && wrap.querySelector('.item-text');
    if (!text) return false;
    this._beginEdit({ kind: 'item', item: found.item, block: found.block, host: text });
    return true;
  }
}
