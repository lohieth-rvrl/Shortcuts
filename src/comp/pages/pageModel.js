// Data model for the Notion-style Pages tab. Pure functions only (no DOM), so they can be tested in Node.
//
// A page:  { id, parentId|null, title, icon, cover, favorite, trashed|null, open, font, small, wide,
//            blocks: Block[], createdAt, updatedAt, rev }
// Pages live in one flat array. A page's position among its siblings is its position in that array.
//
// A block: { id, type, indent, html, ...extras }. Blocks are a flat list; nesting is the `indent` level,
// and a toggle hides the following blocks that are indented deeper than it.

import { parseBlocks } from '../noteBlocks.js';

export const uid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

/* ---------- block types ---------- */

export const RICH = new Set(['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'toggle', 'quote', 'callout']);
export const LISTY = new Set(['bullet', 'numbered', 'todo', 'toggle']);
export const KEEP_ON_ENTER = new Set(['bullet', 'numbered', 'todo']);
export const MAX_INDENT = 6;
export const isRich = (type) => RICH.has(type);

// Slash menu / "turn into" catalogue. `md` is the Markdown shortcut that creates it.
export const BLOCK_TYPES = [
  { type: 'text', label: 'Text', desc: 'Just start writing with plain text.', glyph: 'Aa', keys: 'paragraph plain text p' },
  { type: 'h1', label: 'Heading 1', desc: 'Big section heading.', glyph: 'H1', keys: 'title h1 heading1 large', md: '#' },
  { type: 'h2', label: 'Heading 2', desc: 'Medium section heading.', glyph: 'H2', keys: 'subtitle h2 heading2 medium', md: '##' },
  { type: 'h3', label: 'Heading 3', desc: 'Small section heading.', glyph: 'H3', keys: 'h3 heading3 small', md: '###' },
  { type: 'todo', label: 'To-do list', desc: 'Track tasks with a checklist.', glyph: '☑', keys: 'todo task checkbox checklist', md: '[]' },
  { type: 'bullet', label: 'Bulleted list', desc: 'Create a simple bulleted list.', glyph: '•', keys: 'bullet unordered list ul', md: '-' },
  { type: 'numbered', label: 'Numbered list', desc: 'Create a list with numbering.', glyph: '1.', keys: 'number ordered list ol', md: '1.' },
  { type: 'toggle', label: 'Toggle list', desc: 'Hide and show content inside.', glyph: '▸', keys: 'toggle collapse dropdown details', md: '>' },
  { type: 'quote', label: 'Quote', desc: 'Capture a quote.', glyph: '❝', keys: 'quote blockquote cite', md: '"' },
  { type: 'callout', label: 'Callout', desc: 'Make writing stand out.', glyph: '💡', keys: 'callout note info tip highlight box' },
  { type: 'code', label: 'Code', desc: 'Capture a code snippet.', glyph: '</>', keys: 'code snippet pre program', md: '```' },
  { type: 'divider', label: 'Divider', desc: 'Visually divide blocks.', glyph: '—', keys: 'divider line separator hr rule', md: '---' },
  { type: 'page', label: 'Page', desc: 'Embed a sub-page inside this page.', glyph: '📄', keys: 'page subpage sub-page nested new' },
  { type: 'toc', label: 'Table of contents', desc: 'Show an outline of this page.', glyph: '☰', keys: 'toc table contents outline index' },
  { type: 'image', label: 'Image', desc: 'Embed an image from a link.', glyph: '🖼', keys: 'image picture photo img' },
  { type: 'video', label: 'Video', desc: 'Embed a YouTube video.', glyph: '▶', keys: 'video youtube embed movie' },
];
// What "Turn into" offers: only types that hold text.
export const TURN_INTO = BLOCK_TYPES.filter((t) => isRich(t.type) || t.type === 'code');

export function newBlock(type = 'text', extra = {}) {
  const base = { id: uid(), type, html: '', indent: 0 };
  if (type === 'todo') base.checked = false;
  if (type === 'toggle') base.open = true;
  if (type === 'callout') base.icon = '💡';
  if (type === 'code') { base.text = ''; base.lang = ''; delete base.html; }
  if (type === 'image') { base.url = ''; base.caption = ''; }
  if (type === 'video') base.url = '';
  if (type === 'page') base.pageId = null;
  return { ...base, ...extra };
}

// Change a block's type in place, keeping its text, indent and id.
export function retype(block, type) {
  if (block.type === type) return block;
  const out = { ...block, type };
  if (type === 'code') {
    out.text = block.type === 'code' ? block.text : plainFromHtml(block.html || '');
    out.lang = block.lang || '';
    delete out.html;
    return out;
  }
  if (block.type === 'code') { out.html = escapeHtml(block.text || ''); delete out.text; delete out.lang; }
  if (type === 'todo' && out.checked === undefined) out.checked = false;
  if (type === 'toggle' && out.open === undefined) out.open = true;
  if (type === 'callout' && !out.icon) out.icon = '💡';
  return out;
}

export const TEXT_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];

/* ---------- text helpers (no DOM) ---------- */

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&#160;': ' ' };
export const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const plainFromHtml = (html) => String(html ?? '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#160);/g, (m) => ENTITIES[m]);

export function blockPlain(block) {
  if (block.type === 'code') return block.text || '';
  if (block.type === 'image') return block.caption || '';
  if (isRich(block.type)) return plainFromHtml(block.html);
  return '';
}
export const blocksPlain = (blocks) => (blocks || []).map(blockPlain).filter(Boolean).join('\n');

/* ---------- block list helpers ---------- */

// Ids of blocks hidden because an ancestor toggle is closed.
export function hiddenIds(blocks) {
  const hidden = new Set();
  let collapse = null;
  for (const b of blocks) {
    if (collapse !== null) {
      if (b.indent > collapse) { hidden.add(b.id); continue; }
      collapse = null;
    }
    if (b.type === 'toggle' && b.open === false) collapse = b.indent;
  }
  return hidden;
}

// Index of the last block belonging to the subtree that starts at `i`.
export function subtreeEnd(blocks, i) {
  let end = i;
  while (end + 1 < blocks.length && blocks[end + 1].indent > blocks[i].indent) end++;
  return end;
}

// The running number of each numbered block (restarts after anything that isn't part of the list).
export function numbering(blocks) {
  const counters = {};
  const out = {};
  for (const b of blocks) {
    for (const k of Object.keys(counters)) if (Number(k) > b.indent) delete counters[k];
    if (b.type === 'numbered') {
      counters[b.indent] = (counters[b.indent] || 0) + 1;
      out[b.id] = counters[b.indent];
    } else {
      delete counters[b.indent];
    }
  }
  return out;
}

export function numberLabel(n, indent) {
  const level = indent % 3;
  if (level === 0) return `${n}.`;
  if (level === 1) { let s = ''; let x = n; while (x > 0) { x--; s = String.fromCharCode(97 + (x % 26)) + s; x = Math.floor(x / 26); } return `${s}.`; }
  const roman = [[10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let s = ''; let x = n;
  for (const [v, r] of roman) while (x >= v) { s += r; x -= v; }
  return `${s || 'i'}.`;
}

// A page must never end on a block you can't type in (divider, code, image…), so add a text line after it.
export function ensureTrailing(blocks) {
  const last = blocks[blocks.length - 1];
  if (last && isRich(last.type)) return blocks;
  return [...blocks, newBlock('text')];
}

// Move a block and everything nested under it to sit before/after `targetId`.
export function moveBlock(blocks, id, targetId, where) {
  const from = blocks.findIndex((b) => b.id === id);
  const to = blocks.findIndex((b) => b.id === targetId);
  if (from < 0 || to < 0 || id === targetId) return blocks;
  const end = subtreeEnd(blocks, from);
  if (to >= from && to <= end) return blocks; // can't drop inside itself
  const moving = blocks.slice(from, end + 1);
  const rest = [...blocks.slice(0, from), ...blocks.slice(end + 1)];
  const at = rest.findIndex((b) => b.id === targetId);
  const target = rest[at];
  const shift = target.indent - moving[0].indent;
  const moved = moving.map((b) => ({ ...b, indent: Math.min(MAX_INDENT, Math.max(0, b.indent + shift)) }));
  const insertAt = where === 'before' ? at : subtreeEnd(rest, at) + 1; // "after" lands below the target's own children
  return [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
}

export function headings(blocks) {
  return blocks.filter((b) => b.type === 'h1' || b.type === 'h2' || b.type === 'h3')
    .map((b) => ({ id: b.id, level: Number(b.type[1]), text: plainFromHtml(b.html).trim() || 'Untitled' }));
}

// Markdown typed at the start of a block. Returns { type, extra, rest } or null.
export function detectMarkdown(text) {
  const t = String(text).replace(/ /g, ' ');
  let m;
  if ((m = /^(#{1,3}) (.*)$/s.exec(t))) return { type: `h${m[1].length}`, rest: m[2] };
  if ((m = /^[-*+] (.*)$/s.exec(t))) return { type: 'bullet', rest: m[1] };
  if ((m = /^\d+[.)] (.*)$/s.exec(t))) return { type: 'numbered', rest: m[1] };
  if ((m = /^\[([ xX]?)\] (.*)$/s.exec(t))) return { type: 'todo', extra: { checked: m[1].toLowerCase() === 'x' }, rest: m[2] };
  if ((m = /^> (.*)$/s.exec(t))) return { type: 'toggle', rest: m[1] };
  if ((m = /^" (.*)$/s.exec(t))) return { type: 'quote', rest: m[1] };
  return null;
}

/* ---------- pages ---------- */

export const COVERS = {
  sunset: 'linear-gradient(120deg, #f6d365 0%, #fda085 100%)',
  ocean: 'linear-gradient(120deg, #84fab0 0%, #8fd3f4 100%)',
  lavender: 'linear-gradient(120deg, #a18cd1 0%, #fbc2eb 100%)',
  peach: 'linear-gradient(120deg, #ffecd2 0%, #fcb69f 100%)',
  forest: 'linear-gradient(120deg, #11998e 0%, #38ef7d 100%)',
  night: 'linear-gradient(120deg, #232526 0%, #414345 100%)',
  rose: 'linear-gradient(120deg, #ff9a9e 0%, #fecfef 100%)',
  sky: 'linear-gradient(120deg, #4facfe 0%, #00f2fe 100%)',
};

export const EMOJIS = ['📄', '📝', '📒', '📚', '📌', '📎', '📅', '📊', '📈', '🗂️', '💡', '🎯', '🚀', '⭐', '🔥', '✅', '❤️', '🧠', '💼', '🏠', '🌱', '🌍', '🎨', '🎵', '🎬', '📷', '✈️', '🍕', '☕', '🏃', '🛒', '💰', '🔧', '💻', '📱', '🔒', '🔑', '🎓', '🧪', '🧩', '🎮', '🏆', '🌈', '☀️', '🌙', '⚡', '🐱', '🐶', '🌸', '🍎', '📦', '✏️', '🔍', '🗒️', '📖', '🧭', '🎁', '🛠️', '🪴', '🧘'];

export const pageTitle = (p) => (p?.title || '').trim() || 'Untitled';

export function createPage(parentId = null, init = {}) {
  const now = new Date().toISOString();
  return {
    id: uid(), parentId, title: '', icon: '', cover: '', favorite: false, trashed: null, open: false,
    font: 'default', small: false, wide: false,
    blocks: [newBlock('text')], createdAt: now, updatedAt: now, rev: 1, ...init,
  };
}

// Every change goes through here so `rev` always moves (the server uses it to know what to write).
export function touch(page, patch) {
  return { ...page, ...patch, updatedAt: new Date().toISOString(), rev: (page.rev || 0) + 1 };
}
export const updatePageIn = (pages, id, patch) => pages.map((p) => (p.id === id ? touch(p, typeof patch === 'function' ? patch(p) : patch) : p));

export const getPage = (pages, id) => pages.find((p) => p.id === id) || null;
export const childrenOf = (pages, parentId, { trashed = false } = {}) => pages.filter((p) => (p.parentId ?? null) === parentId && Boolean(p.trashed) === trashed);

export function descendantIds(pages, id) {
  const out = [];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const p of pages) if ((p.parentId ?? null) === cur && !out.includes(p.id)) { out.push(p.id); stack.push(p.id); }
  }
  return out;
}

// Root first, ending with the page itself.
export function pathTo(pages, id) {
  const path = [];
  const seen = new Set();
  let cur = getPage(pages, id);
  while (cur && !seen.has(cur.id)) { path.unshift(cur); seen.add(cur.id); cur = cur.parentId ? getPage(pages, cur.parentId) : null; }
  return path;
}

export function trashPage(pages, id) {
  const now = new Date().toISOString();
  const ids = new Set([id, ...descendantIds(pages, id)]);
  return pages.map((p) => (ids.has(p.id) && !p.trashed ? touch(p, { trashed: now, favorite: false }) : p));
}

export function restorePage(pages, id) {
  const page = getPage(pages, id);
  if (!page || !page.trashed) return pages;
  const stamp = page.trashed;
  const ids = new Set([id, ...descendantIds(pages, id).filter((d) => getPage(pages, d).trashed === stamp)]);
  const parent = page.parentId ? getPage(pages, page.parentId) : null;
  const orphan = !parent || parent.trashed;
  return pages.map((p) => {
    if (!ids.has(p.id)) return p;
    return touch(p, p.id === id ? { trashed: null, parentId: orphan ? null : p.parentId } : { trashed: null });
  });
}

export function deleteForever(pages, id) {
  const gone = new Set([id, ...descendantIds(pages, id)]);
  return pages.filter((p) => !gone.has(p.id));
}
export const emptyTrash = (pages) => pages.filter((p) => !p.trashed);

// Trash roots: trashed pages whose parent is not trashed with them.
export function trashRoots(pages) {
  return pages.filter((p) => p.trashed && !(p.parentId && getPage(pages, p.parentId)?.trashed === p.trashed));
}

// Drop `id` inside / before / after `targetId`. Refuses to move a page into its own subtree.
export function movePage(pages, id, targetId, where) {
  const page = getPage(pages, id);
  const target = getPage(pages, targetId);
  if (!page || !target || id === targetId) return pages;
  if (descendantIds(pages, id).includes(targetId)) return pages;
  const without = pages.filter((p) => p.id !== id);
  if (where === 'inside') {
    const moved = touch(page, { parentId: targetId });
    return [...updatePageIn(without, targetId, { open: true }), moved];
  }
  const moved = touch(page, { parentId: target.parentId ?? null });
  const at = without.findIndex((p) => p.id === targetId);
  return [...without.slice(0, where === 'before' ? at : at + 1), moved, ...without.slice(where === 'before' ? at : at + 1)];
}

export function moveToRoot(pages, id) {
  const page = getPage(pages, id);
  if (!page || !page.parentId) return pages;
  return [...pages.filter((p) => p.id !== id), touch(page, { parentId: null })];
}

export function duplicatePage(pages, id, rootNewId = uid()) {
  const root = getPage(pages, id);
  if (!root) return { pages, newId: null };
  const ids = [id, ...descendantIds(pages, id)];
  const map = new Map(ids.map((old) => [old, old === id ? rootNewId : uid()]));
  const now = new Date().toISOString();
  const copies = ids.map((old) => {
    const p = getPage(pages, old);
    return {
      ...p,
      id: map.get(old),
      parentId: old === id ? p.parentId : map.get(p.parentId),
      title: old === id ? `${p.title || 'Untitled'} (copy)` : p.title,
      favorite: false, trashed: null, createdAt: now, updatedAt: now, rev: 1,
      blocks: p.blocks.map((b) => ({ ...b, id: uid(), ...(b.type === 'page' && map.has(b.pageId) ? { pageId: map.get(b.pageId) } : {}) })),
    };
  });
  const lastOriginal = Math.max(...ids.map((i) => pages.findIndex((p) => p.id === i)));
  return { pages: [...pages.slice(0, lastOriginal + 1), ...copies, ...pages.slice(lastOriginal + 1)], newId: map.get(id) };
}

export function searchPages(pages, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const p of pages) {
    if (p.trashed) continue;
    const title = pageTitle(p);
    const body = blocksPlain(p.blocks);
    const inTitle = title.toLowerCase().includes(q);
    const at = body.toLowerCase().indexOf(q);
    if (!inTitle && at < 0) continue;
    const snippet = at < 0 ? '' : `${at > 24 ? '…' : ''}${body.slice(Math.max(0, at - 24), at + 70).replace(/\s+/g, ' ')}`;
    out.push({ page: p, snippet, inTitle });
  }
  return out.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
}

/* ---------- Markdown export ---------- */

export function inlineToMarkdown(html) {
  return String(html ?? '')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => `[${text}](${href.replace(/&amp;/g, '&')})`)
    .replace(/<\/?(?:b|strong)>/gi, '**')
    .replace(/<\/?(?:i|em)>/gi, '*')
    .replace(/<\/?(?:s|strike|del)>/gi, '~~')
    .replace(/<\/?code>/gi, '`')
    .replace(/<br\s*\/?>/gi, '  \n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#160);/g, (m) => ENTITIES[m]);
}

export function pageToMarkdown(page, pages = []) {
  const blocks = page.blocks || [];
  const nums = numbering(blocks);
  const lines = [`# ${page.icon ? `${page.icon} ` : ''}${pageTitle(page)}`, ''];
  for (const b of blocks) {
    const pad = '  '.repeat(b.indent || 0);
    const text = isRich(b.type) ? inlineToMarkdown(b.html).replace(/\n/g, `\n${pad}  `) : '';
    switch (b.type) {
      case 'text': lines.push(text ? pad + text : '', ''); break;
      case 'h1': lines.push(`# ${text}`, ''); break;
      case 'h2': lines.push(`## ${text}`, ''); break;
      case 'h3': lines.push(`### ${text}`, ''); break;
      case 'todo': lines.push(`${pad}- [${b.checked ? 'x' : ' '}] ${text}`); break;
      case 'bullet': case 'toggle': lines.push(`${pad}- ${text}`); break;
      case 'numbered': lines.push(`${pad}${nums[b.id] || 1}. ${text}`); break;
      case 'quote': lines.push(`> ${text}`, ''); break;
      case 'callout': lines.push(`> ${b.icon || '💡'} ${text}`, ''); break;
      case 'code': lines.push(`\`\`\`${b.lang || ''}`, b.text || '', '```', ''); break;
      case 'divider': lines.push('---', ''); break;
      case 'image': if (b.url) lines.push(`![${b.caption || ''}](${b.url})`, ''); break;
      case 'video': if (b.url) lines.push(`[Video](${b.url})`, ''); break;
      case 'page': { const sub = getPage(pages, b.pageId); lines.push(`- 📄 ${sub ? pageTitle(sub) : 'Untitled'}`, ''); break; }
      case 'toc': for (const h of headings(blocks)) lines.push(`${'  '.repeat(h.level - 1)}- ${h.text}`); lines.push(''); break;
      default: break;
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/* ---------- import from the old Notes tab ---------- */

export function blocksFromOldContent(content) {
  const out = [];
  for (const b of parseBlocks(content)) {
    if (b.type === 'divider') out.push(newBlock('divider'));
    else if (b.type === 'image' && b.url) out.push(newBlock('image', { url: b.url, caption: b.alt || '' }));
    else if (b.type === 'video' && b.url) out.push(newBlock('video', { url: b.url }));
    else if (b.type === 'code') out.push(newBlock('code', { text: b.code, lang: b.lang || '' }));
    else if (b.type === 'text') {
      for (const line of b.text.split('\n')) {
        const last = out[out.length - 1];
        if (!line.trim() && (!last || (last.type === 'text' && !last.html))) continue;
        out.push(newBlock('text', { html: escapeHtml(line) }));
      }
    }
  }
  while (out.length && out[out.length - 1].type === 'text' && !out[out.length - 1].html) out.pop();
  return ensureTrailing(out);
}

// Adds a page for every old note that hasn't been imported yet. Returns { pages, added }.
export function importOldNotes(pages, notes) {
  const done = new Set(pages.map((p) => p.importedFrom).filter(Boolean));
  const fresh = (notes || []).filter((n) => n && !done.has(n.id));
  const created = fresh.map((n) => createPage(null, {
    title: n.title || '', icon: '📝', importedFrom: n.id, blocks: blocksFromOldContent(n.content || ''),
    createdAt: n.updatedAt || new Date().toISOString(),
  }));
  return { pages: [...pages, ...created], added: created.length, firstId: created[0]?.id || null };
}
