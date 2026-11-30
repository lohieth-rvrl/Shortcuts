// Browser-side helpers for the contentEditable text in each block: a whitelist sanitizer, caret and
// selection math, and inline formatting. Block text is stored as a tiny HTML subset:
//   <b> <i> <u> <s> <code> <a href> <br> and <span class="tc-red|hl-yellow|…">.

import { escapeHtml, plainFromHtml } from './pageModel.js';

/* ---------- sanitizing ---------- */

const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'LINK', 'META', 'TEXTAREA', 'SELECT', 'INPUT', 'BUTTON', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'HEAD', 'TITLE']);
const BLOCKISH = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TR', 'SECTION', 'ARTICLE']);
const TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's', CODE: 'code', A: 'a', BR: 'br', SPAN: 'span', MARK: 'span', FONT: 'span' };
const CLASS_OK = /^(?:tc|hl)-(?:gray|brown|orange|yellow|green|blue|purple|pink|red)$/;

export function safeHref(url) {
  const v = String(url ?? '').trim();
  if (!v) return '';
  if (/^(?:https?:|mailto:)/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return ''; // javascript:, data:, … are never allowed
  return `https://${v.replace(/^\/+/, '')}`;
}

function walk(from, to) {
  for (const node of from.childNodes) {
    if (node.nodeType === 3) { to.appendChild(document.createTextNode(node.nodeValue)); continue; }
    if (node.nodeType !== 1 || DROP.has(node.tagName)) continue;
    const tag = TAGS[node.tagName];
    if (!tag) {
      if (BLOCKISH.has(node.tagName) && to.lastChild && to.lastChild.nodeName !== 'BR') to.appendChild(document.createElement('br'));
      walk(node, to);
      continue;
    }
    if (tag === 'br') { to.appendChild(document.createElement('br')); continue; }
    let el;
    if (tag === 'a') {
      const href = safeHref(node.getAttribute('href'));
      if (!href) { walk(node, to); continue; }
      el = document.createElement('a');
      el.setAttribute('href', href);
    } else if (tag === 'span') {
      const cls = [...node.classList].filter((c) => CLASS_OK.test(c));
      if (!cls.length) { walk(node, to); continue; }
      el = document.createElement('span');
      el.className = cls.join(' ');
    } else {
      el = document.createElement(tag);
    }
    walk(node, el);
    to.appendChild(el);
  }
}

// U+200B lets the caret sit just outside an inline <code> after Markdown autoformat. It is never stored.
const ZW = /\u200b/g;
export const clean = (html) => String(html ?? '').replace(ZW, '');

export function sanitize(html) {
  const src = clean(html);
  if (!src.includes('<')) return src; // plain text (with entities) can't carry markup
  const doc = new DOMParser().parseFromString(src, 'text/html'); // inert: no scripts run, nothing loads
  const out = document.createElement('div');
  walk(doc.body, out);
  return out.innerHTML;
}

// "Visible" characters, ignoring <br> so offsets match the text-node walk used by setCaret.
export const htmlTextLength = (html) => plainFromHtml(String(html ?? '').replace(/<br\s*\/?>/gi, '')).length;

/* ---------- caret + selection ---------- */

const selection = () => window.getSelection();

export function textOffsetOf(root, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(root);
  r.setEnd(node, offset);
  return clean(r.toString()).length;
}

export function caretOffset(el) {
  const sel = selection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return 0;
  return textOffsetOf(el, sel.anchorNode, sel.anchorOffset);
}

function locate(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = offset;
  let node;
  let last = null;
  while ((node = walker.nextNode())) {
    last = node;
    const text = node.nodeValue;
    const visible = text.includes('\u200b') ? clean(text).length : text.length;
    if (left <= visible) {
      if (visible === text.length) return [node, left];
      let seen = 0; // map a visible-character offset back to a real offset, skipping zero-width spaces
      for (let i = 0; i <= text.length; i++) {
        if (seen === left) return [node, i];
        if (text[i] !== '\u200b') seen++;
      }
    }
    left -= visible;
  }
  return last ? [last, last.nodeValue.length] : [root, root.childNodes.length];
}

export function placeCaret(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const sel = selection();
  sel.removeAllRanges();
  sel.addRange(r);
}

export function setCaret(el, offset) {
  const [node, off] = locate(el, offset === Infinity ? 1e9 : offset);
  placeCaret(node, off);
}

export function rangeFromOffsets(root, start, end) {
  const r = document.createRange();
  const [sn, so] = locate(root, start);
  const [en, eo] = locate(root, end);
  r.setStart(sn, so);
  r.setEnd(en, eo);
  return r;
}

export const isCollapsed = () => { const s = selection(); return !s || s.isCollapsed; };
export const textBeforeCaret = (el) => {
  const sel = selection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return '';
  return textOffsetOf(el, sel.anchorNode, sel.anchorOffset) ? rangeFromOffsets(el, 0, caretOffset(el)).toString() : '';
};

export function caretRect() {
  const sel = selection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  let rect = r.getClientRects()[0];
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0)) {
    const node = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    rect = node.getBoundingClientRect();
  }
  return rect;
}

