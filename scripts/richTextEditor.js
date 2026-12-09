import { markSpans, renderDocHtml, iconMarkup } from './markdownInline.js';
import { applyMarker, applyLink, linkAt, applySupport, supportAt, applyIcon, iconAt, stripFormatting, toggleList, indentSelection, isListLineAt, insertHorizontalRule } from './markdownToolbarActions.js';
import { attachLabelEditing } from './labelPills.js';
import { attachIconMenu } from './iconPills.js';
import { attachLinkMenu } from './linkPills.js';
import { serialize, serializeWithSelection, placeCaret } from './richEditorMapping.js';
import { renderBlocksHtml, canonBlocks, enterAt, backspaceAt, deleteAt, deleteRange, typeOver, pasteAt, copySlice, htmlToMarkdown, htmlHasStructure } from './richBlocks.js';
import { attachIconPicker, getLucideSvgMarkup, loadLucideNames, paintIcons } from './iconPicker.js';
import { renderTree, applySearch } from './kbTree.js';
import { loadInternalNav, buildInternalTreeNodes, resolveInternalHref, isInternalHrefShape } from './internalPages.js';
import { resolveScope, spliceReplacement, normalizeModelOutput, stripInventedHeadings, createAiUndo, deriveUi, loadAiPrompts, getAvailability, rewrite } from './aiReword.js';
import { loadLabelPalette, paintLabelVars } from './labelPalette.js';

// Toolbar marks: { marker } is the literal markdown delimiter the toolbar
// applies (via the pure markdownToolbarActions transforms); { tags } are the
// rendered HTML tags that mean "this mark is active" (used to light the button
// when the caret sits inside it). Order matters: it is the nesting order used
// when several marks are armed at once (outermost first). Matches the old toolbar.
const MARKS = [
  { key: 'bold', marker: '**', tags: ['strong', 'b'], icon: 'bold', label: 'Bold' },
  { key: 'italic', marker: '*', tags: ['em', 'i'], icon: 'italic', label: 'Italic' },
  { key: 'underline', marker: '^^', tags: ['u'], icon: 'underline', label: 'Underline' },
  { key: 'strike', marker: '~~', tags: ['s', 'strike', 'del'], icon: 'strikethrough', label: 'Strikethrough' },
  { key: 'highlight', marker: '==', tags: ['mark'], icon: 'highlighter', label: 'Highlight' },
  { key: 'code', marker: '`', tags: ['code'], icon: 'code', label: 'Code' },
];

// Block-level list buttons. Unlike MARKS these are never "armed": a collapsed
// caret always sits on a line, so the toggle acts on that line directly instead
// of queuing a format for the next typed text. `tag` is the rendered list
// element that means "the caret is inside this kind" (lights the button).
const LISTS = [
  { key: 'ul', kind: 'ul', tag: 'ul', icon: 'list', label: 'Bulleted list' },
  { key: 'ol', kind: 'ol', tag: 'ol', icon: 'list-ordered', label: 'Numbered list' },
];

// Indent / outdent the current list item(s) by one nesting level. Like LISTS
// these act on the caret's line; they're disabled (greyed) unless the caret sits
// inside a list, since there's nothing to nest otherwise. `dir`: +1 / -1.
const INDENTS = [
  { key: 'outdent', dir: -1, icon: 'indent-decrease', label: 'Decrease indent' },
  { key: 'indent', dir: 1, icon: 'indent-increase', label: 'Increase indent' },
];

// Pure: collapse line breaks (and surrounding whitespace) to single spaces —
// what inline mode does to pasted text, since a table cell can't hold a newline.
export function collapseNewlines(text) {
  return (text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

// opts.inline: single-line cell mode — no list/indent buttons, Enter blocked,
// pasted newlines collapsed. Default (multiline) behaviour is unchanged.
// opts.buttons: allowlist of toolbar button keys (e.g. ['label', 'clear']) —
// only those buttons are built, and native format* input events for the
// excluded marks are blocked. Omitted/empty ⇒ full toolbar.
export function upgradeTextarea(textarea, opts = {}) {
  if (textarea.dataset.rteReady === '1') return; // idempotent
  textarea.dataset.rteReady = '1';
  const inline = opts.inline === true;

  const wrapper = document.createElement('div');
  wrapper.className = 'mb-rte';
  if (inline) wrapper.classList.add('mb-rte--inline');

  const toolbar = document.createElement('div');
  toolbar.className = 'mb-rte__toolbar';

  // Format buttons (left) — a horizontal scroller inside a shadow-painting
  // wrap, so a narrow host (e.g. the code block's annotation popover) never
  // pushes the strip past the toolbar edge; the tabs stay visible.
  const btnGroup = document.createElement('div');
  btnGroup.className = 'mb-rte__btns';
  const btnWrap = document.createElement('div');
  btnWrap.className = 'mb-rte__btnwrap';
  btnWrap.appendChild(btnGroup);
  toolbar.appendChild(btnWrap);

  // Segmented Rich | Markdown tabs (right). Rich is the default editing view.
  const tabs = document.createElement('div');
  tabs.className = 'mb-rte__tabs';
  const richTab = makeTab('Rich', true);
  const mdTab = makeTab('Markdown', false);
  tabs.append(richTab, mdTab);
  toolbar.appendChild(tabs);

  // Editable rendered surface — the WYSIWYG view, visible by default.
  const surface = document.createElement('div');
  surface.className = 'mb-rte__surface';
  surface.contentEditable = 'true';
  surface.setAttribute('role', 'textbox');
  surface.setAttribute('aria-multiline', String(!inline));
  if (textarea.placeholder) surface.dataset.placeholder = textarea.placeholder;

  // The textarea stays the form value / source of truth (raw markdown); hidden
  // in Rich mode, shown in Markdown mode.
  textarea.classList.add('mb-rte__input');

  textarea.parentNode.insertBefore(wrapper, textarea);
  wrapper.appendChild(toolbar);
  wrapper.appendChild(surface);
  wrapper.appendChild(textarea);

  const rte = {
    textarea, surface, toolbar, btnGroup, richTab, mdTab, buttons: [], mode: 'rich', inline,
    // null ⇒ every button; a Set of keys ⇒ restricted toolbar.
    allowed: Array.isArray(opts.buttons) && opts.buttons.length ? new Set(opts.buttons) : null,
    // Google-Docs-style "armed" formatting for the next typed text when there is
    // no selection. `pending` = marks to turn ON (wrap the text); `pendingOff` =
    // marks to turn OFF (escape past the enclosing mark's close), set when you
    // click a mark the caret is already inside. pendingAnchor is the caret offset
    // at arm time, so a later selectionchange tells typing-here from navigating-away.
    pending: new Set(), pendingOff: new Set(), pendingAnchor: 0,
  };

  buildButtons(rte);
  wireToolbarScroll(btnWrap, btnGroup);
  attachLinkPopover(rte);
  attachIconPopover(rte);
  if (!inline) attachAiPopover(rte);
  buildTabs(rte);
  rte.labelEdit = attachLabelEditing(rte, { applyResult, syncFromSurface, currentSelection, refresh: refreshActiveStates, armed: isArmed });
  attachSurfaceEvents(rte);
  attachSelectionTracking(rte);
  setMode(rte, 'rich', { focus: false }); // initial render, no focus steal during hydration

  // A caller may have disabled the raw textarea before the upgrade ran (e.g.
  // the step-admonition title, disabled synchronously at form setup while
  // hydration is still in flight) — carry that state onto the surface.
  if (textarea.disabled) applyRteDisabled(rte, true);
  else if (textarea.readOnly) applyRteDisabled(rte, true, { readOnly: true });

  if (inline) {
    // Markdown view: the raw textarea must obey the same single-line rule.
    textarea.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) e.preventDefault(); });
    textarea.addEventListener('paste', e => {
      e.preventDefault();
      const text = collapseNewlines((e.clipboardData || window.clipboardData).getData('text/plain'));
      textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  wrapper._rte = rte; // expose for tests / later wiring
  return rte;
}

/**
 * The editor without its box: makes an element that is already on the page the
 * rich surface (the Knowledge Base page editor). There is no Rich | Markdown
 * switch, no visible textarea and no fixed toolbar: `rte.textarea` is a
 * detached value store that fires `input` on every change, exactly as the form
 * editor's does.
 *
 * The format buttons live in a bar that floats over highlighted text and is
 * gone when nothing is highlighted. The two buttons that insert rather than
 * format (horizontal rule, icon) are not in it: typing `/` in the text opens
 * an insert menu at the caret (attachSlashMenu). The link / label / icon / AI
 * popovers open at the text too. All of it sits in one `.mb-rte-float` host on
 * body; `destroy()` removes it and the document listeners. The surface keeps
 * its own listeners, so the caller replaces the element when it is done.
 *
 * `inline` is the single-line flavour (a title, a table cell): no lists, rules
 * or AI rewrite, and no line breaks. `buttons` restricts the bar and the menu
 * to those keys, as upgradeTextarea's `buttons` does.
 *
 * @param {HTMLElement} surface
 * @param {{ value?: string, placeholder?: string, inline?: boolean, buttons?: string[]|null }} opts
 */
export function attachRichSurface(surface, { value = '', placeholder = '', inline = false, buttons = null } = {}) {
  const textarea = document.createElement('textarea');
  // Multi-line text is edited as the page draws it: a <p> per paragraph, real
  // lists, and the keys that change that structure worked out on the markdown
  // (richBlocks.js). The surface says so itself, for everything that reads it.
  const blocks = !inline;
  textarea.value = blocks ? canonBlocks(value).value : value;
  if (blocks) surface.setAttribute('data-mb-blocks', '');

  surface.contentEditable = 'true';
  surface.setAttribute('role', 'textbox');
  surface.setAttribute('aria-multiline', String(!inline));
  if (placeholder) surface.dataset.placeholder = placeholder;

  const host = document.createElement('div');
  host.className = 'mb-rte-float';
  host.hidden = true;
  const toolbar = document.createElement('div');
  toolbar.className = 'mb-rte-float__bar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Text formatting');
  host.appendChild(toolbar);
  document.body.appendChild(host);

  const rte = {
    textarea, surface, toolbar, btnGroup: toolbar,
    richTab: makeTab('Rich', true), mdTab: makeTab('Markdown', false), // never mounted
    buttons: [], mode: 'rich', inline, blocks,
    allowed: Array.isArray(buttons) && buttons.length ? new Set(buttons) : null,
    // Insert-only buttons: offered by the slash menu, not the selection bar.
    skip: new Set(FLOAT_BAR_SKIPS),
    pending: new Set(), pendingOff: new Set(), pendingAnchor: 0,
    cleanups: [],
  };

  buildButtons(rte);
  // Links and icons are chosen from pills floating by the text (linkPills.js,
  // iconPills.js), not a popover.
  rte.linkMenu = attachLinkMenu(rte, { applyResult, currentSelection, clearArmed });
  rte.openLinkPopover = () => { rte.iconMenu?.close(); rte.linkMenu.open(); };
  rte.iconMenu = attachIconMenu(rte, { applyResult, currentSelection, clearArmed });
  rte.openIconPopover = () => { rte.linkMenu.close(); rte.iconMenu.open(); };
  if (!inline) attachAiPopover(rte);
  attachFloat(rte, host);
  attachSlashMenu(rte, host); // before the surface's own key handling: the open menu takes Enter / Escape
  rte.labelEdit = attachLabelEditing(rte, { applyResult, syncFromSurface, currentSelection, refresh: refreshActiveStates, armed: isArmed });
  attachSurfaceEvents(rte);
  attachSelectionTracking(rte);
  setMode(rte, 'rich', { focus: false });

  rte.destroy = () => {
    rte.destroyed = true;
    rte.cleanups.forEach(fn => fn());
    rte.cleanups.length = 0;
    rte.buttons.length = 0;
    host.remove();
    surface.removeAttribute('data-mb-blocks');
  };
  return rte;
}

// ── Floating bar (attachRichSurface) ─────────────────────────────────────────
// One host on body holds the selection bar, the insert menu and the popovers,
// stacked; at most one of the three shows at a time:
//   popover  a link / label / icon / AI popover is open → under the text
//   menu     the slash menu is open                      → under the caret
//   bar      text is highlighted in the surface          → over the highlight
// The host is placed in page px (it scrolls with the text). Where the text is
// gets remembered while the selection is in the surface, because a popover's
// own field takes the selection with it.

const FLOAT_BAR_SKIPS = ['hr', 'icon'];
const FLOAT_GAP = 8;
const FLOAT_EDGE = 8;

const setHidden = (el, hidden) => { if (el.hidden !== hidden) el.hidden = hidden; };

// The selection's box in the window, or null. A collapsed caret at the start
// of an empty line has no box of its own: the element it sits in stands in.
function selectionBox(sel) {
  const range = sel.getRangeAt(0);
  let box = range.getBoundingClientRect();
  if (!box.width && !box.height) box = range.getClientRects()[0] ?? null;
  if (!box || (!box.width && !box.height)) {
    const node = range.startContainer;
    const el = node.nodeType === 1 ? (node.childNodes[range.startOffset]?.nodeType === 1 ? node.childNodes[range.startOffset] : node) : node.parentElement;
    const r = el?.getBoundingClientRect();
    if (!r) return null;
    const line = parseFloat(getComputedStyle(el).lineHeight) || r.height;
    box = { left: r.left, right: r.left, top: r.top, bottom: r.top + Math.min(line, r.height || line) };
  }
  return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
}

function attachFloat(rte, host) {
  const { surface, toolbar: bar } = rte;
  const f = rte.float = { host, at: null, range: null, down: false, sync: null, closeMenu: null, menuOpen: () => false };
  const popovers = [...host.querySelectorAll(':scope > .mb-rte__popover')];
  const popoverOpen = () => popovers.some(p => !p.hidden);

  // Indent / outdent only do anything inside a list: out of one they are left
  // out of the bar instead of sitting there greyed.
  rte.buttons.forEach(b => { if (b._indent) b.classList.add('--only-enabled'); });

  const surfaceSelection = () => {
    const sel = window.getSelection();
    return sel && sel.rangeCount && surface.contains(sel.anchorNode) && surface.contains(sel.focusNode) ? sel : null;
  };

  // Remember where the text is (page px) and the range itself, while we can.
  const capture = () => {
    const sel = surfaceSelection();
    if (!sel) return null;
    const box = selectionBox(sel);
    if (box) f.at = { left: box.left + window.scrollX, right: box.right + window.scrollX, top: box.top + window.scrollY, bottom: box.bottom + window.scrollY };
    f.range = sel.getRangeAt(0).cloneRange();
    return sel;
  };

  const place = above => {
    const w = host.offsetWidth;
    const h = host.offsetHeight;
    const r = { left: f.at.left - window.scrollX, right: f.at.right - window.scrollX, top: f.at.top - window.scrollY, bottom: f.at.bottom - window.scrollY };
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    let x = above ? (r.left + r.right) / 2 - w / 2 : r.left;
    x = Math.max(FLOAT_EDGE, Math.min(x, vw - w - FLOAT_EDGE));
    let y;
    if (above) {
      y = r.top - h - FLOAT_GAP;
      if (y < FLOAT_EDGE) y = r.bottom + FLOAT_GAP;
    } else {
      y = r.bottom + FLOAT_GAP;
      if (y + h > vh - FLOAT_EDGE && r.top - h - FLOAT_GAP >= FLOAT_EDGE) y = r.top - h - FLOAT_GAP;
    }
    host.style.left = `${Math.round(x + window.scrollX)}px`;
    host.style.top = `${Math.round(y + window.scrollY)}px`;
  };

  const sync = f.sync = () => {
    if (rte.destroyed) return;
    const sel = capture();
    const pop = popoverOpen();
    const menu = !pop && f.menuOpen();
    const showBar = !pop && !menu && !!sel && !sel.isCollapsed && !f.down && !rte.disabled && rte.buttons.length > 0
      && !rte.labelEdit?.isOpen() // a label's colours float there instead (labelPills.js)
      && !rte.iconMenu?.isOpen()  // or the icons (iconPills.js)
      && !rte.linkMenu?.isOpen(); // or a link's choices (linkPills.js)
    setHidden(bar, !showBar);
    const show = (pop || menu || showBar) && !!f.at;
    setHidden(host, !show);
    if (show) place(showBar);
  };

  // A press in the host must not take the caret out of the text (the popovers'
  // own fields still take focus).
  host.addEventListener('mousedown', e => {
    if (!(e.target instanceof Element) || !e.target.closest('input, textarea, select')) e.preventDefault();
  });

  // The bar waits for the drag to end before it shows over a selection.
  const onDown = () => { f.down = true; setHidden(bar, true); };
  const onUp = () => { if (!f.down) return; f.down = false; sync(); };
  surface.addEventListener('mousedown', onDown);
  document.addEventListener('mouseup', onUp);
  document.addEventListener('selectionchange', sync);
  window.addEventListener('resize', sync);
  rte.cleanups.push(() => {
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('selectionchange', sync);
    window.removeEventListener('resize', sync);
  });

  // A popover is opened from the bar, from the slash menu or by a click on an
  // icon / label in the text. The host has to be showing before the popover
  // focuses its field (focus is a no-op inside a hidden host), and the text's
  // place is read first, while the selection is still in the surface.
  for (const key of ['openLinkPopover', 'openIconPopover', 'openAiPopover']) {
    const open = rte[key];
    if (!open) continue;
    rte[key] = () => {
      capture();
      f.closeMenu?.();
      setHidden(bar, true);
      setHidden(host, false);
      // Near the text before the popover's field takes focus: focus scrolls
      // to wherever the host stands, and unplaced that is nowhere near.
      if (f.at) place(false);
      open();
      sync();
    };
  }

  // A popover closes itself in several places (Cancel, Escape, Insert, a press
  // elsewhere): watch for it. Closed without a change, the caret goes back to
  // where it was in the text.
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver(() => {
      if (rte.destroyed) return;
      const focus = document.activeElement;
      if (!popoverOpen() && focus !== surface && (host.contains(focus) || focus === document.body) && f.range) {
        surface.focus({ preventScroll: true });
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(f.range);
      }
      sync();
    });
    popovers.forEach(p => mo.observe(p, { attributes: true, attributeFilter: ['hidden'] }));
    rte.cleanups.push(() => mo.disconnect());
  }
  // A popover changes height as its tabs and lists fill in.
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => { if (!host.hidden) sync(); });
    ro.observe(host);
    rte.cleanups.push(() => ro.disconnect());
  }
}

