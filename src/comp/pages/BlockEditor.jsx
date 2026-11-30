import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Copy, CopyPlus, GripVertical, Plus, Trash2, X } from 'lucide-react';
import {
  BLOCK_TYPES, KEEP_ON_ENTER, LISTY, MAX_INDENT, TEXT_COLORS, TURN_INTO,
  detectMarkdown, ensureTrailing, escapeHtml, headings, hiddenIds, isRich, moveBlock, newBlock, numberLabel, numbering,
  plainFromHtml, retype, subtreeEnd, uid,
} from './pageModel.js';
import {
  applyColor, applyInlineMarkdown, blockRange, caretAtX, caretOffset, caretRect, clean, exec, formatState, htmlRemove, htmlTextLength,
  isCollapsed, onEdgeLine, rangeFromOffsets, sanitize, setCaret, setLink, splitAtCaret, textBeforeCaret, toggleCode,
} from './richText.js';
import { safeImageUrl, youtubeId } from '../noteBlocks.js';
import { EmojiPicker, useDismiss } from './ui.jsx';

const PLACEHOLDER = { text: "Type '/' for commands", h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', todo: 'To-do', bullet: 'List', numbered: 'List', toggle: 'Toggle', quote: 'Quote', callout: 'Type something…' };
const COLOR_LABEL = (c) => c[0].toUpperCase() + c.slice(1);

function filterItems(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = BLOCK_TYPES.filter((t) => words.every((w) => `${t.label} ${t.keys}`.toLowerCase().includes(w)));
  const q = query.toLowerCase().trim();
  return q ? hits.sort((a, b) => Number(b.label.toLowerCase().startsWith(q)) - Number(a.label.toLowerCase().startsWith(q))) : hits;
}

function useAutoGrow(ref, value) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

const place = (rect, width, height) => {
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const below = rect.bottom + 6;
  const top = below + height > window.innerHeight - 8 && rect.top - height - 6 > 8 ? rect.top - height - 6 : below;
  return { left, top };
};

/* ---------- one editable line of rich text ---------- */

const Editable = memo(function Editable({ id, html, placeholder, readOnly, api }) {
  const ref = useRef(null);
  // The DOM is the live source while typing; we only rewrite it when the state differs from what the DOM last reported.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el.__html !== html) { el.__html = html; el.innerHTML = sanitize(html); }
  }, [html]);
  return (
    <div ref={ref} data-edit="rich" data-ph={placeholder} className="ed" contentEditable={!readOnly} suppressContentEditableWarning
      role="textbox" aria-multiline="true" aria-label="Block text" spellCheck
      onInput={(e) => { e.currentTarget.__html = api.input(e, id); }}
      onKeyDown={(e) => api.keyDown(e, id)}
      onPaste={(e) => api.paste(e, id)}
      onDrop={(e) => e.preventDefault()}
      onClick={(e) => api.click(e)} />
  );
});

/* ---------- block pieces ---------- */

function Marker({ block, num, api, readOnly }) {
  switch (block.type) {
    case 'todo':
      return (
        <button type="button" role="checkbox" aria-checked={Boolean(block.checked)} aria-label="Done" disabled={readOnly} tabIndex={-1}
          className={`bk-check ${block.checked ? 'on' : ''}`} onClick={() => api.patch(block.id, { checked: !block.checked })}>
          {block.checked && <Check size={12} strokeWidth={3.2} />}
        </button>
      );
    case 'bullet': return <span className="bk-bullet" aria-hidden="true">{['•', '◦', '▪'][block.indent % 3]}</span>;
    case 'numbered': return <span className="bk-num" aria-hidden="true">{numberLabel(num || 1, block.indent)}</span>;
    case 'toggle':
      return (
        <button type="button" className={`bk-tog ${block.open !== false ? 'open' : ''}`} aria-expanded={block.open !== false} aria-label="Toggle" tabIndex={-1} disabled={readOnly}
          onClick={() => api.patch(block.id, { open: block.open === false })}><ChevronRight size={16} /></button>
      );
    case 'callout':
      return <button type="button" className="bk-callout-icon" tabIndex={-1} disabled={readOnly} aria-label="Change icon" onClick={(e) => api.pickIcon(block.id, e.currentTarget)}>{block.icon || '💡'}</button>;
    default: return null;
  }
}

function EmbedForm({ label, placeholder, hint, check, onSubmit }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  return (
    <form className="bk-embed-form" onSubmit={(e) => { e.preventDefault(); const v = check(draft); if (v) onSubmit(v); else setError(hint); }}>
      <input autoFocus value={draft} placeholder={placeholder} aria-label={label} aria-invalid={Boolean(error)} inputMode="url" spellCheck={false}
        onChange={(e) => { setDraft(e.target.value); setError(''); }} />
      <button type="submit" className="pg-go">Embed</button>
      {error && <span className="bk-embed-error" role="alert">{error}</span>}
    </form>
  );
}