// Is the caret on the first (up) or last (down) visual line of the block?
export function onEdgeLine(el, up) {
  const sel = selection();
  if (!sel || !sel.rangeCount) return true;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  const rect = r.getClientRects()[0];
  const box = el.getBoundingClientRect();
  if (!rect) return true;
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
  return up ? rect.top - box.top < lh * 0.75 : box.bottom - rect.bottom < lh * 0.75;
}

// Put the caret at horizontal position x on the first/last line of el.
export function caretAtX(el, x, fromTop) {
  const box = el.getBoundingClientRect();
  const y = fromTop ? box.top + 6 : box.bottom - 6;
  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; offset = p.offset; }
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; offset = r.startOffset; }
  }
  if (node && el.contains(node)) placeCaret(node, offset);
  else setCaret(el, fromTop ? 0 : Infinity);
}

/* ---------- editing a block's HTML ---------- */

const emptyIfNoText = (html) => {
  const t = document.createElement('div');
  t.innerHTML = html;
  return clean(t.textContent) === '' ? '' : clean(html);
};

// The html before and after the caret (any selected text is dropped). Never touches the live element,
// so the editor's state stays the single source of truth.
export function splitAtCaret(el) {
  const sel = selection();
  const r = sel.getRangeAt(0);
  const head = document.createRange();
  head.setStart(el, 0);
  head.setEnd(r.startContainer, r.startOffset);
  const tail = document.createRange();
  tail.setStart(r.endContainer, r.endOffset);
  tail.setEnd(el, el.childNodes.length);
  const html = (range) => {
    const box = document.createElement('div');
    box.appendChild(range.cloneContents());
    return emptyIfNoText(box.innerHTML);
  };
  return { before: html(head), after: html(tail) };
}

function withDetached(html, fn) {
  const box = document.createElement('div');
  box.innerHTML = sanitize(html);
  return fn(box);
}
// Text range [start, end) of an html string, as html. end may be Infinity.
export const htmlSlice = (html, start, end) => withDetached(html, (box) => {
  const frag = rangeFromOffsets(box, start, end).cloneContents();
  const out = document.createElement('div');
  out.appendChild(frag);
  return emptyIfNoText(out.innerHTML);
});
export const htmlRemove = (html, start, end) => withDetached(html, (box) => {
  rangeFromOffsets(box, start, end).deleteContents();
  return emptyIfNoText(box.innerHTML);
});

// Selection that begins in one block and ends in another, or null.
export function blockRange(root) {
  const sel = selection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  const rowOf = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('[data-bid]');
  const a = rowOf(r.startContainer);
  const b = rowOf(r.endContainer);
  if (!a || !b || a === b || !root.contains(a) || !root.contains(b)) return null;
  const ea = a.querySelector('[data-edit]');
  const eb = b.querySelector('[data-edit]');
  return {
    startId: a.dataset.bid,
    endId: b.dataset.bid,
    startOffset: ea && ea.contains(r.startContainer) ? textOffsetOf(ea, r.startContainer, r.startOffset) : 0,
    endOffset: eb && eb.contains(r.endContainer) ? textOffsetOf(eb, r.endContainer, r.endOffset) : Infinity,
  };
}

/* ---------- inline formatting ---------- */

const up = (node, tag, root) => {
  for (let n = node; n && n !== root; n = n.parentNode) if (n.nodeName === tag) return n;
  return null;
};