// ── Slash menu (attachRichSurface) ───────────────────────────────────────────
// Typing `/` at the start of a line or after a space opens a menu of the things
// that can be put into the text at the caret. Typing on filters it; Enter / Tab
// (or a click) takes the typed `/query` back out and inserts the pick; Escape,
// a query that matches nothing or moving the caret away leaves what was typed
// as text.

const SLASH_ITEMS = [
  { key: 'icon', icon: 'smile-plus', label: 'Icon', words: ['symbol', 'emoji', 'lucide'], run: rte => rte.openIconPopover?.() },
  { key: 'label', icon: 'tag', label: 'Label', words: ['pill', 'tag', 'badge'], run: rte => rte.labelEdit?.toggle() },
  { key: 'link', icon: 'link', label: 'Link', words: ['url', 'page', 'internal', 'support'], run: rte => rte.openLinkPopover?.() },
  { key: 'ul', icon: 'list', label: 'Bulleted list', words: ['unordered', 'list', 'bullets', 'ul'], block: true, list: true, run: rte => runTransform(rte, (v, s, e) => toggleList(v, s, e, 'ul')) },
  { key: 'ol', icon: 'list-ordered', label: 'Numbered list', words: ['ordered', 'list', 'numbers', 'ol'], block: true, list: true, run: rte => runTransform(rte, (v, s, e) => toggleList(v, s, e, 'ol')) },
  { key: 'hr', icon: 'minus', label: 'Horizontal rule', words: ['divider', 'line', 'separator', 'rule', 'hr'], block: true, run: rte => runTransform(rte, insertHorizontalRule) },
];

// Pure: may a `/` typed at source offset `at` open the menu? Only at the start
// of the text or a line, or after white space ("and/or" and URLs stay text).
// The markers that open bold, a link and the like are not text: a `/` typed at
// the start of bold text sits after `**` in the source, and what counts is
// what stands before those ("**and**/or" stays text, its markers close).
export function slashOpensAt(value, at) {
  if (value[at] !== '/') return false;
  let before = at;
  while (before > 0 && '*^~=['.includes(value[before - 1])) before--;
  return before === 0 || /\s/.test(value[before - 1]);
}

// Pure: a list typed the markdown way. With the caret just after `- `, `* `
// or `1. ` (any number, `.` or `)`) at the very start of a line that is not a
// paragraph line, the line becomes a bulleted / numbered item with that
// marker gone, its text kept and the caret at the start of it. Otherwise null.
// The space may be a non-breaking one (a contentEditable types one at the end
// of a line). `kind` says which list it made, for the caller's allowlist.
export function listShortcutAt(value, caret) {
  const start = value.lastIndexOf('\n', caret - 1) + 1;
  const m = /^(?:([-*])|\d{1,9}[.)])[ \u00a0]$/.exec(value.slice(start, caret));
  if (!m) return null;
  const kind = m[1] ? 'ul' : 'ol';
  return { kind, ...toggleList(value.slice(0, start) + value.slice(caret), start, start, kind) };
}

// Pure: the text typed after the slash at `at`, up to the caret; null once the
// caret is no longer in it (moved before the slash, the slash deleted, a new line).
export function slashQuery(value, at, caret) {
  if (value[at] !== '/' || caret <= at) return null;
  const query = value.slice(at + 1, caret);
  return query.includes('\n') ? null : query;
}