function CodeBox({ block, readOnly, api }) {
  const ref = useRef(null);
  useAutoGrow(ref, block.text);
  const [copied, setCopied] = useState(false);
  return (
    <div className="bk-codebox">
      <div className="bk-codebar">
        <input className="bk-lang" aria-label="Code language" value={block.lang || ''} placeholder="Plain text" maxLength={20} spellCheck={false} readOnly={readOnly}
          onChange={(e) => api.patch(block.id, { lang: e.target.value.replace(/[\s`]/g, '') })} />
        <button type="button" className="bk-mini" aria-label="Copy code" onClick={() => { navigator.clipboard?.writeText(block.text || ''); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}<span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <textarea ref={ref} data-edit="code" rows={2} className="bk-code" aria-label="Code" value={block.text || ''} placeholder="Type or paste code…" readOnly={readOnly}
        spellCheck={false} autoCapitalize="off" autoCorrect="off"
        onChange={(e) => api.patch(block.id, { text: e.target.value }, { key: `c:${block.id}` })}
        onKeyDown={(e) => api.codeKey(e, block.id)} />
    </div>
  );
}

function MediaBody({ block, readOnly, api, pt, pi, pg, heads }) {
  const [broken, setBroken] = useState(false);
  switch (block.type) {
    case 'divider': return <hr className="bk-hr" />;
    case 'image': {
      const src = safeImageUrl(block.url);
      if (!src) return readOnly ? null : <EmbedForm label="Image link" placeholder="Paste an image link, then press Enter" hint="Paste a full image link, like https://example.com/photo.jpg" check={safeImageUrl} onSubmit={(url) => api.patch(block.id, { url })} />;
      return (
        <figure className="bk-figure">
          {broken ? <div className="bk-broken">This image couldn’t be loaded. Check the link.</div> : <img src={src} alt={block.caption || ''} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
          <input className="bk-caption" aria-label="Image caption" value={block.caption || ''} placeholder="Add a caption" maxLength={160} readOnly={readOnly}
            onChange={(e) => api.patch(block.id, { caption: e.target.value })} />
        </figure>
      );
    }
    case 'video': {
      const vid = youtubeId(block.url);
      if (!vid) return readOnly ? null : <EmbedForm label="YouTube link" placeholder="Paste a YouTube link, then press Enter" hint="Paste a YouTube link, like https://www.youtube.com/watch?v=…" check={(v) => (youtubeId(v) ? `https://www.youtube.com/watch?v=${youtubeId(v)}` : '')} onSubmit={(url) => api.patch(block.id, { url })} />;
      return (
        <div className="bk-video">
          <iframe src={`https://www.youtube-nocookie.com/embed/${vid}`} title="YouTube video" loading="lazy" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" />
        </div>
      );
    }
    case 'page':
      return (
        <button type="button" className={`bk-pagelink ${pg ? 'is-gone' : ''}`} onClick={() => !pg && api.openPage(block.pageId)}>
          <span className="bk-pagelink-icon">{pg ? '⚠️' : pi || '📄'}</span>
          <span className="bk-pagelink-title">{pg ? 'Page not found or in Trash' : pt || 'Untitled'}</span>
        </button>
      );
    case 'toc':
      return (
        <nav className="bk-tocnav" aria-label="Table of contents">
          {heads && heads.length ? heads.map((h) => (
            <button key={h.id} type="button" style={{ paddingLeft: (h.level - 1) * 16 }} onClick={() => api.scrollTo(h.id)}>{h.text}</button>
          )) : <span className="bk-toc-empty">Add headings to build the table of contents.</span>}
        </nav>
      );
    default: return null;
  }
}

const Block = memo(function Block({ block, num, only, readOnly, api, dropWhere, pt, pi, pg, heads }) {
  const rich = isRich(block.type);
  const cls = ['bk', `bk-t-${block.type}`];
  if (block.type === 'todo' && block.checked) cls.push('is-done');
  if (dropWhere) cls.push(`drop-${dropWhere}`);
  const ph = PLACEHOLDER[block.type];
  return (
    <div className={cls.join(' ')} data-bid={block.id} style={{ '--ind': block.indent }} data-only={only ? '' : undefined}
      onDragOver={(e) => api.dragOver(e, block.id)} onDrop={(e) => api.drop(e, block.id)}>
      {!readOnly && (
        <div className="bk-gutter">
          <button type="button" className="bk-add" tabIndex={-1} aria-label="Add a block below" title="Click to add a block below" onClick={() => api.addBelow(block.id)}><Plus size={16} /></button>
          <button type="button" className="bk-grip" tabIndex={-1} draggable aria-label="Drag to move, click for options" title="Drag to move, click for options"
            onDragStart={(e) => api.dragStart(e, block.id)} onDragEnd={api.dragEnd} onClick={(e) => api.openMenu(block.id, e.currentTarget)}><GripVertical size={16} /></button>
        </div>
      )}
      <div className={`bk-body ${block.color ? `tc-${block.color}` : ''} ${block.bg ? `bgc-${block.bg}` : ''}`}>
        {rich && (
          <>
            <Marker block={block} num={num} api={api} readOnly={readOnly} />
            <Editable id={block.id} html={block.html || ''} placeholder={ph} readOnly={readOnly} api={api} />
          </>
        )}
        {block.type === 'code' && <CodeBox block={block} readOnly={readOnly} api={api} />}
        {!rich && block.type !== 'code' && (
          <div className="bk-media" tabIndex={-1} data-focusable onKeyDown={(e) => api.mediaKey(e, block.id)}>
            <MediaBody block={block} readOnly={readOnly} api={api} pt={pt} pi={pi} pg={pg} heads={heads} />
          </div>
        )}
      </div>
    </div>
  );
});

/* ---------- floating UI ---------- */

function SlashMenu({ menu, onPick, onHover }) {
  const items = filterItems(menu.query);
  const ref = useRef(null);
  useEffect(() => { ref.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }, [menu.index, menu.query]);
  const pos = place(menu.rect, 300, Math.min(items.length * 52 + 12, 340));
  return createPortal(
    <div className="pg-pop pg-slash" ref={ref} style={pos} role="listbox" aria-label="Insert a block" onMouseDown={(e) => e.preventDefault()}>
      {items.map((t, i) => (
        <button key={t.type} type="button" role="option" aria-selected={i === menu.index} className={`pg-slash-item ${i === menu.index ? 'is-active' : ''}`}
          onMouseEnter={() => onHover(i)} onClick={() => onPick(t.type)}>
          <span className="pg-glyph">{t.glyph}</span>
          <span><strong>{t.label}</strong><small>{t.desc}</small></span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

function BlockMenu({ menu, block, onClose, actions }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(null);
  useDismiss(ref, onClose);
  const pos = place({ left: menu.rect.right + 6, bottom: menu.rect.top, top: menu.rect.top }, 240, 330);
  const canTurn = block && (isRich(block.type) || block.type === 'code');
  const canColor = block && isRich(block.type);
  return createPortal(
    <div className="pg-pop pg-bmenu" ref={ref} style={pos} role="menu" aria-label="Block options">
      <button type="button" role="menuitem" className="pg-mi" onClick={() => { actions.remove(); onClose(); }}><Trash2 size={15} /> Delete</button>
      {block?.type !== 'page' && <button type="button" role="menuitem" className="pg-mi" onClick={() => { actions.duplicate(); onClose(); }}><CopyPlus size={15} /> Duplicate</button>}
      {canTurn && <button type="button" role="menuitem" className="pg-mi" aria-expanded={open === 'turn'} onClick={() => setOpen(open === 'turn' ? null : 'turn')}><span className="pg-mi-g">↻</span> Turn into <ChevronRight size={14} className="pg-mi-end" /></button>}
      {open === 'turn' && (
        <div className="pg-sub">
          {TURN_INTO.map((t) => <button key={t.type} type="button" role="menuitem" className={`pg-mi ${block.type === t.type ? 'is-on' : ''}`} onClick={() => { actions.turn(t.type); onClose(); }}><span className="pg-glyph sm">{t.glyph}</span>{t.label}</button>)}
        </div>
      )}
      {canColor && <button type="button" role="menuitem" className="pg-mi" aria-expanded={open === 'color'} onClick={() => setOpen(open === 'color' ? null : 'color')}><span className="pg-mi-g">A</span> Color <ChevronRight size={14} className="pg-mi-end" /></button>}
      {open === 'color' && (
        <div className="pg-sub">
          <div className="pg-sub-h">Text color</div>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { actions.color('color', null); onClose(); }}><span className="pg-sw">A</span> Default</button>
          {TEXT_COLORS.map((c) => <button key={c} type="button" role="menuitem" className={`pg-mi ${block.color === c ? 'is-on' : ''}`} onClick={() => { actions.color('color', c); onClose(); }}><span className={`pg-sw tc-${c}`}>A</span>{COLOR_LABEL(c)}</button>)}
          <div className="pg-sub-h">Background</div>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { actions.color('bg', null); onClose(); }}><span className="pg-sw" /> Default</button>
          {TEXT_COLORS.map((c) => <button key={c} type="button" role="menuitem" className={`pg-mi ${block.bg === c ? 'is-on' : ''}`} onClick={() => { actions.color('bg', c); onClose(); }}><span className={`pg-sw bgc-${c}`} />{COLOR_LABEL(c)}</button>)}
        </div>
      )}
    </div>,
    document.body,
  );
}

function SelectionToolbar({ state, linkEdit, onFormat, onColor, onLinkOpen, onLinkSubmit, onLinkCancel, toolbarRef }) {
  const { rect, formats } = state;
  const [colors, setColors] = useState(false);
  const [draft, setDraft] = useState(formats.link || '');
  const width = linkEdit ? 340 : 300;
  const left = Math.min(Math.max(width / 2 + 8, rect.left + rect.width / 2), window.innerWidth - width / 2 - 8);
  const above = rect.top > 64;
  const style = { left, top: above ? rect.top - 8 : rect.bottom + 8, transform: `translate(-50%, ${above ? '-100%' : '0'})` };
  const btn = (key, label, content, on) => (
    <button type="button" key={key} className={`pg-tb ${on ? 'on' : ''}`} aria-label={label} title={label} aria-pressed={Boolean(on)} onClick={() => onFormat(key)}>{content}</button>
  );
  return createPortal(
    <div className="pg-pop pg-toolbar" ref={toolbarRef} style={style} role="toolbar" aria-label="Text formatting" onMouseDown={(e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); }}>
      {linkEdit ? (
        <form className="pg-linkform" onSubmit={(e) => { e.preventDefault(); onLinkSubmit(draft); }}>
          <input autoFocus value={draft} placeholder="Paste a link, then press Enter" aria-label="Link address" onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onLinkCancel(); } }} />
          <button type="submit" className="pg-go">{draft.trim() ? 'Apply' : 'Remove'}</button>
          <button type="button" className="pg-tb" aria-label="Cancel" onClick={onLinkCancel}><X size={14} /></button>
        </form>
      ) : (
        <>
          {btn('bold', 'Bold (Ctrl+B)', <b>B</b>, formats.bold)}
          {btn('italic', 'Italic (Ctrl+I)', <i>I</i>, formats.italic)}
          {btn('underline', 'Underline (Ctrl+U)', <u>U</u>, formats.underline)}
          {btn('strikeThrough', 'Strikethrough (Ctrl+Shift+S)', <s>S</s>, formats.strike)}
          {btn('code', 'Code (Ctrl+E)', <span className="pg-mono">{'</>'}</span>, formats.code)}
          <button type="button" className={`pg-tb ${formats.link ? 'on' : ''}`} aria-label="Link (Ctrl+K)" title="Link (Ctrl+K)" onClick={onLinkOpen}>🔗</button>
          <span className="pg-tb-sep" aria-hidden="true" />
          <button type="button" className={`pg-tb ${colors ? 'on' : ''}`} aria-label="Colors" title="Colors" aria-expanded={colors} onClick={() => setColors((c) => !c)}><span className="pg-tb-a">A</span><ChevronRight size={12} className={colors ? 'rot' : ''} /></button>
          {colors && (
            <div className="pg-colors" role="group" aria-label="Colors">
              <div className="pg-sub-h">Text</div>
              <div className="pg-swatches">
                <button type="button" className="pg-sw-btn" aria-label="Default text color" onClick={() => { onColor('tc', null); setColors(false); }}><span className="pg-sw">A</span></button>
                {TEXT_COLORS.map((c) => <button key={c} type="button" className="pg-sw-btn" aria-label={`${COLOR_LABEL(c)} text`} onClick={() => { onColor('tc', c); setColors(false); }}><span className={`pg-sw tc-${c}`}>A</span></button>)}
              </div>
              <div className="pg-sub-h">Highlight</div>
              <div className="pg-swatches">
                <button type="button" className="pg-sw-btn" aria-label="No highlight" onClick={() => { onColor('hl', null); setColors(false); }}><span className="pg-sw" /></button>
                {TEXT_COLORS.map((c) => <button key={c} type="button" className="pg-sw-btn" aria-label={`${COLOR_LABEL(c)} highlight`} onClick={() => { onColor('hl', c); setColors(false); }}><span className={`pg-sw hl-${c}`} /></button>)}
              </div>
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

/* ---------- the editor ---------- */

const BlockEditor = forwardRef(function BlockEditor({ pageId, initial, readOnly = false, getPageInfo, onCommit, onCreateChild, onOpenPage, onRemovePageBlock }, ref) {
  const rootRef = useRef(null);
  const toolbarRef = useRef(null);
  const [blocks, setBlocks] = useState(() => ensureTrailing(initial && initial.length ? initial : [newBlock('text')]));
  const blocksRef = useRef(blocks);
  const pending = useRef(null);
  const hist = useRef({ past: [], future: [], key: null, at: 0 });
  const timer = useRef(null);
  const dirty = useRef(false);
  const focused = useRef(null);
  const dragId = useRef(null);
  const savedRange = useRef(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const [menu, setMenu] = useState(null); // slash menu { id, query, rect, index }
  const menuRef = useRef(null);
  menuRef.current = menu;
  const [blockMenu, setBlockMenu] = useState(null); // { id, rect }
  const [iconPick, setIconPick] = useState(null); // { id, rect }
  const [drop, setDrop] = useState(null); // { id, where }
  const [toolbar, setToolbar] = useState(null);
  const [linkEdit, setLinkEdit] = useState(false);

  /* --- saving + history --- */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (dirty.current) { dirty.current = false; onCommitRef.current?.(pageId, blocksRef.current); }
  }, [pageId]);
  useEffect(() => () => flush(), [flush]);

  const commit = useCallback((next, { key } = {}) => {
    const prev = blocksRef.current;
    if (next === prev) return;
    const h = hist.current;
    const now = Date.now();
    if (!(key && h.key === key && now - h.at < 1000 && h.past.length)) {
      h.past.push({ blocks: prev, focus: focused.current });
      if (h.past.length > 150) h.past.shift();
    }
    h.key = key || null;
    h.at = now;
    h.future = [];
    blocksRef.current = next;
    setBlocks(next);
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 350);
  }, [flush]);

  const restore = useCallback((snap) => {
    blocksRef.current = snap.blocks;
    setBlocks(snap.blocks);
    hist.current.key = null;
    pending.current = { id: snap.focus && snap.blocks.some((b) => b.id === snap.focus) ? snap.focus : snap.blocks[snap.blocks.length - 1].id, pos: 'end' };
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 350);
  }, [flush]);

  const undo = useCallback(() => {
    const h = hist.current;
    const snap = h.past.pop();
    if (!snap) return;
    h.future.push({ blocks: blocksRef.current, focus: focused.current });
    restore(snap);
  }, [restore]);
  const redo = useCallback(() => {
    const h = hist.current;
    const snap = h.future.pop();
    if (!snap) return;
    h.past.push({ blocks: blocksRef.current, focus: focused.current });
    restore(snap);
  }, [restore]);

  /* --- focus --- */
  const applyFocus = useCallback((f) => {
    const row = rootRef.current?.querySelector(`[data-bid="${f.id}"]`);
    const el = row && (row.querySelector('[data-edit]') || row.querySelector('[data-focusable]'));
    if (!el) return;
    el.focus();
    if (el.dataset.edit === 'rich') {
      if (f.x != null) caretAtX(el, f.x, f.pos === 'top');
      else setCaret(el, f.pos === 'start' ? 0 : f.pos === 'end' || f.pos == null ? Infinity : f.pos);
      if (f.insert) document.execCommand('insertText', false, f.insert);
      if (f.slash) setMenu({ id: f.id, query: '', rect: caretRect(), index: 0 });
    } else if (el.tagName === 'TEXTAREA') {
      const n = f.pos === 'start' ? 0 : f.pos === 'end' || f.pos == null ? el.value.length : f.pos;
      el.setSelectionRange(n, n);
    }
  }, []);
  useLayoutEffect(() => {
    const f = pending.current;
    if (!f) return;
    pending.current = null;
    applyFocus(f);
  });
  const queueFocus = (f) => { pending.current = f; };

  const blockOf = (id) => blocksRef.current.find((b) => b.id === id);
  const visibleList = () => { const bs = blocksRef.current; const hid = hiddenIds(bs); return bs.filter((b) => !hid.has(b.id)); };
  const neighbor = (id, dir) => { const v = visibleList(); return v[v.findIndex((b) => b.id === id) + dir]; };
  const elOf = (id) => rootRef.current?.querySelector(`[data-bid="${id}"] [data-edit="rich"]`);
  const patch = (id, fields, opts) => commit(blocksRef.current.map((b) => (b.id === id ? (typeof fields === 'function' ? fields(b) : { ...b, ...fields }) : b)), opts);
  const sync = (el) => el.dispatchEvent(new Event('input', { bubbles: true }));

  /* --- structure --- */
  function shiftSubtree(id, delta) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    const end = subtreeEnd(bs, i);
    commit(bs.map((b, j) => (j >= i && j <= end ? { ...b, indent: Math.min(MAX_INDENT, Math.max(0, b.indent + delta)) } : b)));
  }
  function indentBlock(id) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    const max = i > 0 ? bs[i - 1].indent + 1 : 0;
    if (bs[i].indent < Math.min(max, MAX_INDENT)) shiftSubtree(id, 1);
  }
  function outdentBlock(id) { if (blockOf(id).indent > 0) shiftSubtree(id, -1); }

  function removeBlocks(id) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    if (i < 0) return;
    const end = subtreeEnd(bs, i);
    bs.slice(i, end + 1).forEach((b) => { if (b.type === 'page' && b.pageId) onRemovePageBlock?.(b.pageId); });
    const focusId = (bs[i - 1] || bs[end + 1])?.id;
    commit(ensureTrailing([...bs.slice(0, i), ...bs.slice(end + 1)]));
    if (focusId) queueFocus({ id: focusId, pos: 'end' });
  }
  function duplicateBlock(id) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    const end = subtreeEnd(bs, i);
    const copies = bs.slice(i, end + 1).map((b) => ({ ...b, id: uid() }));
    commit([...bs.slice(0, end + 1), ...copies, ...bs.slice(end + 1)]);
    queueFocus({ id: copies[0].id, pos: 'end' });
  }
  function insertTextAfter(id, html = '') {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    const nb = newBlock('text', { html, indent: bs[i].indent });
    commit([...bs.slice(0, subtreeEnd(bs, i) + 1), nb, ...bs.slice(subtreeEnd(bs, i) + 1)]);
    return nb;
  }

  // Turn the block into `type`, or add a new one below when the type holds no text.
  function makeBlock(id, type, html) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === id);
    const b = { ...bs[i], html };
    if (isRich(type) || type === 'code') {
      commit([...bs.slice(0, i), retype(b, type), ...bs.slice(i + 1)]);
      queueFocus({ id, pos: 'end' });
      return;
    }
    let nb;
    if (type === 'page') nb = newBlock('page', { pageId: onCreateChild?.() ?? null, indent: b.indent });
    else nb = newBlock(type, { indent: b.indent });
    const empty = b.type === 'text' && !plainFromHtml(html);
    const head = empty ? bs.slice(0, i) : [...bs.slice(0, i), b];
    const list = ensureTrailing([...head, nb, ...bs.slice(i + 1)]);
    // a divider/page/toc needs a text line after it to keep typing
    const at = list.findIndex((x) => x.id === nb.id);
    const trailing = (nb.type === 'divider' || nb.type === 'toc' || nb.type === 'page') ? list[at + 1] : null;
    commit(list);
    if (trailing) queueFocus({ id: trailing.id, pos: 'start' });
    else if (nb.type !== 'image' && nb.type !== 'video') queueFocus({ id: nb.id });
    if (type === 'page' && nb.pageId) { flush(); onOpenPage?.(nb.pageId); }
  }

  function pickSlash(type) {
    const m = menuRef.current;
    if (!m || !type) { setMenu(null); return; }
    setMenu(null);
    const el = elOf(m.id);
    if (!el) return;
    const caret = caretOffset(el);
    const n = m.query.length + 1;
    if (caret >= n) rangeFromOffsets(el, caret - n, caret).deleteContents();
    const html = el.innerHTML === '<br>' ? '' : clean(el.innerHTML);
    el.__html = html; // the DOM is already right; don't let the state round-trip rewrite it
    makeBlock(m.id, type, html);
  }

  /* --- typing --- */
  function input(e, id) {
    const el = e.currentTarget;
    const b = blockOf(id);
    if (!b) return el.innerHTML;
    if (el.textContent === '' && el.innerHTML !== '') el.innerHTML = '';
    const data = e.nativeEvent.data;
    const text = el.textContent.replace(/ /g, ' ');

    if (b.type === 'text') {
      // "# ", "- ", "1. ", "[] ", "> ", '" ' typed at the very start of a block turn it into that block type
      const pre = data === ' ' ? textBeforeCaret(el).replace(/\u00a0/g, ' ') : '';
      const md = pre ? detectMarkdown(pre) : null;
      if (md && md.rest === '') {
        rangeFromOffsets(el, 0, caretOffset(el)).deleteContents();
        const html = el.textContent === '' ? '' : clean(el.innerHTML);
        if (!html) el.innerHTML = '';
        commit(blocksRef.current.map((x) => (x.id === id ? retype({ ...x, html, ...(md.extra || {}) }, md.type) : x)));
        queueFocus({ id, pos: 'start' });
        return html;
      }
      if (text === '---' || text === '***') {
        const bs = blocksRef.current;
        const i = bs.findIndex((x) => x.id === id);
        const nb = newBlock('text', { indent: b.indent });
        el.innerHTML = '';
        commit([...bs.slice(0, i), { id, type: 'divider', indent: b.indent }, nb, ...bs.slice(i + 1)]);
        queueFocus({ id: nb.id, pos: 'start' });
        return '';
      }
      if (text === '```') {
        el.innerHTML = '';
        commit(blocksRef.current.map((x) => (x.id === id ? retype({ ...x, html: '' }, 'code') : x)));
        queueFocus({ id, pos: 'start' });
        return '';
      }
    }
    if (data && '*_~`'.includes(data)) applyInlineMarkdown(el);

    // slash menu
    const before = textBeforeCaret(el).replace(/ /g, ' ');
    const m = /(?:^|\s)\/([\w\- ]{0,20})$/.exec(before);
    if (m && filterItems(m[1]).length) setMenu({ id, query: m[1], rect: caretRect(), index: 0 });
    else if (menuRef.current) setMenu(null);

    const html = clean(el.innerHTML);
    patch(id, { html }, { key: `t:${id}` });
    return html;
  }

  function enter(e, b, el) {
    e.preventDefault();
    const bs = blocksRef.current;
    const i = bs.findIndex((x) => x.id === b.id);
    const empty = el.textContent === '';
    if (empty && b.type === 'text' && b.indent > 0) { shiftSubtree(b.id, -1); queueFocus({ id: b.id, pos: 'end' }); return; }
    if (empty && LISTY.has(b.type)) {
      if (b.indent > 0) shiftSubtree(b.id, -1);
      else patch(b.id, (x) => retype(x, 'text'));
      queueFocus({ id: b.id, pos: 'end' });
      return;
    }
    const { before, after } = splitAtCaret(el);
    if (before === '' && after !== '') {
      // caret at the very start: push this block down by adding an empty one above
      const above = newBlock(KEEP_ON_ENTER.has(b.type) ? b.type : 'text', { indent: b.indent });
      commit([...bs.slice(0, i), above, ...bs.slice(i)]);
      queueFocus({ id: b.id, pos: 'start' });
      return;
    }
    const hasChild = bs[i + 1] && bs[i + 1].indent > b.indent;
    let type = KEEP_ON_ENTER.has(b.type) ? b.type : 'text';
    let indent = b.indent;
    let at = i + 1;
    if (b.type === 'toggle') {
      if (b.open === false) at = subtreeEnd(bs, i) + 1;
      else { type = 'text'; indent = b.indent + 1; }
    } else if (hasChild) indent = b.indent + 1;
    const nb = newBlock(type, { indent, html: after });
    commit([...bs.slice(0, i), { ...b, html: before }, ...bs.slice(i + 1, at), nb, ...bs.slice(at)]);
    queueFocus({ id: nb.id, pos: 'start' });
  }

  function backspace(e, b, el) {
    if (!isCollapsed() || caretOffset(el) !== 0) return;
    e.preventDefault();
    if (b.type !== 'text') { patch(b.id, (x) => retype(x, 'text')); queueFocus({ id: b.id, pos: 'start' }); return; }
    if (b.indent > 0) { outdentBlock(b.id); return; }
    const prev = neighbor(b.id, -1);
    if (!prev) return;
    const bs = blocksRef.current;
    if (isRich(prev.type)) {
      const merged = (prev.html || '') + (b.html || '');
      commit(bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, html: merged } : x)));
      queueFocus({ id: prev.id, pos: htmlTextLength(prev.html) });
    } else if (el.textContent === '') {
      commit(ensureTrailing(bs.filter((x) => x.id !== b.id)));
      queueFocus({ id: prev.id, pos: 'end' });
    } else applyFocus({ id: prev.id, pos: 'end' });
  }

  function del(e, b, el) {
    if (!isCollapsed() || caretOffset(el) < htmlTextLength(b.html)) return;
    const next = neighbor(b.id, 1);
    if (!next || !isRich(next.type)) return;
    e.preventDefault();
    const bs = blocksRef.current;
    const at = htmlTextLength(b.html);
    commit(bs.filter((x) => x.id !== next.id).map((x) => (x.id === b.id ? { ...x, html: (b.html || '') + (next.html || '') } : x)));
    queueFocus({ id: b.id, pos: at });
  }

  function vertical(e, b, el) {
    if (e.shiftKey || !isCollapsed()) return;
    const up = e.key === 'ArrowUp';
    if (!onEdgeLine(el, up)) return;
    const t = neighbor(b.id, up ? -1 : 1);
    if (!t) return;
    e.preventDefault();
    const x = caretRect()?.left;
    applyFocus(isRich(t.type) && x != null ? { id: t.id, x, pos: up ? 'bottom' : 'top' } : { id: t.id, pos: up ? 'end' : 'start' });
  }
  function horizontal(e, b, el) {
    if (e.shiftKey || !isCollapsed()) return;
    const left = e.key === 'ArrowLeft';
    if (left ? caretOffset(el) !== 0 : caretOffset(el) < htmlTextLength(b.html)) return;
    const t = neighbor(b.id, left ? -1 : 1);
    if (!t) return;
    e.preventDefault();
    applyFocus({ id: t.id, pos: left ? 'end' : 'start' });
  }

  function keyDown(e, id) {
    if (readOnly) return;
    const b = blockOf(id);
    if (!b) return;
    const el = e.currentTarget;
    const mod = e.metaKey || e.ctrlKey;
    const m = menuRef.current;
    if (m && m.id === id) {
      const items = filterItems(m.query);
      if (e.key === 'ArrowDown') { e.preventDefault(); setMenu({ ...m, index: (m.index + 1) % items.length }); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMenu({ ...m, index: (m.index - 1 + items.length) % items.length }); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickSlash(items[m.index]?.type); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMenu(null); return; }
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'k' && !isCollapsed()) { e.preventDefault(); openLink(); }
      else if (k === 'e') { e.preventDefault(); toggleCode(el); sync(el); }
      else if (k === 's' && e.shiftKey) { e.preventDefault(); exec('strikeThrough'); }
      else if (k === 'd') { e.preventDefault(); duplicateBlock(id); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (b.type === 'todo') patch(id, { checked: !b.checked });
        else if (b.type === 'toggle') patch(id, { open: b.open === false });
      }
      return;
    }
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case 'Enter':
        if (e.shiftKey) { e.preventDefault(); exec('insertLineBreak'); } else enter(e, b, el);
        break;
      case 'Tab': e.preventDefault(); if (e.shiftKey) outdentBlock(id); else indentBlock(id); break;
      case 'Backspace': backspace(e, b, el); break;
      case 'Delete': del(e, b, el); break;
      case 'ArrowUp': case 'ArrowDown': vertical(e, b, el); break;
      case 'ArrowLeft': case 'ArrowRight': horizontal(e, b, el); break;
      default: break;
    }
  }

  function codeKey(e, id) {
    if (readOnly) return;
    const ta = e.currentTarget;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Tab') { e.preventDefault(); exec('insertText', '  '); return; }
    if (e.key === 'Escape' || (mod && e.key === 'Enter')) {
      e.preventDefault();
      const next = neighbor(id, 1);
      if (next) applyFocus({ id: next.id, pos: 'start' });
      else { const nb = insertTextAfter(id); queueFocus({ id: nb.id, pos: 'start' }); }
      return;
    }
    if (e.key === 'Backspace' && ta.value === '') { e.preventDefault(); patch(id, (x) => retype(x, 'text')); queueFocus({ id, pos: 'start' }); return; }
    const collapsed = ta.selectionStart === ta.selectionEnd;
    if (e.key === 'ArrowUp' && collapsed && ta.value.lastIndexOf('\n', ta.selectionStart - 1) === -1) {
      const t = neighbor(id, -1);
      if (t) { e.preventDefault(); applyFocus({ id: t.id, pos: 'end' }); }
    } else if (e.key === 'ArrowDown' && collapsed && ta.value.indexOf('\n', ta.selectionEnd) === -1) {
      const t = neighbor(id, 1);
      if (t) { e.preventDefault(); applyFocus({ id: t.id, pos: 'start' }); }
    }
  }

  function mediaKey(e, id) {
    if (readOnly || e.target !== e.currentTarget) return;
    switch (e.key) {
      case 'Backspace': case 'Delete': e.preventDefault(); removeBlocks(id); break;
      case 'Enter': { e.preventDefault(); const nb = insertTextAfter(id); queueFocus({ id: nb.id, pos: 'start' }); break; }
      case 'ArrowUp': case 'ArrowDown': {
        const t = neighbor(id, e.key === 'ArrowUp' ? -1 : 1);
        if (t) { e.preventDefault(); applyFocus({ id: t.id, pos: e.key === 'ArrowUp' ? 'end' : 'start' }); }
        break;
      }
      default: break;
    }
  }

  function paste(e, id) {
    if (readOnly) return;
    e.preventDefault();
    const text = (e.clipboardData.getData('text/plain') || '').replace(/\r/g, '');
    if (!text) return;
    const el = e.currentTarget;
    const b = blockOf(id);
    if (/^https?:\/\/\S+$/.test(text.trim()) && !isCollapsed()) { setLink(text.trim()); return; }
    if (!text.includes('\n')) { exec('insertText', text); return; }
    const { before, after } = splitAtCaret(el);
    const items = text.split('\n').map((line) => {
      const d = detectMarkdown(line);
      return d ? { type: d.type, extra: d.extra, html: escapeHtml(d.rest) } : { type: null, html: escapeHtml(line) };
    });
    const bs = blocksRef.current;
    const i = bs.findIndex((x) => x.id === id);
    const first = items[0];
    const head = before === '' && first.type ? retype({ ...b, html: first.html, ...(first.extra || {}) }, first.type) : { ...b, html: before + first.html };
    const fill = KEEP_ON_ENTER.has(b.type) ? b.type : 'text';
    const rest = items.slice(1).map((it, n, arr) => {
      const last = n === arr.length - 1;
      return retype(newBlock('text', { indent: b.indent, html: last ? it.html + after : it.html, ...(it.extra || {}) }), it.type || fill);
    });
    commit([...bs.slice(0, i), head, ...rest, ...bs.slice(i + 1)]);
    const tail = rest[rest.length - 1];
    queueFocus({ id: tail.id, pos: htmlTextLength(items[items.length - 1].html) });
  }

  /* --- selections spanning several blocks --- */
  function deleteRange({ startId, endId, startOffset, endOffset }) {
    const bs = blocksRef.current;
    const i = bs.findIndex((b) => b.id === startId);
    const j = bs.findIndex((b) => b.id === endId);
    const first = bs[i];
    const last = bs[j];
    if (isRich(first.type)) {
      const head = htmlRemove(first.html, startOffset, Infinity);
      const tail = isRich(last.type) ? htmlRemove(last.html, 0, endOffset) : '';
      commit([...bs.slice(0, i), { ...first, html: head + tail }, ...bs.slice(j + 1)]);
      return { id: first.id, pos: htmlTextLength(head) };
    }
    if (isRich(last.type)) {
      commit([...bs.slice(0, i), { ...last, html: htmlRemove(last.html, 0, endOffset) }, ...bs.slice(j + 1)]);
      return { id: last.id, pos: 'start' };
    }
    const next = ensureTrailing([...bs.slice(0, i), ...bs.slice(j + 1)]);
    commit(next);
    return { id: (next[i] || next[next.length - 1]).id, pos: 'start' };
  }
  function crossKey(e) {
    if (readOnly || e.metaKey || e.ctrlKey || e.altKey) return;
    const range = blockRange(rootRef.current);
    if (!range) return;
    const typed = e.key.length === 1;
    if (!typed && !['Backspace', 'Delete', 'Enter'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = deleteRange(range);
    queueFocus({ ...target, insert: typed ? e.key : undefined });
  }
  function crossCut(e) {
    const range = blockRange(rootRef.current);
    if (readOnly || !range) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', window.getSelection().toString());
    queueFocus(deleteRange(range));
  }

  /* --- block handle: menu, drag and drop --- */
  function dragStart(e, id) {
    dragId.current = id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
    const row = e.currentTarget.closest('.bk');
    if (row) e.dataTransfer.setDragImage(row, 0, 0);
  }
  const dragEnd = () => { dragId.current = null; setDrop(null); };
  function dragOver(e, id) {
    if (!dragId.current) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const where = e.clientY < box.top + box.height / 2 ? 'before' : 'after';
    setDrop((d) => (d && d.id === id && d.where === where ? d : { id, where }));
  }
  function dropOn(e, id) {
    if (!dragId.current) return;
    e.preventDefault();
    const from = dragId.current;
    const where = drop?.where || 'after';
    dragEnd();
    commit(moveBlock(blocksRef.current, from, id, where));
  }

  /* --- inline formatting toolbar --- */
  const activeRich = () => {
    const n = window.getSelection()?.anchorNode;
    const el = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('[data-edit="rich"]');
    return el && rootRef.current?.contains(el) ? el : null;
  };
  function format(cmd) {
    const el = activeRich();
    if (!el) return;
    if (cmd === 'code') { toggleCode(el); sync(el); } else exec(cmd);
    setToolbar((t) => (t ? { ...t, formats: formatState(el) } : t));
  }
  function color(kind, name) {
    const el = activeRich();
    if (!el) return;
    applyColor(kind, name);
    sync(el);
  }
  function openLink() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    savedRange.current = sel.getRangeAt(0).cloneRange();
    setLinkEdit(true);
  }
  function applyLink(url) {
    const r = savedRange.current;
    const el = activeRich() || (r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement)?.closest('[data-edit="rich"]'));
    setLinkEdit(false);
    if (!el || !r) return;
    el.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    setLink(url);
  }
  useEffect(() => {
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root || toolbarRef.current?.contains(document.activeElement)) return;
        const sel = window.getSelection();
        const el = sel && sel.rangeCount && !sel.isCollapsed ? activeRich() : null;
        if (!el || blockRange(root)) { setToolbar(null); setLinkEdit(false); return; }
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        if (!rect.width && !rect.height) { setToolbar(null); return; }
        setToolbar({ rect: { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width }, formats: formatState(el) });
      });
    };
    document.addEventListener('selectionchange', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('selectionchange', update); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); };
  }, []);
  // The slash menu follows the caret when the page scrolls (typing near the bottom scrolls it into view);
  // popovers anchored to a button just close.
  const slashOpen = Boolean(menu);
  const anchoredOpen = Boolean(blockMenu || iconPick);
  useEffect(() => {
    if (!slashOpen && !anchoredOpen) return undefined;
    const onScroll = () => {
      if (anchoredOpen) { setBlockMenu(null); setIconPick(null); }
      if (slashOpen) setMenu((m) => (m ? { ...m, rect: caretRect() || m.rect } : m));
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [slashOpen, anchoredOpen]);

  /* --- api handed to every block (stable identity, always-fresh closures) --- */
  const api = useRef({}).current;
  Object.assign(api, {
    input, keyDown, paste, codeKey, mediaKey, patch, dragStart, dragEnd, dragOver, drop: dropOn,
    click(e) {
      const a = e.target.closest?.('a');
      if (a && (e.ctrlKey || e.metaKey || readOnly)) { e.preventDefault(); window.open(a.href, '_blank', 'noopener,noreferrer'); }
    },
    addBelow(id) {
      const nb = insertTextAfter(id, '/');
      queueFocus({ id: nb.id, pos: 'end', slash: true });
    },
    openMenu(id, btn) { setMenu(null); setBlockMenu({ id, rect: btn.getBoundingClientRect() }); },
    pickIcon(id, btn) { setIconPick({ id, rect: btn.getBoundingClientRect() }); },
    openPage(pid) { flush(); onOpenPage?.(pid); },
    scrollTo(id) { rootRef.current?.querySelector(`[data-bid="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  });

  useImperativeHandle(ref, () => ({
    flush,
    getBlocks: () => blocksRef.current,
    focusFirst: () => applyFocus({ id: blocksRef.current[0].id, pos: 'start' }),
  }), [flush, applyFocus]);

  const hidden = useMemo(() => hiddenIds(blocks), [blocks]);
  const nums = useMemo(() => numbering(blocks), [blocks]);
  const heads = useMemo(() => headings(blocks), [blocks]);
  const only = blocks.length === 1 && blocks[0].type === 'text' && !blocks[0].html;
  const menuBlock = blockMenu ? blocks.find((b) => b.id === blockMenu.id) : null;

  function tailClick() {
    const last = blocksRef.current[blocksRef.current.length - 1];
    if (readOnly) return;
    if (last.type === 'text' && !last.html) applyFocus({ id: last.id, pos: 'end' });
    else { const nb = insertTextAfter(last.id); queueFocus({ id: nb.id, pos: 'start' }); }
  }

  return (
    <div className={`bkr ${readOnly ? 'is-ro' : ''}`} ref={rootRef} onFocus={(e) => { focused.current = e.target.closest?.('[data-bid]')?.dataset.bid || focused.current; }}
      onBlur={(e) => { if (menuRef.current && !rootRef.current?.contains(e.relatedTarget)) setMenu(null); }}
      onKeyDownCapture={crossKey} onCut={crossCut}
      onKeyDown={(e) => {
        const mod = e.metaKey || e.ctrlKey;
        if (!mod || e.altKey || readOnly) return;
        const k = e.key.toLowerCase();
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); } else if (k === 'y') { e.preventDefault(); redo(); }
      }}>
      {blocks.filter((b) => !hidden.has(b.id)).map((b) => {
        const info = b.type === 'page' ? getPageInfo?.(b.pageId) : null;
        return (
          <Block key={b.id} block={b} num={nums[b.id]} only={only} readOnly={readOnly} api={api} dropWhere={drop && drop.id === b.id ? drop.where : null}
            pt={info?.title} pi={info?.icon} pg={info?.gone} heads={b.type === 'toc' ? heads : null} />
        );
      })}
      {!readOnly && <div className="bkr-tail" onClick={tailClick} aria-hidden="true" />}

      {!readOnly && menu && <SlashMenu menu={menu} onPick={pickSlash} onHover={(index) => setMenu((m) => (m ? { ...m, index } : m))} />}
      {!readOnly && blockMenu && menuBlock && (
        <BlockMenu menu={blockMenu} block={menuBlock} onClose={() => setBlockMenu(null)} actions={{
          remove: () => removeBlocks(blockMenu.id),
          duplicate: () => duplicateBlock(blockMenu.id),
          turn: (type) => { patch(blockMenu.id, (x) => retype(x, type)); queueFocus({ id: blockMenu.id, pos: 'end' }); },
          color: (kind, name) => patch(blockMenu.id, (x) => ({ ...x, [kind]: name || undefined })),
        }} />
      )}
      {!readOnly && iconPick && createPortal(
        <div style={{ position: 'fixed', zIndex: 80, ...place(iconPick.rect, 320, 300) }}>
          <EmojiPicker className="is-fixed" onClose={() => setIconPick(null)} onPick={(icon) => patch(iconPick.id, { icon })} />
        </div>,
        document.body,
      )}
      {!readOnly && toolbar && !menu && (
        <SelectionToolbar key={linkEdit ? 'link' : 'bar'} state={toolbar} linkEdit={linkEdit} toolbarRef={toolbarRef} onFormat={format} onColor={color}
          onLinkOpen={openLink} onLinkSubmit={applyLink} onLinkCancel={() => setLinkEdit(false)} />
      )}
    </div>
  );
});

export default BlockEditor;
