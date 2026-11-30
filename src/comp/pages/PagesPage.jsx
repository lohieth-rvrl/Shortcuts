import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight, CopyPlus, Download, FilePlus2, FileText, ImagePlus, Menu, MoreHorizontal, Plus, RotateCcw, Search, Smile, Star, Trash2, X,
} from 'lucide-react';
import BlockEditor from './BlockEditor.jsx';
import { EmojiPicker, useDismiss } from './ui.jsx';
import {
  COVERS, childrenOf, createPage, deleteForever, descendantIds, duplicatePage, emptyTrash, getPage, importOldNotes, movePage, moveToRoot,
  pageTitle, pageToMarkdown, pathTo, restorePage, searchPages, trashPage, trashRoots, uid, updatePageIn,
} from './pageModel.js';
import { safeImageUrl } from '../noteBlocks.js';
import '../../css/pages.css';

const ago = (iso) => {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const coverStyle = (cover) => {
  if (!cover) return null;
  if (COVERS[cover]) return { backgroundImage: COVERS[cover] };
  const url = safeImageUrl(cover);
  return url ? { backgroundImage: `url("${url.replace(/"/g, '%22')}")` } : null;
};

function Pop({ rect, width = 240, height = 320, onClose, children, label }) {
  const ref = useRef(null);
  useDismiss(ref, onClose);
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const top = rect.bottom + 6 + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : rect.bottom + 6;
  return createPortal(
    <div className="pg-pop pg-menu" ref={ref} style={{ left, top, width }} role="menu" aria-label={label}>{children}</div>,
    document.body,
  );
}

function CoverPicker({ onPick, onClose, current }) {
  const ref = useRef(null);
  const [url, setUrl] = useState(COVERS[current] ? '' : current || '');
  const [error, setError] = useState('');
  useDismiss(ref, onClose);
  return (
    <div className="pg-pop pg-cover-pop" ref={ref} role="dialog" aria-label="Choose a cover">
      <div className="pg-cover-grid">
        {Object.entries(COVERS).map(([key, bg]) => (
          <button key={key} type="button" className={`pg-cover-sw ${current === key ? 'on' : ''}`} style={{ backgroundImage: bg }} aria-label={`${key} cover`} onClick={() => { onPick(key); onClose(); }} />
        ))}
      </div>
      <form className="pg-cover-form" onSubmit={(e) => { e.preventDefault(); const safe = safeImageUrl(url); if (safe) { onPick(safe); onClose(); } else setError('Paste a full image link, like https://example.com/cover.jpg'); }}>
        <input value={url} placeholder="Or paste an image link" aria-label="Cover image link" onChange={(e) => { setUrl(e.target.value); setError(''); }} />
        <button type="submit" className="pg-go">Set</button>
      </form>
      {error && <p className="pg-error" role="alert">{error}</p>}
    </div>
  );
}

function TitleInput({ value, onChange, onEnter, readOnly, inputRef }) {
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value, inputRef]);
  return (
    <textarea ref={inputRef} className="pg-title" rows={1} value={value} placeholder="Untitled" aria-label="Page title" readOnly={readOnly} maxLength={200}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === 'ArrowDown') && !e.shiftKey) { e.preventDefault(); onEnter(); } }} />
  );
}