// Pure: the menu rows for a query. `inline` drops the block inserts, `allowed`
// (a Set of button keys, or null) is the editor's own restriction, and `inList`
// drops the list rows where the line is one already (they would take it out).
// A label that starts with the query ranks over one matched by another word.
export function slashItems(query, { inline = false, allowed = null, inList = false } = {}) {
  const q = query.trim().toLowerCase();
  const pool = SLASH_ITEMS.filter(i => (!inline || !i.block) && (!allowed || allowed.has(i.key)) && !(inList && i.list));
  if (!q) return pool;
  const starts = pool.filter(i => i.label.toLowerCase().startsWith(q));
  const rest = pool.filter(i => !starts.includes(i)
    && (i.label.toLowerCase().includes(q) || i.words.some(w => w.startsWith(q))));
  return [...starts, ...rest];
}

function attachSlashMenu(rte, host) {
  const { surface } = rte;
  const f = rte.float;
  let open = null; // { at, items, index }

  const menu = document.createElement('div');
  menu.className = 'mb-rte-slash';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Insert');
  menu.hidden = true;
  host.appendChild(menu);

  const paint = () => {
    menu.replaceChildren(...open.items.map((item, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'mb-rte-slash__item' + (i === open.index ? ' --active' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === open.index));
      row.dataset.index = String(i);
      row.innerHTML = `<span class="more-buttons-icon">${item.icon}</span><span>${item.label}</span>`;
      return row;
    }));
  };

  const close = () => {
    if (!open) return;
    open = null;
    setHidden(menu, true);
    f.sync();
  };
  f.closeMenu = close;
  f.menuOpen = () => !!open;

  // Re-read the text and the caret: keeps the rows in step with what is typed
  // and closes the menu once the caret is out of the `/query`.
  const refresh = () => {
    if (!open) return;
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || !surface.contains(sel.anchorNode)) { close(); return; }
    const { value, selStart } = currentSelection(rte);
    const query = slashQuery(value, open.at, selStart);
    const items = query == null ? [] : slashItems(query, { inline: rte.inline, allowed: rte.allowed, inList: isListLineAt(value, open.at) });
    if (!items.length) { close(); return; }
    const kept = open.items[open.index];
    const same = items.length === open.items.length && items.every((it, i) => it === open.items[i]);
    open.items = items;
    open.index = Math.max(0, items.indexOf(kept));
    if (!same) paint();
    f.sync();
  };

  const choose = item => {
    const { value, selStart } = currentSelection(rte);
    const { at } = open;
    close();
    clearArmed(rte);
    // Take the typed `/query` out, then insert at the caret it leaves.
    applyResult(rte, { value: value.slice(0, at) + value.slice(Math.max(at, selStart)), selStart: at, selEnd: at });
    item.run(rte);
  };

  surface.addEventListener('input', e => {
    if (open) { refresh(); return; }
    if (e.inputType !== 'insertText' || e.data !== '/' || rte.disabled) return;
    if (selectionMarkTags(rte).has('code') || selectionInLabel(rte)) return; // a slash in code is a slash
    const { value, selStart, selEnd } = currentSelection(rte);
    if (selStart !== selEnd || !slashOpensAt(value, selStart - 1)) return;
    const at = selStart - 1;
    const items = slashItems('', { inline: rte.inline, allowed: rte.allowed, inList: isListLineAt(value, at) });
    if (!items.length) return;
    open = { at, items, index: 0 };
    paint();
    setHidden(menu, false);
    f.sync();
  });

  // Capture: ahead of the surface's and the page editor's own Enter / Escape / Tab.
  surface.addEventListener('keydown', e => {
    if (!open || e.isComposing) return;
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      open.index = (open.index + step + open.items.length) % open.items.length;
      paint();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      choose(open.items[open.index]);
    } else if (e.key === 'Escape') {
      close();
    } else {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  menu.addEventListener('mousemove', e => {
    const row = e.target instanceof Element && e.target.closest('.mb-rte-slash__item');
    if (!row || !open || Number(row.dataset.index) === open.index) return;
    open.index = Number(row.dataset.index);
    paint();
  });
  menu.addEventListener('click', e => {
    const row = e.target instanceof Element && e.target.closest('.mb-rte-slash__item');
    if (row && open) choose(open.items[Number(row.dataset.index)]);
  });

  document.addEventListener('selectionchange', refresh);
  rte.cleanups.push(() => document.removeEventListener('selectionchange', refresh));
}

function makeTab(text, active) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mb-rte__tab' + (active ? ' --active' : '');
  b.setAttribute('aria-pressed', String(active));
  b.textContent = text;
  return b;
}

// Keep a toolbar button strip usable at any width: the strip scrolls
// horizontally and its wrap paints edge shadows (--can-left / --can-right)
// while buttons sit off-screen. ResizeObserver covers relocation into a
// narrower host (the datatable cell editor, the code block's annotation
// popover) and late layout. Shared with codeRichEditor's toolbar.
export function wireToolbarScroll(btnWrap, btns) {
  const update = () => {
    const canScroll = btns.scrollWidth > btns.clientWidth + 1;
    btnWrap.classList.toggle('--can-left', canScroll && btns.scrollLeft > 1);
    btnWrap.classList.toggle('--can-right',
      canScroll && btns.scrollLeft + btns.clientWidth < btns.scrollWidth - 1);
  };
  btns.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(btns);
  update();
}

function makeBtn(icon, label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mb-rte__btn';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = `<span class="more-buttons-icon">${icon}</span>`;
  btn.addEventListener('mousedown', e => e.preventDefault()); // keep surface/textarea selection
  btn.addEventListener('click', onClick);
  return btn;
}

// ── Label colour palette (shared) ────────────────────────────────────────────
// Loaded once from config/labelColours.json (the extension's existing source)
// and cached for the session. Drives the label colour pills (labelPills.js) AND paints
// `.mb-label` pills wherever they're previewed — the rich surface here, plus the
// datatable whole-table grid (dataTablesEditor renders cells outside any surface
// and imports paintLabels from this module), plus the button editor's colour
// swatch radios (buttonEditor imports this loader — the KB's custom-button-*
// palette is a hand-synced copy of the same 26 colours). The loader itself
// lives in labelPalette.js (shared with tagChips / colourSwatchPopover) and is
// re-exported here for the existing importers.
export { loadLabelPalette };

// Paint every `.mb-label` pill under `root` from the palette by setting the CSS
// custom props the formsStyling `.mb-label` rule consumes (light + dark, so the
// preview tracks prefers-color-scheme). Async-safe: paints once the palette is
// available, so a render that happened before the fetch resolved still gets
// coloured. Re-render → call again. Purely cosmetic — serialize ignores the
// inline style and re-emits the class-only span.
export function paintLabels(root) {
  if (!root) return;
  loadLabelPalette().then(({ flat }) => {
    root.querySelectorAll('.mb-label').forEach(span => {
      const slug = (span.className.match(/mb-label-([a-z0-9-]+)/) || [])[1];
      const p = slug && flat[slug];
      if (!p) return;
      paintLabelVars(span, p);
    });
  });
}

// Post-render paint pass for every atom renderDocHtml leaves unfinished: label
// pills (colour from the palette) and lucide icons (SVG fetched + inlined).
// Call after any innerHTML = renderDocHtml(...) — the surface here, and the
// datatable grid / grid tiles / component cards / system-update panels that
// render previews outside a surface.
export function paintInlineAtoms(root) {
  paintLabels(root);
  paintIcons(root);
}

// Single funnel for writing rendered markdown into the surface. Every site that
// replaces surface.innerHTML goes through here so label pills and icons get
// painted after each render (renderDocHtml emits class-only / empty spans).
function setSurfaceHtml(rte, value) {
  rte.surface.innerHTML = rte.blocks ? renderBlocksHtml(value) : renderDocHtml(value);
  paintInlineAtoms(rte.surface);
}

// Blocks mode: is the surface still one clean element per block? The browser's
// own editing can leave text or a <div> at the root, a styled <span> where two
// lines were joined, a list straight inside a list. The reader copes with all
// of it; the surface is then drawn again from what was read.
const BLOCK_JUNK = ':scope > :not(p, ul, ol), div, font, span[style]:not(.mb-label, .mb-icon), li p, p p, ul > ul, ul > ol, ol > ul, ol > ol';
function blocksAreClean(surface) {
  for (const n of surface.childNodes) if (n.nodeType !== Node.ELEMENT_NODE) return false;
  return !surface.querySelector(BLOCK_JUNK);
}

export function renderSurface(rte) {
  setSurfaceHtml(rte, rte.textarea.value || '');
}

// Re-render the visible rich surface from the textarea's current value. Call
// after programmatically replacing textarea.value (e.g. a merge rehydrate) so the
// surface doesn't keep showing — and then re-serialize over — a stale value. No-op
// for a plain (non-upgraded) textarea.
export function syncSurfaceFromTextarea(textarea) {
  const rte = textarea?.closest?.('.mb-rte')?._rte;
  if (rte) renderSurface(rte);
}

// A space typed at the very start of bold (or otherwise marked, or linked)
// text goes in FRONT of the mark, not into it: the browser would put it inside,
// where it is no part of what was made bold and where the next thing typed or
// inserted (an icon from the `/` menu) would land inside the bold as well.
// Takes the keystroke over when it applies and says so.
const SPACE_OUT_OF = 'strong,b,em,i,u,s,strike,del,mark,a';
function spaceBeforeMark(rte, e) {
  if (e.inputType !== 'insertText' || (e.data !== ' ' && e.data !== '\u00a0')) return false;
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !rte.surface.contains(sel.anchorNode)) return false;
  const { anchorNode, anchorOffset } = sel;
  // The caret stands at the start of a text node, or in an element just before
  // one of its children (where the browser types into that child).
  let cur = anchorNode.nodeType === Node.TEXT_NODE ? (anchorOffset === 0 ? anchorNode : null) : anchorNode.childNodes[anchorOffset];
  let top = null;
  while (cur && cur !== rte.surface && (cur.nodeType === Node.TEXT_NODE || cur.matches?.(SPACE_OUT_OF))) {
    if (cur.nodeType === Node.ELEMENT_NODE) top = cur;
    if (cur.previousSibling) break;
    cur = cur.parentNode;
  }
  if (!top || top.closest('code, .mb-label')) return false;
  e.preventDefault();
  // At the start of a line, or after another space, a plain space would not show.
  const prev = top.previousSibling;
  const shows = prev && prev.nodeType === Node.TEXT_NODE && /\S$/.test(prev.nodeValue);
  const space = document.createTextNode(shows ? ' ' : '\u00a0');
  top.before(space);
  sel.collapse(space, 1);
  rte.surface.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: e.data, bubbles: true }));
  return true;
}

// Does the surface hold an emptied mark wrapper? (e.g. the user deleted all the
// text inside a <strong>, leaving <strong></strong> with the caret in it.)
function hasEmptyMark(surface) {
  return [...surface.querySelectorAll('strong,b,em,i,u,s,strike,del,mark,code')].some(el => !el.textContent)
    // A label emptied of its text (and icons) is dropped the same way.
    || [...surface.querySelectorAll('.mb-label')].some(el => !el.textContent && !el.querySelector('[data-mb-icon]'));
}