export function formatState(root) {
  const sel = selection();
  if (!sel || !sel.rangeCount) return {};
  const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
  const a = up(sel.anchorNode, 'A', root);
  return {
    bold: q('bold'), italic: q('italic'), underline: q('underline'), strike: q('strikeThrough'),
    code: Boolean(up(sel.anchorNode, 'CODE', root)), link: a ? a.getAttribute('href') : '',
  };
}

export const exec = (cmd, value) => document.execCommand(cmd, false, value);

export function toggleCode(root) {
  const sel = selection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return;
  const existing = up(sel.anchorNode, 'CODE', root);
  if (existing) {
    const first = existing.firstChild;
    const last = existing.lastChild;
    while (existing.firstChild) existing.parentNode.insertBefore(existing.firstChild, existing);
    existing.remove();
    if (first && last) { const r = document.createRange(); r.setStartBefore(first); r.setEndAfter(last); sel.removeAllRanges(); sel.addRange(r); }
    return;
  }
  const range = sel.getRangeAt(0);
  const frag = range.extractContents();
  frag.querySelectorAll('code').forEach((c) => c.replaceWith(...c.childNodes));
  const code = document.createElement('code');
  code.appendChild(frag);
  range.insertNode(code);
  const r = document.createRange();
  r.selectNodeContents(code);
  sel.removeAllRanges();
  sel.addRange(r);
}

// Text colour (kind "tc") or highlight (kind "hl") on the selection; name null clears it.
export function applyColor(kind, name) {
  const sel = selection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const frag = range.extractContents();
  frag.querySelectorAll('span').forEach((s) => {
    [...s.classList].filter((c) => c.startsWith(`${kind}-`)).forEach((c) => s.classList.remove(c));
    if (!s.className) s.replaceWith(...s.childNodes);
  });
  let node = frag;
  if (name) {
    node = document.createElement('span');
    node.className = `${kind}-${name}`;
    node.appendChild(frag);
  }
  const first = node.firstChild;
  const last = node.lastChild;
  const start = name ? node : first;
  const end = name ? node : last;
  range.insertNode(node);
  if (start && end) {
    const r = document.createRange();
    if (name) r.selectNodeContents(start); else { r.setStartBefore(start); r.setEndAfter(end); }
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

export function setLink(url) {
  const href = safeHref(url);
  if (!href) { exec('unlink'); return; }
  exec('createLink', href);
}

/* ---------- inline Markdown while typing ---------- */

const INLINE = [
  { re: /\*\*(?=\S)([^*]+?)(?<=\S)\*\*$/, cmd: 'bold' },
  { re: /(?<![*\w])\*(?=\S)([^*]+?)(?<=\S)\*$/, cmd: 'italic' },
  { re: /(?<![_\w])_(?=\S)([^_]+?)(?<=\S)_$/, cmd: 'italic' },
  { re: /~~(?=\S)([^~]+?)(?<=\S)~~$/, cmd: 'strikeThrough' },
  { re: /`([^`]+?)`$/, cmd: 'code' },
];

// After the user types a closing marker (e.g. the last `*` of *word*), turn the pair into formatting
// and leave the caret outside it, so the next characters are plain again.
export function applyInlineMarkdown(root) {
  const sel = selection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const node = sel.anchorNode;
  if (!node || node.nodeType !== 3 || !root.contains(node) || up(node, 'CODE', root)) return false;
  const before = node.nodeValue.slice(0, sel.anchorOffset);
  for (const { re, cmd } of INLINE) {
    const m = re.exec(before);
    if (!m) continue;
    const inner = m[1];
    const after = node.nodeValue.slice(sel.anchorOffset);
    if (cmd === 'code') {
      node.nodeValue = before.slice(0, m.index);
      const el = document.createElement('code');
      el.textContent = inner;
      const tail = document.createTextNode(`\u200b${after}`);
      node.after(el, tail);
      placeCaret(tail, 1);
      return true;
    }
    node.nodeValue = before.slice(0, m.index) + inner + after;
    const r = document.createRange();
    r.setStart(node, m.index);
    r.setEnd(node, m.index + inner.length);
    sel.removeAllRanges();
    sel.addRange(r);
    exec(cmd);
    sel.collapseToEnd();
    try { if (document.queryCommandState(cmd)) exec(cmd); } catch { /* typing style is best-effort */ }
    return true;
  }
  return false;
}

export { escapeHtml };