export default function PagesPage({ pages, setPages, activeId, setActiveId, oldNotes, showToast }) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState('page'); // 'page' | 'trash'
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(null); // { kind: 'row'|'page', id, rect }
  const [picker, setPicker] = useState(null); // 'icon' | 'cover'
  const [dragOver, setDragOver] = useState(null); // { id, where } | { root: true }
  const editorRef = useRef(null);
  const titleRef = useRef(null);
  const focusTitle = useRef(null);
  const dragId = useRef(null);

  const live = useMemo(() => pages.filter((p) => !p.trashed), [pages]);
  const active = useMemo(() => {
    const hit = getPage(pages, activeId);
    if (hit) return hit;
    return childrenOf(pages, null)[0] || null;
  }, [pages, activeId]);
  const results = useMemo(() => searchPages(pages, query), [pages, query]);
  const favorites = useMemo(() => live.filter((p) => p.favorite), [live]);
  const trashed = useMemo(() => trashRoots(pages), [pages]);
  const importable = useMemo(() => {
    const done = new Set(pages.map((p) => p.importedFrom).filter(Boolean));
    return (oldNotes || []).filter((n) => n && !done.has(n.id)).length;
  }, [pages, oldNotes]);

  useEffect(() => {
    if (active && focusTitle.current === active.id) { focusTitle.current = null; titleRef.current?.focus(); }
  }, [active]);

  /* --- actions --- */
  const update = useCallback((id, patch) => setPages((prev) => updatePageIn(prev, id, patch)), [setPages]);
  const commitBlocks = useCallback((id, blocks) => setPages((prev) => (prev.some((p) => p.id === id) ? updatePageIn(prev, id, { blocks }) : prev)), [setPages]);

  function open(id) { setActiveId(id); setView('page'); setDrawer(false); }

  function addPage(parentId = null) {
    const page = createPage(parentId);
    setPages((prev) => [...(parentId ? updatePageIn(prev, parentId, { open: true }) : prev), page]);
    focusTitle.current = page.id;
    open(page.id);
    return page.id;
  }
  // Sub-page made from the "/page" command: created under the page being edited; the editor opens it.
  const createChild = useCallback(() => {
    const page = createPage(active?.id ?? null);
    focusTitle.current = page.id;
    setPages((prev) => [...(active ? updatePageIn(prev, active.id, { open: true }) : prev), page]);
    return page.id;
  }, [active, setPages]);

  function trash(id) {
    editorRef.current?.flush();
    const parent = getPage(pages, id)?.parentId ?? null;
    setPages((prev) => trashPage(prev, id));
    if (id === active?.id || descendantIds(pages, id).includes(active?.id)) setActiveId(parent);
    showToast('Moved to Trash');
  }
  function removeForever(id) {
    if (!window.confirm('Delete this page and everything inside it forever? This can’t be undone.')) return;
    setPages((prev) => deleteForever(prev, id));
    if (id === active?.id) setActiveId(null);
  }
  function duplicate(id) {
    editorRef.current?.flush();
    const newId = uid();
    setPages((prev) => duplicatePage(prev, id, newId).pages);
    open(newId);
    showToast('Page duplicated');
  }
  function exportMd(id) {
    const page = getPage(pages, id);
    if (!page) return;
    const liveBlocks = id === active?.id ? editorRef.current?.getBlocks() : null;
    const md = pageToMarkdown(liveBlocks ? { ...page, blocks: liveBlocks } : page, pages);
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pageTitle(page).replace(/[\\/:*?"<>|]+/g, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported as Markdown');
  }
  function importNotes() {
    const { pages: next, added, firstId } = importOldNotes(pages, oldNotes);
    if (!added) return;
    setPages(next);
    if (firstId) open(firstId);
    showToast(`Imported ${added} ${added === 1 ? 'note' : 'notes'}`);
  }

  const getPageInfo = useCallback((id) => {
    const p = getPage(pages, id);
    return p && !p.trashed ? { title: pageTitle(p), icon: p.icon } : { gone: true };
  }, [pages]);

  /* --- sidebar drag and drop --- */
  function rowDragOver(e, id) {
    const from = dragId.current;
    if (!from || from === id || descendantIds(pages, from).includes(id)) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - box.top) / box.height;
    const where = y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
    setDragOver((d) => (d && d.id === id && d.where === where ? d : { id, where }));
  }
  function rowDrop(e, id) {
    const from = dragId.current;
    if (!from) return;
    e.preventDefault();
    const where = dragOver?.where || 'inside';
    dragId.current = null;
    setDragOver(null);
    setPages((prev) => movePage(prev, from, id, where));
  }

  /* --- sidebar rows --- */
  function renderRow(page, depth) {
    const kids = childrenOf(pages, page.id);
    const isActive = active?.id === page.id && view === 'page';
    const drop = dragOver && dragOver.id === page.id ? dragOver.where : null;
    return (
      <li key={page.id} role="treeitem" aria-expanded={kids.length ? Boolean(page.open) : undefined} aria-selected={isActive} aria-level={depth + 1}>
        <div className={`pg-row ${isActive ? 'on' : ''} ${drop ? `drop-${drop}` : ''}`} style={{ paddingLeft: 6 + depth * 14 }} draggable
          onDragStart={(e) => { dragId.current = page.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', page.id); }}
          onDragEnd={() => { dragId.current = null; setDragOver(null); }}
          onDragOver={(e) => rowDragOver(e, page.id)} onDrop={(e) => rowDrop(e, page.id)}>
          <button type="button" className={`pg-caret ${page.open ? 'open' : ''} ${kids.length ? '' : 'dim'}`} aria-label={page.open ? 'Collapse' : 'Expand'} onClick={() => update(page.id, { open: !page.open })}><ChevronRight size={14} /></button>
          <button type="button" className="pg-row-main" onClick={() => open(page.id)} title={pageTitle(page)}>
            <span className="pg-ico">{page.icon || <FileText size={15} />}</span>
            <span className="pg-name">{pageTitle(page)}</span>
          </button>
          <span className="pg-row-actions">
            <button type="button" aria-label={`More options for ${pageTitle(page)}`} onClick={(e) => setMenu({ kind: 'row', id: page.id, rect: e.currentTarget.getBoundingClientRect() })}><MoreHorizontal size={15} /></button>
            <button type="button" aria-label={`Add a page inside ${pageTitle(page)}`} onClick={() => addPage(page.id)}><Plus size={15} /></button>
          </span>
        </div>
        {page.open && (kids.length > 0
          ? <ul role="group" className="pg-tree">{kids.map((k) => renderRow(k, depth + 1))}</ul>
          : <div className="pg-nokids" style={{ paddingLeft: 30 + (depth + 1) * 14 }}>No pages inside</div>)}
      </li>
    );
  }

  /* --- main area --- */
  const crumbs = active ? pathTo(pages, active.id) : [];
  const readOnly = Boolean(active?.trashed);
  const menuPage = menu ? getPage(pages, menu.id) : null;

  const sidebar = (
    <aside className={`pg-side ${drawer ? 'open' : ''}`} aria-label="Pages">
      <div className="pg-side-head">
        <span className="pg-side-title">Pages</span>
        <button type="button" className="pg-new" onClick={() => addPage(null)}><FilePlus2 size={15} /> New page</button>
      </div>
      <label className="pg-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder="Search pages" aria-label="Search pages" onChange={(e) => setQuery(e.target.value)} />
        {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X size={13} /></button>}
      </label>
      <div className="pg-side-scroll">
        {query.trim() ? (
          <ul className="pg-results" aria-label="Search results">
            {results.length === 0 && <li className="pg-none">No pages match “{query.trim()}”.</li>}
            {results.map(({ page, snippet }) => (
              <li key={page.id}>
                <button type="button" className="pg-result" onClick={() => { open(page.id); setQuery(''); }}>
                  <span className="pg-ico">{page.icon || <FileText size={15} />}</span>
                  <span><strong>{pageTitle(page)}</strong>{snippet && <small>{snippet}</small>}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {favorites.length > 0 && (
              <section aria-label="Favorites">
                <h3 className="pg-sec">Favorites</h3>
                <ul className="pg-tree">
                  {favorites.map((p) => (
                    <li key={p.id}>
                      <div className={`pg-row ${active?.id === p.id && view === 'page' ? 'on' : ''}`} style={{ paddingLeft: 24 }}>
                        <button type="button" className="pg-row-main" onClick={() => open(p.id)} title={pageTitle(p)}>
                          <span className="pg-ico">{p.icon || <FileText size={15} />}</span><span className="pg-name">{pageTitle(p)}</span>
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section aria-label="All pages" className={dragOver?.root ? 'drop-root' : ''}
              onDragOver={(e) => { if (dragId.current && e.target === e.currentTarget) { e.preventDefault(); setDragOver({ root: true }); } }}
              onDrop={(e) => { if (dragId.current && dragOver?.root) { e.preventDefault(); const from = dragId.current; dragId.current = null; setDragOver(null); setPages((prev) => moveToRoot(prev, from)); } }}>
              <h3 className="pg-sec">Pages</h3>
              {childrenOf(pages, null).length === 0
                ? <p className="pg-none">No pages yet.</p>
                : <ul role="tree" className="pg-tree">{childrenOf(pages, null).map((p) => renderRow(p, 0))}</ul>}
            </section>
          </>
        )}
      </div>
      <div className="pg-side-foot">
        {importable > 0 && <button type="button" className="pg-foot-btn" onClick={importNotes}><Download size={15} /> Import {importable} old {importable === 1 ? 'note' : 'notes'}</button>}
        <button type="button" className={`pg-foot-btn ${view === 'trash' ? 'on' : ''}`} onClick={() => { setView('trash'); setDrawer(false); }}><Trash2 size={15} /> Trash{trashed.length ? <span className="pg-badge">{trashed.length}</span> : null}</button>
      </div>
    </aside>
  );

  let body;
  if (view === 'trash') {
    body = (
      <div className="pg-doc pg-trash">
        <div className="pg-trash-head">
          <h2>Trash</h2>
          {trashed.length > 0 && <button type="button" className="pg-chip danger" onClick={() => { if (window.confirm('Permanently delete everything in the Trash?')) setPages((prev) => emptyTrash(prev)); }}>Empty Trash</button>}
        </div>
        <p className="pg-hint">Pages in the Trash can be restored, or deleted for good.</p>
        {trashed.length === 0 && <p className="pg-none">Trash is empty.</p>}
        <ul className="pg-trash-list">
          {trashed.map((p) => (
            <li key={p.id}>
              <button type="button" className="pg-trash-open" onClick={() => open(p.id)}><span className="pg-ico">{p.icon || <FileText size={15} />}</span><span><strong>{pageTitle(p)}</strong><small>Deleted {ago(p.trashed)}</small></span></button>
              <button type="button" className="pg-chip" onClick={() => { setPages((prev) => restorePage(prev, p.id)); showToast('Page restored'); }}><RotateCcw size={13} /> Restore</button>
              <button type="button" className="pg-chip danger" onClick={() => removeForever(p.id)}>Delete forever</button>
            </li>
          ))}
        </ul>
      </div>
    );
  } else if (!active) {
    body = (
      <div className="pg-empty">
        <FileText size={40} strokeWidth={1.4} />
        <h2>Create your first page</h2>
        <p>Write, plan and organise in pages that nest inside each other.</p>
        <div className="pg-empty-actions">
          <button type="button" className="pg-go big" onClick={() => addPage(null)}><Plus size={16} /> New page</button>
          {importable > 0 && <button type="button" className="pg-chip" onClick={importNotes}><Download size={14} /> Import {importable} old {importable === 1 ? 'note' : 'notes'}</button>}
        </div>
      </div>
    );
  } else {
    const cover = coverStyle(active.cover);
    body = (
      <>
        {readOnly && (
          <div className="pg-banner" role="status">
            <Trash2 size={15} /> This page is in Trash.
            <button type="button" onClick={() => { setPages((prev) => restorePage(prev, active.id)); showToast('Page restored'); }}>Restore page</button>
            <button type="button" onClick={() => removeForever(active.id)}>Delete forever</button>
          </div>
        )}
        {cover && (
          <div className="pg-cover" style={cover}>
            {!readOnly && (
              <div className="pg-cover-actions">
                <button type="button" onClick={() => setPicker('cover')}>Change cover</button>
                <button type="button" onClick={() => update(active.id, { cover: '' })}>Remove</button>
              </div>
            )}
          </div>
        )}
        <div className={`pg-doc ${active.wide ? 'wide' : ''} ${active.small ? 'small' : ''} font-${active.font || 'default'} ${cover ? 'has-cover' : ''}`}>
          <div className="pg-head">
            {active.icon && (
              <div className="pg-icon-wrap">
                <button type="button" className="pg-icon" disabled={readOnly} aria-label="Change page icon" onClick={() => setPicker('icon')}>{active.icon}</button>
              </div>
            )}
            {!readOnly && (!active.icon || !cover) && (
              <div className="pg-add-row">
                {!active.icon && <button type="button" onClick={() => setPicker('icon')}><Smile size={14} /> Add icon</button>}
                {!cover && <button type="button" onClick={() => setPicker('cover')}><ImagePlus size={14} /> Add cover</button>}
              </div>
            )}
            {picker === 'icon' && !readOnly && (
              <EmojiPicker className="pg-anchor" onClose={() => setPicker(null)} onPick={(icon) => update(active.id, { icon })} onRemove={active.icon ? () => update(active.id, { icon: '' }) : null} />
            )}
            {picker === 'cover' && !readOnly && <CoverPicker current={active.cover} onClose={() => setPicker(null)} onPick={(c) => update(active.id, { cover: c })} />}
            <TitleInput key={active.id} inputRef={titleRef} value={active.title} readOnly={readOnly} onChange={(title) => update(active.id, { title })} onEnter={() => editorRef.current?.focusFirst()} />
          </div>
          <BlockEditor key={`${active.id}:${readOnly}`} ref={editorRef} pageId={active.id} initial={active.blocks} readOnly={readOnly} getPageInfo={getPageInfo}
            onCommit={commitBlocks} onCreateChild={createChild} onOpenPage={open}
            onRemovePageBlock={(pid) => setPages((prev) => (getPage(prev, pid) && !getPage(prev, pid).trashed ? trashPage(prev, pid) : prev))} />
        </div>
      </>
    );
  }

  return (
    <div className="pg">
      {sidebar}
      {drawer && <button type="button" className="pg-scrim" aria-label="Close sidebar" onClick={() => setDrawer(false)} />}
      <section className="pg-main" aria-label="Page">
        <div className="pg-top">
          <button type="button" className="pg-burger" aria-label="Open sidebar" onClick={() => setDrawer(true)}><Menu size={18} /></button>
          <nav className="pg-crumbs" aria-label="Breadcrumb">
            {view === 'trash' ? <span className="pg-crumb cur">Trash</span> : crumbs.map((c, i) => (
              <span key={c.id} className="pg-crumb-wrap">
                {i > 0 && <span className="pg-sep" aria-hidden="true">/</span>}
                <button type="button" className={`pg-crumb ${i === crumbs.length - 1 ? 'cur' : ''}`} aria-current={i === crumbs.length - 1 ? 'page' : undefined} onClick={() => open(c.id)}>
                  <span>{c.icon || '📄'}</span> {pageTitle(c)}
                </button>
              </span>
            ))}
          </nav>
          {view === 'page' && active && !readOnly && (
            <div className="pg-top-actions">
              <span className="pg-edited">Edited {ago(active.updatedAt)}</span>
              <button type="button" className={`pg-icon-btn ${active.favorite ? 'on' : ''}`} aria-pressed={active.favorite} aria-label={active.favorite ? 'Remove from favorites' : 'Add to favorites'} title="Favorite" onClick={() => update(active.id, { favorite: !active.favorite })}><Star size={17} fill={active.favorite ? 'currentColor' : 'none'} /></button>
              <button type="button" className="pg-icon-btn" aria-label="Page options" title="Page options" onClick={(e) => setMenu({ kind: 'page', id: active.id, rect: e.currentTarget.getBoundingClientRect() })}><MoreHorizontal size={18} /></button>
            </div>
          )}
        </div>
        {body}
      </section>

      {menu && menuPage && menu.kind === 'row' && (
        <Pop rect={menu.rect} label="Page actions" height={190} onClose={() => setMenu(null)}>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { update(menuPage.id, { favorite: !menuPage.favorite }); setMenu(null); }}><Star size={15} /> {menuPage.favorite ? 'Remove from favorites' : 'Add to favorites'}</button>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { addPage(menuPage.id); setMenu(null); }}><Plus size={15} /> Add a page inside</button>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { duplicate(menuPage.id); setMenu(null); }}><CopyPlus size={15} /> Duplicate</button>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { exportMd(menuPage.id); setMenu(null); }}><Download size={15} /> Export as Markdown</button>
          <button type="button" role="menuitem" className="pg-mi danger" onClick={() => { trash(menuPage.id); setMenu(null); }}><Trash2 size={15} /> Move to Trash</button>
        </Pop>
      )}
      {menu && menuPage && menu.kind === 'page' && (
        <Pop rect={menu.rect} width={260} height={330} label="Page options" onClose={() => setMenu(null)}>
          <div className="pg-sub-h">Font</div>
          <div className="pg-seg" role="group" aria-label="Font">
            {[['default', 'Default'], ['serif', 'Serif'], ['mono', 'Mono']].map(([k, l]) => (
              <button key={k} type="button" className={`pg-seg-${k} ${(menuPage.font || 'default') === k ? 'on' : ''}`} aria-pressed={(menuPage.font || 'default') === k} onClick={() => update(menuPage.id, { font: k })}>{l}</button>
            ))}
          </div>
          <label className="pg-toggle"><span>Small text</span><input type="checkbox" role="switch" checked={Boolean(menuPage.small)} onChange={(e) => update(menuPage.id, { small: e.target.checked })} /></label>
          <label className="pg-toggle"><span>Full width</span><input type="checkbox" role="switch" checked={Boolean(menuPage.wide)} onChange={(e) => update(menuPage.id, { wide: e.target.checked })} /></label>
          <hr className="pg-hr" />
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { duplicate(menuPage.id); setMenu(null); }}><CopyPlus size={15} /> Duplicate</button>
          <button type="button" role="menuitem" className="pg-mi" onClick={() => { exportMd(menuPage.id); setMenu(null); }}><Download size={15} /> Export as Markdown</button>
          <button type="button" role="menuitem" className="pg-mi danger" onClick={() => { trash(menuPage.id); setMenu(null); }}><Trash2 size={15} /> Move to Trash</button>
        </Pop>
      )}
    </div>
  );
}