// Sync the hidden textarea from the surface and fire input so the dirty-guard
// and char counter update. Called on every native edit in the surface.
function syncFromSurface(rte) {
  let value = serialize(rte.surface);
  // Inline mode: native edits the Enter/paste guards can't intercept (e.g. a
  // text drop) can still serialize multi-line content. Collapse it here — the
  // sync chokepoint — so a newline never reaches the cell value.
  if (rte.inline && value.includes('\n')) {
    const { selStart } = serializeWithSelection(rte.surface, window.getSelection());
    value = collapseNewlines(value);
    rte.textarea.value = value;
    setSurfaceHtml(rte, value);
    const caret = Math.min(selStart, value.length);
    placeCaret(rte.surface, caret, caret);
    rte.textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (rte.blocks && !rte.composing && !blocksAreClean(rte.surface)) {
    const sel = window.getSelection();
    const inside = sel && sel.rangeCount && rte.surface.contains(sel.anchorNode);
    const read = inside ? serializeWithSelection(rte.surface, sel) : { value, selStart: 0, selEnd: 0 };
    const c = canonBlocks(read.value, [read.selStart, read.selEnd]);
    value = c.value;
    rte.textarea.value = value;
    setSurfaceHtml(rte, value);
    if (inside) placeCaret(rte.surface, c.offsets[0], c.offsets[1]);
    rte.textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  rte.textarea.value = value;
  // If the edit left an empty mark wrapper, the DOM is non-canonical: serialize
  // already drops the empty mark from the value, but the wrapper still holds the
  // caret, so fresh typing would inherit the (now meaningless) format. Re-render
  // from the clean source and restore the caret so typing continues unformatted.
  if (hasEmptyMark(rte.surface)) {
    const { selStart } = serializeWithSelection(rte.surface, window.getSelection());
    setSurfaceHtml(rte, value);
    placeCaret(rte.surface, selStart, selStart);
  }
  rte.textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

// Read the current selection as { value, selStart, selEnd } for the active mode.
function currentSelection(rte) {
  if (rte.mode === 'markdown') {
    const ta = rte.textarea;
    return { value: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd };
  }
  const res = serializeWithSelection(rte.surface, window.getSelection());
  // Just outside a label's edge the browser's caret is inside its span
  // (labelPills.js keeps which was meant).
  const beside = rte.labelEdit?.outsideOffset();
  return beside == null ? res : { value: res.value, selStart: beside, selEnd: beside };
}

// Write a transformed value back, restoring selection appropriately per mode.
function applyResult(rte, res) {
  if (rte.blocks && rte.mode !== 'markdown') {
    // Whatever made the value, the surface is drawn from its canonical form
    // (blocks a blank line apart, lists renumbered), the selection carried over.
    const c = canonBlocks(res.value, [res.selStart, res.selEnd]);
    res = { value: c.value, selStart: c.offsets[0], selEnd: c.offsets[1] };
  }
  rte.textarea.value = res.value;
  if (rte.mode === 'markdown') {
    rte.textarea.focus();
    rte.textarea.setSelectionRange(res.selStart, res.selEnd);
  } else {
    setSurfaceHtml(rte, res.value);
    rte.surface.focus({ preventScroll: true });
    placeCaret(rte.surface, res.selStart, res.selEnd);
    rte.labelEdit?.placed(res.selStart, res.selEnd);
  }
  rte.textarea.dispatchEvent(new Event('input', { bubbles: true }));
  refreshActiveStates(rte);
}

// Apply a pure string transform (value, selStart, selEnd) -> {value, selStart, selEnd}.
function runTransform(rte, transform) {
  clearArmed(rte); // an explicit transform supersedes any armed format
  const { value, selStart, selEnd } = currentSelection(rte);
  applyResult(rte, transform(value, selStart, selEnd));
}

function runMarker(rte, marker) {
  // Rich mode with no selection: arm/disarm the marker for the next typed text
  // (Google-Docs style) rather than inserting empty '**' delimiters that would
  // render as literal asterisks. Markdown mode keeps the raw textarea behaviour
  // (insert the paired delimiters with the caret between them).
  if (rte.mode === 'rich') {
    const { selStart, selEnd } = currentSelection(rte);
    if (selStart === selEnd) { toggleArmed(rte, marker, selStart); return; }
  }
  runTransform(rte, (v, s, e) => applyMarker(v, s, e, marker));
}

// Clicking a marker with a collapsed caret toggles what the NEXT typed text will
// be: arm it ON if the caret isn't already inside that mark, or OFF (escape the
// enclosing mark) if it is. A second click cancels a queued arm. The caret offset
// is remembered so a later selectionchange can disarm on navigate-away.
function toggleArmed(rte, marker, anchor) {
  const mark = MARKS.find(m => m.marker === marker);
  const tags = selectionMarkTags(rte);
  const inside = !!mark && mark.tags.some(t => tags.has(t));
  if (rte.pending.has(marker)) rte.pending.delete(marker);
  else if (rte.pendingOff.has(marker)) rte.pendingOff.delete(marker);
  else if (inside) rte.pendingOff.add(marker);
  else rte.pending.add(marker);
  rte.pendingAnchor = anchor;
  rte.surface.focus();
  refreshActiveStates(rte);
}

function isArmed(rte) { return rte.pending.size > 0 || rte.pendingOff.size > 0; }
export function clearArmed(rte) { rte.pending.clear(); rte.pendingOff.clear(); }

// The armed-on markers in nesting order (outermost first), per MARKS order.
function pendingMarkers(rte) {
  return MARKS.filter(m => rte.pending.has(m.marker)).map(m => m.marker);
}

// Pure: insert `data` at a collapsed caret with the armed format applied.
// `addMarkers` (outermost first) wrap the text; for each marker in `offMarkers`
// that encloses the caret, the insertion point is moved past that mark's closing
// delimiter so the new text lands OUTSIDE it. Returns { value, selStart, selEnd }.
export function computeArmedInsertion(value, caret, data, addMarkers, offMarkers) {
  let insertAt = caret;
  if (offMarkers && offMarkers.size) {
    for (const sp of markSpans(value)) {
      if (offMarkers.has(sp.marker) && sp.open[1] <= insertAt && insertAt <= sp.close[0]) {
        insertAt = Math.max(insertAt, sp.close[1]);
      }
    }
  }
  const open = addMarkers.join('');
  const close = addMarkers.slice().reverse().join('');
  const pos = insertAt + open.length + data.length;
  return {
    value: value.slice(0, insertAt) + open + data + close + value.slice(insertAt),
    selStart: pos, selEnd: pos,
  };
}

// Bind the pure computeArmedInsertion to the current armed state.
function armedInsertion(rte, value, caret, data) {
  return computeArmedInsertion(value, caret, data, pendingMarkers(rte), rte.pendingOff);
}

// Inline code and labels are EXCLUSIVE containers: their text can carry no other
// inline formatting (bold/italic/underline/strike/highlight/link), they can't
// nest in each other, and no inline mark may wrap them. Positional/block formats
// (lists, indent) are unaffected. We enforce this in Rich mode by disabling the
// conflicting toolbar buttons for the caret's context, so a format can never be
// stacked onto — or wrapped around — a code span or label pill.
const NON_CODE_MARK_TAGS = ['strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'mark'];

// Light each format button to reflect what the next typed text would be: lit when
// the caret sits inside that mark (Rich mode) or it's armed on, UNLESS it's armed
// off (the user just clicked to exit it). Also disables buttons that would break
// the code/label exclusivity rule above.
function refreshActiveStates(rte) {
  // A disabled editor keeps every format button off whatever the selection
  // does (selectionchange and mode switches land here and would re-enable).
  if (rte.disabled) { rte.buttons.forEach(b => { b.disabled = true; }); return; }
  const rich = rte.mode === 'rich';
  const activeTags = rich ? selectionMarkTags(rte) : new Set();
  const inLabel = rich && selectionInLabel(rte);
  const inCode = activeTags.has('code');
  const inOtherMark = NON_CODE_MARK_TAGS.some(t => activeTags.has(t));
  const inLink = activeTags.has('a'); // normal link or support-widget anchor
  rte.buttons.forEach(btn => {
    const mark = btn._mark;
    if (mark) {
      const inside = mark.tags.some(t => activeTags.has(t));
      const active = (inside || rte.pending.has(mark.marker)) && !rte.pendingOff.has(mark.marker);
      btn.classList.toggle('--active', active);
      btn.setAttribute('aria-pressed', String(active));
      if (mark.marker === '`') {
        // Code: addable only from a clean context, but always toggle-OFF-able
        // when the caret is already inside code.
        btn.disabled = rich && !inCode && (inLabel || inOtherMark || inLink);
      } else {
        // Other marks can't go inside a code span or a label pill.
        btn.disabled = rich && (inCode || inLabel);
      }
      return;
    }
    if (btn._list) {
      // List buttons have no armed state: lit purely when the caret's line is
      // rendered inside that list kind.
      const active = activeTags.has(btn._list.tag);
      btn.classList.toggle('--active', active);
      btn.setAttribute('aria-pressed', String(active));
      return;
    }
    if (btn._indent) {
      // Indent/outdent only make sense inside a list. In Rich mode grey them out
      // unless the caret sits within an <li> (live-updated on selectionchange). In
      // Markdown mode leave them enabled — selectionchange skips that mode, so a
      // disabled flag would go stale; the transform is a harmless no-op off-list.
      btn.disabled = rich && !activeTags.has('li');
      return;
    }
    if (btn._hr) {
      // A horizontal rule can't be inserted inside a code span or label pill —
      // it would split the exclusive container's content.
      btn.disabled = rich && (inCode || inLabel);
      return;
    }
    if (btn._link) {
      // Links can't go inside a code span or label pill.
      btn.disabled = rich && (inCode || inLabel);
      return;
    }
    if (btn._label) {
      // Labels are addable only from a clean context; in one, the button is
      // lit and takes it off again.
      const active = inLabel;
      btn.classList.toggle('--active', active);
      btn.disabled = rich && !inLabel && (inCode || inOtherMark || inLink);
      return;
    }
    if (btn._icon) {
      // The Icon button can't insert into a code span (a label pill takes
      // icons like any text). Lit while a whole icon atom is selected.
      btn.classList.toggle('--active', rich && selectionIsIcon(rte));
      btn.disabled = rich && inCode;
      return;
    }
    // The clear button carries no state.
  });
}

// Whether the DOM selection is exactly one `.mb-icon` atom (what the surface's
// click handler selects when an icon is clicked). Icons are contenteditable=false
// so the caret can never sit inside one — selection-of-the-node IS "on it".
function selectionIsIcon(rte) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const r = sel.getRangeAt(0);
  if (r.startContainer !== r.endContainer || r.endOffset - r.startOffset !== 1) return false;
  const node = r.startContainer.childNodes && r.startContainer.childNodes[r.startOffset];
  return !!(node && node.nodeType === 1 && node.classList.contains('mb-icon') && rte.surface.contains(node));
}

// Tag names of every element between the selection anchor and the surface.
function selectionMarkTags(rte) {
  const tags = new Set();
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return tags;
  let node = sel.anchorNode;
  if (!node || !rte.surface.contains(node)) return tags;
  while (node && node !== rte.surface) {
    if (node.nodeType === 1) tags.add(node.tagName.toLowerCase());
    node = node.parentNode;
  }
  return tags;
}

// Whether the selection is in a label pill: the caret typing in one, or a
// selection within one (labelPills.js: a caret stepped out to a pill's edge is
// beside it, not in it), or the pill selected whole as a node. Marks, links
// and rules stay out of a label.
function selectionInLabel(rte) {
  if (rte.labelEdit?.current()) return true;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const r = sel.getRangeAt(0);
  if (r.startContainer !== r.endContainer || r.endOffset - r.startOffset !== 1) return false;
  const picked = r.startContainer.childNodes && r.startContainer.childNodes[r.startOffset];
  return !!(picked && picked.nodeType === 1 && picked.classList && picked.classList.contains('mb-label') && rte.surface.contains(picked));
}

function buildButtons(rte) {
  const want = k => (!rte.allowed || rte.allowed.has(k)) && !rte.skip?.has(k);
  MARKS.forEach(m => {
    if (!want(m.key)) return;
    const btn = makeBtn(m.icon, m.label, () => runMarker(rte, m.marker));
    btn._mark = m;
    rte.btnGroup.appendChild(btn);
    rte.buttons.push(btn);
  });
  if (!rte.inline) {
    LISTS.forEach(l => {
      if (!want(l.key)) return;
      const btn = makeBtn(l.icon, l.label, () => runTransform(rte, (v, s, e) => toggleList(v, s, e, l.kind)));
      btn._list = l;
      rte.btnGroup.appendChild(btn);
      rte.buttons.push(btn);
    });
    INDENTS.forEach(ind => {
      if (!want(ind.key)) return;
      const btn = makeBtn(ind.icon, ind.label, () => runTransform(rte, (v, s, e) => indentSelection(v, s, e, ind.dir)));
      btn._indent = ind;
      rte.btnGroup.appendChild(btn);
      rte.buttons.push(btn);
    });

    // Horizontal rule (thematic break). A one-shot block insert with no active
    // state — multiline only, since a single-line cell can't hold a block.
    if (want('hr')) {
      const hrBtn = makeBtn('minus', 'Horizontal rule', () => runTransform(rte, insertHorizontalRule));
      hrBtn._hr = true;
      rte.btnGroup.appendChild(hrBtn);
      rte.buttons.push(hrBtn);
    }

    // AI Rewrite — opens the reword popover. Multiline only: the popover needs
    // room and a single-line cell has little worth rewording.
    if (want('ai')) {
      const aiBtn = makeBtn('sparkles', 'AI Rewrite', () => rte.openAiPopover?.());
      rte.btnGroup.appendChild(aiBtn);
      rte.buttons.push(aiBtn);
    }
  }

  if (want('link')) {
    const linkBtn = makeBtn('link', 'Link', () => rte.openLinkPopover?.());
    linkBtn._link = true;
    rte.btnGroup.appendChild(linkBtn);
    rte.buttons.push(linkBtn);
  }

  // Label pill — always added (like Link), so it works in inline cell editors too.
  if (want('label')) {
    const labelBtn = makeBtn('tag', 'Label', () => rte.labelEdit?.toggle());
    labelBtn._label = true;
    rte.btnGroup.appendChild(labelBtn);
    rte.buttons.push(labelBtn);
  }

  // Inline lucide icon — always added too (the KB uses `:lucide-check:` in
  // datatable cells).
  if (want('icon')) {
    const iconBtn = makeBtn('smile-plus', 'Icon', () => rte.openIconPopover?.());
    iconBtn._icon = true;
    rte.btnGroup.appendChild(iconBtn);
    rte.buttons.push(iconBtn);
  }

  if (want('clear')) {
    const clearBtn = makeBtn('remove-formatting', 'Clear formatting', () => runStrip(rte));
    rte.btnGroup.appendChild(clearBtn);
    rte.buttons.push(clearBtn);
  }
}

// Strip all inline formatting from the current selection (both modes). No-op on
// a collapsed selection (stripFormatting returns the value unchanged).
function runStrip(rte) {
  runTransform(rte, stripFormatting);
}

function buildTabs(rte) {
  rte.richTab.addEventListener('click', () => setMode(rte, 'rich'));
  rte.mdTab.addEventListener('click', () => setMode(rte, 'markdown'));
}

export function setMode(rte, mode, { focus = true } = {}) {
  // Sync the textarea from the surface before leaving Rich mode so Markdown
  // mode shows the current value.
  if (rte.mode === 'rich' && mode === 'markdown') rte.textarea.value = serialize(rte.surface);
  clearArmed(rte); // arming is a Rich-mode, in-flight state; never carry it across a mode switch
  rte.mode = mode;
  const rich = mode === 'rich';
  rte.richTab.classList.toggle('--active', rich);
  rte.mdTab.classList.toggle('--active', !rich);
  rte.richTab.setAttribute('aria-pressed', String(rich));
  rte.mdTab.setAttribute('aria-pressed', String(!rich));
  rte.surface.hidden = !rich;
  rte.textarea.hidden = rich;
  if (rich) {
    renderSurface(rte);
    if (focus) rte.surface.focus();
  } else if (focus) {
    rte.textarea.focus();
  }
  refreshActiveStates(rte);
}

// Native contentEditable format* inputTypes → the toolbar key they map to.
// Unmapped format* types (formatIndent, …) resolve to undefined and are
// blocked on restricted editors.
const FORMAT_INPUT_KEYS = {
  formatBold: 'bold',
  formatItalic: 'italic',
  formatUnderline: 'underline',
  formatStrikeThrough: 'strike',
};

// Toggle an upgraded editor's disabled state: raw textarea, surface editability
// and a wrapper class for the dimmed styling.
// `readOnly` is the view-only flavour (live guide screens): the toolbar keeps
// its shape with every format button disabled, the Rich | Markdown tabs stay
// live, and both views stay selectable (a readonly textarea, not a disabled
// one) so the content can still be read and copied.
function applyRteDisabled(rte, disabled, { readOnly = false } = {}) {
  const ro = disabled && readOnly;
  rte.disabled = disabled;
  rte.textarea.disabled = disabled && !ro;
  rte.textarea.readOnly = ro;
  rte.surface.contentEditable = String(!disabled);
  rte.buttons.forEach(b => { b.disabled = disabled; });
  const wrap = rte.surface.closest('.mb-rte');
  wrap?.classList.toggle('mb-rte--disabled', disabled);
  wrap?.classList.toggle('mb-rte--readonly', ro);
  // Re-enabling switched every button on; restore code/label exclusivity now
  // rather than at the next selection change.
  if (!disabled) refreshActiveStates(rte);
}

// Public disable toggle addressed by the textarea (the form-facing element).
// Safe to call before the upgrade ran: the plain `disabled` / `readOnly` flag
// is picked up by upgradeTextarea at build time.
export function setRteDisabled(textarea, disabled, opts = {}) {
  const rte = textarea?.closest?.('.mb-rte')?._rte;
  if (rte) applyRteDisabled(rte, disabled, opts);
  else if (textarea) {
    const ro = disabled && !!opts.readOnly;
    textarea.disabled = disabled && !ro;
    textarea.readOnly = ro;
  }
}

// Blocks mode: the edits that change the block structure are made on the
// markdown (richBlocks.js) and the surface drawn again; an edit inside one line
// stays the browser's. True when the input was taken over.
function blockInput(rte, e) {
  if (e.isComposing || rte.composing || rte.disabled) return false;
  const t = e.inputType;
  // Text dragged about inside the surface would be moved by the browser, block
  // structure and all.
  if (t === 'deleteByDrag' || t === 'insertFromDrop') { e.preventDefault(); return true; }
  const enter = t === 'insertParagraph' || t === 'insertLineBreak';
  const del = t.startsWith('delete');
  const typed = t === 'insertText' || t === 'insertReplacementText';
  if (!enter && !del && !typed) return false;
  const dom = window.getSelection();
  if (!dom || !dom.rangeCount || !rte.surface.contains(dom.anchorNode)) return false;
  if (typed && dom.isCollapsed) return false;
  const { value, selStart, selEnd } = currentSelection(rte);
  const collapsed = selStart === selEnd;
  let res = null;
  if (enter) res = enterAt(value, selStart, selEnd);
  else if (del && collapsed) res = t.endsWith('Backward') ? backspaceAt(value, selStart) : t.endsWith('Forward') ? deleteAt(value, selStart) : null;
  else if (del) res = deleteRange(value, selStart, selEnd);
  else if (typed && !collapsed) {
    const data = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
    res = isArmed(rte) ? null : typeOver(value, selStart, selEnd, data);
  }
  if (!res) return false;
  e.preventDefault();
  if (res.noop) return true;
  clearArmed(rte);
  applyResult(rte, res);
  return true;
}

function attachSurfaceEvents(rte) {
  const { surface } = rte;
  surface.addEventListener('compositionstart', () => { rte.composing = true; });
  surface.addEventListener('compositionend', () => { rte.composing = false; });

  // Armed formatting consumes the next typed character(s): apply the armed marks
  // at the source level (wrapping for arm-on, escaping the enclosing mark for
  // arm-off) and place the caret so subsequent native typing continues in the
  // right context. Only plain text insertions consume the armed state;
  // navigation and deletion leave it for the selectionchange handler to clear.
  surface.addEventListener('beforeinput', e => {
    if (e.defaultPrevented) return; // spent by the label being typed in (labelPills.js)
    // One-shot AI-rewrite undo: the first Cmd+Z after a rewrite restores the
    // pre-rewrite snapshot (native undo can't — the re-render emptied its stack).
    if (e.inputType === 'historyUndo' && rte.aiUndo?.pending) {
      e.preventDefault();
      applyResult(rte, rte.aiUndo.consume());
      return;
    }
    if (rte.inline && (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak')) { e.preventDefault(); return; }
    // Restricted toolbars must also block the browser's native formatting
    // shortcuts (Cmd+B etc. arrive as format* inputTypes and would otherwise
    // serialize back to markdown marks the toolbar doesn't offer).
    if (rte.allowed && e.inputType.startsWith('format') && !rte.allowed.has(FORMAT_INPUT_KEYS[e.inputType])) { e.preventDefault(); return; }
    if (rte.blocks && blockInput(rte, e)) return;
    if (!isArmed(rte) && spaceBeforeMark(rte, e)) return;
    if (!isArmed(rte) || e.inputType !== 'insertText') return;
    const data = e.data;
    if (data == null || data === '') return;
    e.preventDefault();
    const { value, selStart } = currentSelection(rte);
    applyResult(rte, armedInsertion(rte, value, selStart, data));
    clearArmed(rte);
    refreshActiveStates(rte);
  });

  // Tab / Shift+Tab nest the current list item one level deeper / shallower, but
  // only when the caret is on a list line — elsewhere Tab keeps its native
  // behaviour (moving focus out of the editor, which keyboard users rely on).
  surface.addEventListener('keydown', e => {
    if (rte.inline && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); return; }
    if (e.key !== 'Tab') return;
    const { value, selStart } = currentSelection(rte);
    if (!isListLineAt(value, selStart)) return;
    e.preventDefault();
    const dir = e.shiftKey ? -1 : 1;
    runTransform(rte, (v, s, end) => indentSelection(v, s, end, dir));
  });

  // `- `, `* ` or `1. ` typed at the start of a line makes it a list (where
  // the editor offers lists, and not in code).
  surface.addEventListener('input', e => {
    if (e.inputType !== 'insertText' || (e.data !== ' ' && e.data !== '\u00a0') || rte.inline || rte.disabled) return;
    if (rte.allowed && !rte.allowed.has('ul') && !rte.allowed.has('ol')) return;
    if (selectionMarkTags(rte).has('code')) return;
    const anchor = window.getSelection()?.anchorNode;
    const el = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (el?.closest('pre, code, li, blockquote')) return;
    const { value, selStart, selEnd } = currentSelection(rte);
    if (selStart !== selEnd) return;
    const res = listShortcutAt(value, selStart);
    if (!res || (rte.allowed && !rte.allowed.has(res.kind))) return;
    clearArmed(rte);
    applyResult(rte, res);
  });
  surface.addEventListener('input', () => syncFromSurface(rte));

  // Plain-text paste only — no foreign HTML enters the surface. If a format is
  // armed, the pasted text is wrapped in it.
  surface.addEventListener('paste', e => {
    e.preventDefault();
    let text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (rte.inline) text = collapseNewlines(text);
    const { value, selStart, selEnd } = currentSelection(rte);
    if (rte.blocks) {
      // A list, bold or a link copied from somewhere else comes as HTML; what
      // was copied from a surface like this one is its markdown already.
      const html = e.clipboardData?.getData('text/html') || '';
      if (html && !html.includes('data-mb-src') && htmlHasStructure(html)) {
        text = htmlToMarkdown(new DOMParser().parseFromString(html, 'text/html').body) || text;
      }
      if (!isArmed(rte) || /\n/.test(text.trim())) {
        clearArmed(rte);
        applyResult(rte, pasteAt(value, selStart, selEnd, text));
        return;
      }
    }
    if (isArmed(rte)) {
      applyResult(rte, armedInsertion(rte, value, selStart, text));
      clearArmed(rte);
      refreshActiveStates(rte);
    } else {
      const caret = selStart + text.length;
      applyResult(rte, { value: value.slice(0, selStart) + text + value.slice(selEnd), selStart: caret, selEnd: caret });
    }
  });

  // Don't navigate when clicking a link while editing.
  surface.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a');
    if (a) e.preventDefault();
    // An icon behaves like one character: a click highlights it (the caret
    // can't enter a contenteditable=false node, so the node itself is
    // selected, which maps to exactly the shortcode's source range) and the
    // selection bar offers the usual formatting. Shift+click is left to the
    // browser, to stretch a selection up to the icon.
    const icon = e.target.closest && e.target.closest('.mb-icon');
    if (icon && surface.contains(icon) && !e.shiftKey) selectIconNode(icon);
  });

  // A press or drag with the mouse takes an icon in as it would a letter:
  // past its middle and it is in. Left to itself the browser stops the
  // selection at the far side of an icon it cannot put a caret in (always so
  // for one that opens a label pill), so the end of the selection that
  // follows the pointer is moved across the icon here.
  const ptr = { down: false, x: 0, y: 0, downX: 0, downY: 0 };
  const isIcon = n => n?.nodeType === 1 && n.classList.contains('mb-icon');
  // Where the selection end at (n, o) belongs with the pointer at (x, y): the
  // other side of an icon it stands against, or null when it is right as is.
  const acrossIcon = (n, o, x, y) => {
    let before = null; let after = null; // the icon just before / just after that end
    if (n.nodeType === 3) {
      if (o === 0) before = n.previousSibling;
      if (o === n.length) after = n.nextSibling;
    } else {
      before = n.childNodes[o - 1];
      after = n.childNodes[o];
    }
    for (const [icon, edge] of [[before, 0], [after, 1]]) {
      if (!isIcon(icon)) continue;
      const r = icon.getBoundingClientRect();
      if (y < r.top - r.height / 2 || y > r.bottom + r.height / 2) continue; // another line
      const mid = r.left + r.width / 2;
      if (edge === 0 ? x >= mid : x <= mid) continue;
      return [icon.parentNode, [...icon.parentNode.childNodes].indexOf(icon) + edge];
    }
    return null;
  };
  // `up`: the button is being let go. A bare caret is only moved then: moving
  // it while the button is held makes the browser drop the drag it started.
  const snapToIcon = up => {
    if (!ptr.down) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !surface.contains(sel.focusNode) || !surface.contains(sel.anchorNode)) return;
    // The end the press put down is judged by where the press was.
    const a = acrossIcon(sel.anchorNode, sel.anchorOffset, ptr.downX, ptr.downY);
    if (sel.isCollapsed) {
      if (a && up === true) sel.collapse(a[0], a[1]);
      return;
    }
    const f = acrossIcon(sel.focusNode, sel.focusOffset, ptr.x, ptr.y);
    if (a) sel.setBaseAndExtent(a[0], a[1], ...(f ?? [sel.focusNode, sel.focusOffset]));
    else if (f) sel.extend(f[0], f[1]);
  };
  const onPtrMove = e => { if (ptr.down) { ptr.x = e.clientX; ptr.y = e.clientY; } };
  const onPtrUp = () => { snapToIcon(true); ptr.down = false; };
  surface.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.shiftKey || isIcon(e.target.closest?.('.mb-icon'))) return;
    Object.assign(ptr, { down: true, x: e.clientX, y: e.clientY, downX: e.clientX, downY: e.clientY });
  });
  document.addEventListener('mousemove', onPtrMove);
  document.addEventListener('mouseup', onPtrUp);
  document.addEventListener('selectionchange', snapToIcon);
  rte.cleanups?.push(() => {
    document.removeEventListener('mousemove', onPtrMove);
    document.removeEventListener('mouseup', onPtrUp);
    document.removeEventListener('selectionchange', snapToIcon);
  });

  // Changing an icon is a double click: select it and open the picker on it.
  // An icon in a label pill is picked the same way. (The pill's own text is
  // typed where it stands: labelPills.js.)
  surface.addEventListener('dblclick', e => {
    const icon = e.target.closest && e.target.closest('.mb-icon');
    if (!icon || !surface.contains(icon) || rte.disabled) return;
    e.preventDefault();
    selectIconNode(icon);
    rte.openIconPopover?.();
  });

  // Copy / cut with an icon in the selection: the browser finds no text in
  // the painted atom and would drop it, so the clipboard is written here with
  // each icon as its `:lucide-name:` shortcode. Paste reads plain text as
  // source, so the shortcode lands as the icon again. A selection without
  // icons is left to the browser.
  const onCopy = e => {
    if (rte.blocks && e.clipboardData) {
      // The markdown itself goes on the clipboard (list markers, marks, icon
      // shortcodes), so a paste into a surface like this one brings it all
      // back; the HTML is for everything else.
      const range = surfaceRange(surface);
      if (!range) return false;
      const { value, selStart, selEnd } = currentSelection(rte);
      const box = document.createElement('div');
      box.setAttribute('data-mb-src', '1');
      box.appendChild(range.cloneContents());
      e.preventDefault();
      e.clipboardData.setData('text/plain', copySlice(value, selStart, selEnd));
      e.clipboardData.setData('text/html', box.outerHTML);
      return true;
    }
    const data = iconSelectionClipboard(surface);
    if (!data || !e.clipboardData) return false;
    e.preventDefault();
    e.clipboardData.setData('text/plain', data.text);
    e.clipboardData.setData('text/html', data.html);
    return true;
  };
  surface.addEventListener('copy', onCopy);
  surface.addEventListener('cut', e => {
    if (!onCopy(e) || rte.disabled) return;
    document.execCommand('delete'); // the browser's own delete: fires input, keeps its undo step
  });
}

function selectIconNode(icon) {
  const range = document.createRange();
  range.selectNode(icon);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// The highlighted range when it lies in `surface` and is not a bare caret.
function surfaceRange(surface) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  if (!surface.contains(sel.anchorNode) || !surface.contains(sel.focusNode)) return null;
  return sel.getRangeAt(0);
}

// What a copy of the current selection puts on the clipboard when it holds at
// least one icon: { text, html } with every icon as its shortcode. Null when
// there is no icon in it (the browser's own copy is right then).
function iconSelectionClipboard(surface) {
  const range = surfaceRange(surface);
  if (!range || ![...surface.querySelectorAll('.mb-icon')].some(i => range.intersectsNode(i))) return null;
  // innerText needs the copy laid out, so it is read off-screen in the page.
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px;white-space:pre-wrap;';
  box.appendChild(range.cloneContents());
  for (const icon of box.querySelectorAll('[data-mb-icon]')) {
    icon.replaceWith(document.createTextNode(iconMarkup(icon.getAttribute('data-mb-icon'))));
  }
  document.body.appendChild(box);
  const data = { text: box.innerText, html: box.innerHTML };
  box.remove();
  return data;
}

// Mark the icons inside the highlighted range: an atom has no text for the
// browser to paint its selection colour on, so the CSS does it off this class.
function markSelectedIcons(rte) {
  const range = surfaceRange(rte.surface);
  for (const icon of rte.surface.querySelectorAll('.mb-icon')) {
    icon.classList.toggle('--selected', !!range && range.intersectsNode(icon));
  }
}

// Keep the toolbar's active states in sync with the caret, and disarm a pending
// format when the user moves the caret away without typing.
function attachSelectionTracking(rte) {
  const onSelectionChange = () => {
    if (rte.mode !== 'rich') return; // Markdown mode: buttons stay off
    markSelectedIcons(rte);
    if (isArmed(rte)) {
      const sel = window.getSelection();
      const inSurface = sel && sel.anchorNode && rte.surface.contains(sel.anchorNode);
      if (!inSurface) {
        clearArmed(rte);
      } else {
        const { selStart, selEnd } = currentSelection(rte);
        if (selStart !== selEnd || selStart !== rte.pendingAnchor) clearArmed(rte);
      }
    }
    refreshActiveStates(rte);
  };
  document.addEventListener('selectionchange', onSelectionChange);
  // Only a short-lived editor (attachRichSurface) ever detaches.
  rte.cleanups?.push(() => document.removeEventListener('selectionchange', onSelectionChange));
}

function attachLinkPopover(rte) {
  const { toolbar } = rte;
  let saved = null; // { value, selStart, selEnd } captured when the popover opens

  const popover = document.createElement('div');
  popover.className = 'mb-rte__popover mb-rte__popover--link';
  popover.hidden = true;
  popover.innerHTML = `
    <div class="mb-rte__tabs" role="tablist">
      <button type="button" class="mb-rte__tab" data-tab="internal">Internal Page</button>
      <button type="button" class="mb-rte__tab" data-tab="url">URL</button>
      <button type="button" class="mb-rte__tab" data-tab="support">Support widget</button>
    </div>
    <div class="mb-rte__panel" data-panel="internal" hidden>
      <label class="mb-rte__field"><span>Text</span><input type="text" data-internal-text></label>
      <div class="mb-rte__page-tree" data-internal-tree>
        <p class="mb-rte__hint">Loading pages…</p>
      </div>
    </div>
    <div class="mb-rte__panel" data-panel="url">
      <label class="mb-rte__field"><span>Text</span><input type="text" data-link-text></label>
      <label class="mb-rte__field"><span>URL</span><input type="text" data-link-url placeholder="https://"></label>
    </div>
    <div class="mb-rte__panel" data-panel="support" hidden>
      <p class="mb-rte__hint">Creates an embedded link that opens the support widget popup.</p>
      <label class="mb-rte__field"><span>Text</span><input type="text" data-support-text></label>
    </div>
    <div class="mb-rte__popover-actions">
      <button type="button" class="mb-rte__popover-btn" data-link-cancel>Cancel</button>
      <button type="button" class="mb-rte__popover-btn --primary" data-link-insert>Insert</button>
    </div>`;
  toolbar.parentNode.insertBefore(popover, toolbar.nextSibling);

  const textInput = popover.querySelector('[data-link-text]');
  const urlInput = popover.querySelector('[data-link-url]');
  const supportInput = popover.querySelector('[data-support-text]');
  const internalText = popover.querySelector('[data-internal-text]');
  const treeHost = popover.querySelector('[data-internal-tree]');
  const tabs = [...popover.querySelectorAll('[data-tab]')];
  const panels = [...popover.querySelectorAll('[data-panel]')];
  // Each tab's own Text input — the carry-across on tab switch and the focus
  // fallback both key off this map.
  const textFor = { internal: internalText, url: textInput, support: supportInput };
  let activeTab = 'url';

  // Internal Page tree: built lazily on first show (one toml fetch per page
  // load via loadInternalNav's cache), single-select state held here.
  let treePromise = null;
  let selectedHref = null;
  let selectedLabel = null;

  const ensureInternalTree = () => {
    treePromise ??= loadInternalNav().then(({ listed, unlisted }) => {
      treeHost.innerHTML = renderTree(buildInternalTreeNodes(listed, unlisted), { emptyMessage: 'No pages found.' });
    });
    return treePromise;
  };

  const clearTreeSelection = () => {
    selectedHref = null;
    selectedLabel = null;
    for (const n of treeHost.querySelectorAll('.mb-kb-node.--selected')) n.classList.remove('--selected');
  };

  // Mark the leaf for `href` selected, expand its ancestors and scroll it into
  // view. Returns false when the tree has no such page.
  const selectLeafByHref = href => {
    const btn = treeHost.querySelector(`[data-kb-file="${CSS.escape(href)}"]`);
    if (!btn) return false;
    clearTreeSelection();
    const node = btn.closest('.mb-kb-node');
    node.classList.add('--selected');
    let anc = node.parentElement?.closest('.mb-kb-node');
    while (anc) { anc.classList.remove('--collapsed'); anc = anc.parentElement?.closest('.mb-kb-node'); }
    btn.scrollIntoView({ block: 'nearest' });
    selectedHref = href;
    selectedLabel = btn.dataset.kbLabel;
    return true;
  };

  // Scoped to treeHost — the KB-management/media-library pages delegate
  // .mb-kb-search/.mb-kb-node handlers on their own form roots, so nothing
  // here may listen wider than the popover's tree.
  treeHost.addEventListener('input', e => {
    if (e.target.classList.contains('mb-kb-search')) {
      applySearch(treeHost.querySelector('.mb-kb-tree'), e.target.value);
    }
  });
  treeHost.addEventListener('click', e => {
    const section = e.target.closest('[data-kb-section]');
    if (section) { section.closest('.mb-kb-node').classList.toggle('--collapsed'); return; }
    const leaf = e.target.closest('[data-kb-leaf]');
    if (leaf) {
      clearTreeSelection();
      leaf.closest('.mb-kb-node').classList.add('--selected');
      selectedHref = leaf.dataset.kbFile;
      selectedLabel = leaf.dataset.kbLabel;
    }
  });

  // Show one tab's panel and focus its first input. Used by the tab buttons and
  // by openLinkPopover when detection picks a tab from the caret context.
  const setTab = (name, focus = true) => {
    activeTab = name;
    for (const t of tabs) t.classList.toggle('--active', t.dataset.tab === name);
    for (const p of panels) p.hidden = p.dataset.panel !== name;
    if (name === 'internal') ensureInternalTree();
    if (focus) {
      const target = name === 'internal'
        ? (treeHost.querySelector('.mb-kb-search') ?? internalText)
        : (name === 'support' ? supportInput : urlInput);
      target.focus();
    }
  };
  // Carry the Text across when the user switches tabs so it's preserved (each
  // tab has its own Text input; the URL/Support/page specifics don't carry).
  for (const t of tabs) t.addEventListener('click', () => {
    const to = t.dataset.tab;
    if (to !== activeTab) textFor[to].value = textFor[activeTab].value;
    setTab(to);
  });

  const onDocMouseDown = e => {
    if (!popover.hidden && !popover.contains(e.target) && !toolbar.contains(e.target)) close();
  };
  const close = () => { popover.hidden = true; document.removeEventListener('mousedown', onDocMouseDown); };

  rte.openLinkPopover = () => {
    saved = currentSelection(rte); // capture before focus moves to the popover inputs
    const selText = saved.value.slice(saved.selStart, saved.selEnd);
    // Close any sibling popover (e.g. the label one) so only this is visible.
    for (const p of toolbar.parentNode.querySelectorAll('.mb-rte__popover')) if (p !== popover) p.hidden = true;
    // Show first: setTab focuses an input, which is a no-op while still hidden.
    popover.hidden = false;
    document.addEventListener('mousedown', onDocMouseDown);
    // Detection picks the tab and prefills. When the caret sits inside an existing
    // link/anchor we widen the saved range to its whole syntax so Insert REPLACES
    // it rather than nesting a new one inside it.
    clearTreeSelection();
    const support = supportAt(saved.value, saved.selStart, saved.selEnd);
    const link = support ? null : linkAt(saved.value, saved.selStart, saved.selEnd);
    if (support) {
      saved.selStart = support.start;
      saved.selEnd = support.end;
      supportInput.value = support.text;
      textInput.value = ''; urlInput.value = ''; internalText.value = '';
      setTab('support');
    } else if (link) {
      saved.selStart = link.start;
      saved.selEnd = link.end;
      textInput.value = link.text;
      urlInput.value = link.href;
      supportInput.value = '';
      internalText.value = link.text;
      if (isInternalHrefShape(link.href)) {
        // Optimistic: show the Internal tab (with its loading state) while the
        // nav resolves; an internal-shaped href that isn't a known page falls
        // back to the URL tab, which is already fully prefilled.
        setTab('internal');
        ensureInternalTree().then(async () => {
          const { listed, unlisted } = await loadInternalNav();
          const hit = resolveInternalHref(link.href, listed, unlisted);
          if (hit) selectLeafByHref(hit.href);
          else if (activeTab === 'internal') setTab('url', false);
        });
      } else {
        setTab('url');
      }
    } else {
      // Plain text / selection: seed every tab's Text from the selection so any
      // kind wraps it; default to the first tab, Internal Page.
      textInput.value = selText;
      urlInput.value = '';
      supportInput.value = selText;
      internalText.value = selText;
      setTab('internal');
    }
  };

  popover.querySelector('[data-link-cancel]').addEventListener('click', close);

  popover.querySelector('[data-link-insert]').addEventListener('click', () => {
    if (activeTab === 'internal') {
      if (!selectedHref) { close(); return; } // no page picked → no-op
      const text = internalText.value.trim() || selectedLabel; // empty Text → page display name
      close();
      clearArmed(rte);
      applyResult(rte, applyLink(saved.value, saved.selStart, saved.selEnd, text, selectedHref));
      return;
    }
    if (activeTab === 'support') {
      const text = supportInput.value.trim();
      if (!text) { close(); return; } // empty text → no-op
      close();
      clearArmed(rte);
      applyResult(rte, applySupport(saved.value, saved.selStart, saved.selEnd, text));
      return;
    }
    const url = urlInput.value.trim();
    const text = textInput.value.trim() || url;
    if (!url) { close(); return; } // empty URL → no-op
    close();
    clearArmed(rte);
    applyResult(rte, applyLink(saved.value, saved.selStart, saved.selEnd, text, url));
  });

  // Esc dismiss (click-outside is wired in openLinkPopover/close).
  popover.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}

// ── Icon popover ─────────────────────────────────────────────────────────────
// Inline lucide icon (`:lucide-<name>:`). Mirrors attachLabelPopover: one field
// — the page-settings icon search combobox (iconPicker.attachIconPicker: typed
// prefix/substring search over the bundled lucide name list, glyph rows, arrow
// keys) — plus a live preview of the resolved icon, and Remove/Cancel/Insert.
// Inserts via applyIcon; swaps/removes an existing icon when the selection is
// on one (iconAt — the surface click handler selects a clicked icon node, so
// clicking an icon reopens this popover for it). Available in inline cells too.
function attachIconPopover(rte) {
  const { toolbar } = rte;
  let saved = null; // { value, selStart, selEnd } captured when the popover opens

  const popover = document.createElement('div');
  popover.className = 'mb-rte__popover mb-rte__popover--icon';
  popover.hidden = true;
  popover.innerHTML = `
    <div class="mb-rte__panel" data-panel="icon">
      <label class="mb-rte__field"><span>Icon</span><input type="text" data-icon-search placeholder="Search lucide icons…" autocomplete="off"></label>
      <div class="mb-rte__icon-preview" data-icon-preview hidden><span class="mb-icon" data-icon-glyph></span><span data-icon-name></span></div>
    </div>
    <div class="mb-rte__popover-actions">
      <button type="button" class="mb-rte__popover-btn" data-icon-remove hidden>Remove</button>
      <button type="button" class="mb-rte__popover-btn" data-icon-cancel>Cancel</button>
      <button type="button" class="mb-rte__popover-btn --primary" data-icon-insert>Insert</button>
    </div>`;
  toolbar.parentNode.insertBefore(popover, toolbar.nextSibling);

  const input = popover.querySelector('[data-icon-search]');
  const preview = popover.querySelector('[data-icon-preview]');
  const glyph = popover.querySelector('[data-icon-glyph]');
  const nameOut = popover.querySelector('[data-icon-name]');
  const removeBtn = popover.querySelector('[data-icon-remove]');
  const insertBtn = popover.querySelector('[data-icon-insert]');

  // The picker writes `lucide/<name>` on pick; a hand-typed bare name or a
  // pasted `:lucide-name:` shortcode are accepted too. Returns the bare name.
  const typedName = () => {
    const v = input.value.trim().toLowerCase();
    const m = v.match(/^(?:lucide\/|:lucide-)?([a-z0-9]+(?:-[a-z0-9]+)*):?$/);
    return m ? m[1] : '';
  };

  attachIconPicker(input); // async; degrades to a plain input if the list fails

  // Live preview of the currently typed/picked icon: debounced so keystrokes
  // stay instant, sequence-guarded so a slow fetch never paints a stale glyph.
  let seq = 0, timer = null, shown = null;
  const refreshPreview = () => {
    const name = typedName();
    if (name === shown) return;
    shown = name;
    input.removeAttribute('aria-invalid');
    if (!name) { preview.hidden = true; glyph.innerHTML = ''; return; }
    const mySeq = ++seq;
    clearTimeout(timer);
    timer = setTimeout(() => {
      getLucideSvgMarkup(name).then(svg => {
        if (mySeq !== seq) return;
        glyph.innerHTML = svg;
        nameOut.textContent = name;
        preview.hidden = !svg;
      });
    }, 200);
  };
  input.addEventListener('input', refreshPreview);
  input.addEventListener('change', refreshPreview);

  const onDocMouseDown = e => {
    if (!popover.hidden && !popover.contains(e.target) && !toolbar.contains(e.target)) close();
  };
  const close = () => { popover.hidden = true; document.removeEventListener('mousedown', onDocMouseDown); };

  rte.openIconPopover = () => {
    saved = currentSelection(rte);
    for (const p of toolbar.parentNode.querySelectorAll('.mb-rte__popover')) if (p !== popover) p.hidden = true;
    popover.hidden = false;
    document.addEventListener('mousedown', onDocMouseDown);
    const existing = iconAt(saved.value, saved.selStart, saved.selEnd);
    if (existing) {
      // On an icon: widen to its whole shortcode so Insert SWAPS it, prefill
      // the picker with it, and offer Remove.
      saved.selStart = existing.start;
      saved.selEnd = existing.end;
      input.value = `lucide/${existing.name}`;
      removeBtn.hidden = false;
    } else {
      input.value = '';
      removeBtn.hidden = true;
    }
    shown = null;
    refreshPreview();
    input.focus(); // the picker lists matches on focus, so the search opens ready
  };

  popover.querySelector('[data-icon-cancel]').addEventListener('click', close);

  const insert = async () => {
    const name = typedName();
    if (!name) { close(); return; } // nothing to insert → no-op
    // Only names the site can render: an unknown shortcode would publish as
    // literal text. (List unavailable → trust the user, as the picker degrades.)
    const names = await loadLucideNames();
    if (Array.isArray(names) && names.length && !names.includes(name)) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    close();
    clearArmed(rte);
    applyResult(rte, applyIcon(saved.value, saved.selStart, saved.selEnd, name));
  };
  insertBtn.addEventListener('click', insert);

  removeBtn.addEventListener('click', () => {
    const caret = saved.selStart;
    close();
    clearArmed(rte);
    applyResult(rte, { value: saved.value.slice(0, saved.selStart) + saved.value.slice(saved.selEnd), selStart: caret, selEnd: caret });
  });

  popover.addEventListener('keydown', e => {
    if (e.key === 'Escape') { close(); return; }
    // Enter commits — unless the picker already consumed it to pick a row from
    // its open dropdown (it preventDefaults in that case).
    if (e.key === 'Enter' && e.target === input && !e.defaultPrevented) { e.preventDefault(); insert(); }
  });
}

// ── AI Rewrite popover ───────────────────────────────────────────────────────
// Rewords the selection (or, with a collapsed caret, the whole field) with the
// Google Gemini API via aiReword.js. The scope line under the actions tells
// the user which of the two applies before they commit; the rewrite actions
// (one button per entry) come from config/aiPrompts.json. The rewrite replaces the text
// immediately and keeps a
// one-shot snapshot restored by the next Cmd+Z (see the beforeinput handlers).
function attachAiPopover(rte) {
  const { toolbar } = rte;
  let saved = null;      // { value, selStart, selEnd } captured when the popover opens
  let controller = null; // AbortController for the in-flight rewrite

  rte.aiUndo = createAiUndo();
  rte._aiSquelch = false; // true while the rewrite itself writes, so its own input event doesn't invalidate the snapshot

  const popover = document.createElement('div');
  popover.className = 'mb-rte__popover mb-rte__popover--ai';
  popover.hidden = true;
  popover.innerHTML = `
    <div class="mb-rte__panel">
      <p class="mb-rte__ai-title">AI Rewriter</p>
      <p class="mb-rte__ai-subhead">Output styles</p>
      <div class="mb-rte__ai-actions" data-ai-actions></div>
      <p class="mb-rte__ai-scope" data-ai-scope aria-live="polite"></p>
      <p class="mb-rte__hint" data-ai-status aria-live="polite" hidden></p>
    </div>`;
  toolbar.parentNode.insertBefore(popover, toolbar.nextSibling);

  const scopeLine = popover.querySelector('[data-ai-scope]');
  const actionsRow = popover.querySelector('[data-ai-actions]');
  const statusLine = popover.querySelector('[data-ai-status]');

  // The action buttons are config-owned: one per entry in aiPrompts.json, in
  // file order. Built once the config first loads (loadAiPrompts caches).
  let lastUi = deriveUi({ kind: 'checking' });
  const buildActions = cfg => {
    if (actionsRow.childElementCount) return;
    cfg.forEach(({ label, description }, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mb-rte__ai-action';
      btn.dataset.aiIndex = i;
      const title = document.createElement('span');
      title.className = 'mb-rte__ai-action-label';
      title.textContent = label;
      btn.appendChild(title);
      if (description) {
        const desc = document.createElement('span');
        desc.className = 'mb-rte__ai-action-desc';
        desc.textContent = description;
        btn.appendChild(desc);
      }
      btn.disabled = !lastUi.actionsEnabled;
      actionsRow.appendChild(btn);
    });
  };

  const setUi = state => {
    const ui = lastUi = deriveUi(state);
    actionsRow.querySelectorAll('[data-ai-index]').forEach(b => { b.disabled = !ui.actionsEnabled; });
    if (ui.isError) statusLine.dataset.state = 'error';
    else delete statusLine.dataset.state;
    statusLine.replaceChildren();
    if (ui.spin) {
      const s = document.createElement('span');
      s.className = 'more-buttons-icon more-buttons-icon--spin';
      s.textContent = 'loader-circle';
      statusLine.appendChild(s);
    }
    if (ui.statusText) statusLine.appendChild(document.createTextNode(ui.statusText));
    statusLine.hidden = !ui.statusText && !ui.spin;
  };

  const onDocMouseDown = e => {
    if (!popover.hidden && !popover.contains(e.target) && !toolbar.contains(e.target)) close();
  };
  const close = () => {
    popover.hidden = true;
    document.removeEventListener('mousedown', onDocMouseDown);
    if (controller) { controller.abort(); controller = null; }
  };

  rte.openAiPopover = () => {
    if (rte.textarea.disabled) return;
    saved = currentSelection(rte);
    for (const p of toolbar.parentNode.querySelectorAll('.mb-rte__popover')) if (p !== popover) p.hidden = true;
    const scope = resolveScope(saved);
    scopeLine.textContent = scope.kind === 'selection' ? 'Rewriting selected text' : 'Rewriting whole text';
    scopeLine.classList.toggle('--selection', scope.kind === 'selection');
    scopeLine.classList.toggle('--whole', scope.kind === 'whole');
    popover.hidden = false;
    document.addEventListener('mousedown', onDocMouseDown);
    setUi({ kind: 'checking' });
    const token = saved; // a re-open supersedes this check
    loadAiPrompts().then(cfg => {
      buildActions(cfg.prompts);
      if (popover.hidden || saved !== token) return;
      if (!scope.text.trim()) { setUi({ kind: 'empty' }); return; }
      return getAvailability().then(availability => {
        if (popover.hidden || saved !== token) return;
        setUi({ kind: availability === 'available' ? 'ready' : 'no-key' });
      });
    }).catch(err => {
      if (popover.hidden || saved !== token) return;
      setUi({ kind: 'error', message: err?.message || 'Could not load the AI prompt configuration.' });
    });
  };

  const runRewrite = async index => {
    const scope = resolveScope(saved);
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    setUi({ kind: 'working' });
    try {
      const { model, prompts } = await loadAiPrompts();
      const out = stripInventedHeadings(scope.text, normalizeModelOutput(await rewrite({
        model,
        system: prompts[index].system,
        text: scope.text,
        signal,
      })));
      if (signal.aborted) return;
      // The result belongs to the value captured at open; if the field moved on
      // (an edit landed mid-flight), applying it would clobber the newer text.
      if (rte.textarea.value !== saved.value) { setUi({ kind: 'discarded' }); return; }
      if (!out) { setUi({ kind: 'error', message: 'The AI returned an empty rewrite — please try again.' }); return; }
      rte.aiUndo.capture({ value: saved.value, selStart: saved.selStart, selEnd: saved.selEnd });
      rte._aiSquelch = true;
      try {
        clearArmed(rte);
        applyResult(rte, spliceReplacement(saved.value, scope.start, scope.end, out));
      } finally {
        rte._aiSquelch = false;
      }
      close();
    } catch (err) {
      if (signal.aborted || popover.hidden) return; // closed mid-flight — stay quiet
      setUi({ kind: 'error', message: err?.message || 'Rewrite failed — please try again.' });
      // The key may have been removed (or never saved) since the open-time
      // check — if so, show the setup hint instead of the dead-end error.
      getAvailability().then(availability => {
        if (availability !== 'available' && !popover.hidden && controller === null) setUi({ kind: 'no-key' });
      });
    } finally {
      if (controller?.signal === signal) controller = null;
    }
  };

  actionsRow.addEventListener('click', e => {
    const btn = e.target.closest('[data-ai-index]');
    if (btn && !btn.disabled) runRewrite(Number(btn.dataset.aiIndex));
  });
  popover.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  // One-shot undo interception. Cmd/Ctrl+Z must be caught at KEYDOWN: with the
  // native undo stack empty (always true right after the programmatic rewrite
  // replace) Chrome doesn't fire a historyUndo beforeinput at all. The
  // beforeinput paths still exist for menu-driven Undo, which skips keydown.
  const onUndoKey = e => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && rte.aiUndo.pending) {
      e.preventDefault();
      applyResult(rte, rte.aiUndo.consume());
    }
  };
  rte.surface.addEventListener('keydown', onUndoKey);
  rte.textarea.addEventListener('keydown', onUndoKey);
  rte.textarea.addEventListener('beforeinput', e => {
    if (e.inputType === 'historyUndo' && rte.aiUndo.pending) {
      e.preventDefault();
      applyResult(rte, rte.aiUndo.consume());
    }
  });
  // Any user edit outdates the snapshot (every edit path funnels through a
  // textarea input event); only the rewrite's own apply is squelched.
  rte.textarea.addEventListener('input', () => { if (!rte._aiSquelch) rte.aiUndo.invalidate(); });
}
