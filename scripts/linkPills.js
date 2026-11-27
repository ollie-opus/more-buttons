/**
 * linkPills.js — making a link in a rich surface typed into where it stands
 * (richTextEditor.js attachRichSurface): the choices float by the text as
 * loose pills, the way a label's colours and the icons do (floatMenu.js).
 * There is no popup box.
 *
 * Under a "Link" heading are the three kinds a link can be (Internal page,
 * URL, Support widget) and, on a link there already is, "Remove link". Under
 * them:
 *   Internal page   a field to search the site's pages in (live and unlisted,
 *                   internalPages.js) and the pages that match, each a pill.
 *                   Choosing one makes the link.
 *   URL             a field for the address, and "Add link" (or Enter).
 *   Support widget  nothing more: choosing the kind makes the link.
 * The text highlighted is the link's text; with none, the page's name (or the
 * address) is put in. On a link there already is, its text is kept and the
 * whole of it is what a choice swaps.
 *
 * Keys: typing searches; Enter takes the first match (or the address typed);
 * Down goes into the pills, the arrows move among them, Up from the matches'
 * first row goes back to the field; Escape puts the menu away and the caret
 * back.
 *
 * The form editors' toolbar keeps its own link popover (attachLinkPopover).
 */

import { applyLink, applySupport, linkAt, supportAt } from './markdownToolbarActions.js';
import { isInternalHrefShape, loadInternalPages, pageForHref, rankPages } from './internalPages.js';
import { createVeil, menuGroup, menuHost, menuInput, menuMaxWidth, menuPill, menuRow, menuTick, menuView, placeAround, playIn, stepPills } from './floatMenu.js';
import { iconGlyph } from './iconPills.js';

const MAX_SHOWN = 12;   // pages offered at once
const SEARCH_WAIT = 90; // ms after a keystroke before the matches are redrawn
const SUPPORT_TEXT = 'Contact support'; // a support link made with no text highlighted

const KINDS = [['internal', 'Internal page'], ['url', 'URL'], ['support', 'Support widget']];

/**
 * The pages matching `query` as pills, each carrying its file in
 * `data-page-href`; the page `current` (an href) is ticked, and comes first
 * while nothing is searched for. A page whose name another shares says which
 * section it is in; an unlisted one says so.
 */
export function pageMatchPills(pages, query, current = '', max = MAX_SHOWN) {
  if (!Array.isArray(pages)) return [];
  const now = current ? pageForHref(pages, current) : null;
  let found = rankPages(pages, query);
  if (now && !String(query ?? '').trim()) found = [now, ...found.filter(p => p !== now)];
  return found.slice(0, max).map(page => {
    const pill = menuPill(page.label);
    pill.dataset.pageHref = page.href;
    pill.tabIndex = -1;
    pill.setAttribute('aria-pressed', String(page === now));
    const sub = [page.twin && page.section, page.unlisted && 'Unlisted'].filter(Boolean).join(' · ');
    if (sub) {
      const small = document.createElement('span');
      small.className = 'mb-fm__sub';
      small.textContent = sub;
      pill.append(small);
    }
    pill.append(menuTick());
    return pill;
  });
}

/**
 * What a link is made over: the range of the source it replaces and the text
 * it keeps. On a link (or support link) there already is, the whole of it and
 * its own text; otherwise the selection, less the blank space at its ends
 * (that stays outside the link), its line breaks read as spaces.
 * @returns {{ start: number, end: number, text: string, link: object|null, support: object|null }}
 */
export function linkTarget(value, selStart, selEnd) {
  const support = supportAt(value, selStart, selEnd);
  if (support) return { start: support.start, end: support.end, text: support.text, link: null, support };
  const link = linkAt(value, selStart, selEnd);
  if (link) return { start: link.start, end: link.end, text: link.text, link, support: null };
  const lo = Math.min(selStart, selEnd);
  const picked = value.slice(lo, Math.max(selStart, selEnd));
  const lead = picked.length - picked.trimStart().length;
  const text = picked.trim();
  if (!text) return { start: lo, end: lo + picked.length, text: '', link: null, support: null };
  return { start: lo + lead, end: lo + lead + text.length, text: text.replace(/\s*\n\s*/g, ' '), link: null, support: null };
}

/**
 * @param {object} rte   the editor (richTextEditor.js), with its float (attachFloat)
 * @param {object} api
 * @param {(rte, res) => void} api.applyResult      write a new source value and selection
 * @param {(rte) => {value, selStart, selEnd}} api.currentSelection
 * @param {(rte) => void} api.clearArmed            drop a format waiting for the next typed text
 * @returns {{ open(): void, close(): void, isOpen(): boolean }}
 */
export function attachLinkMenu(rte, api) {
  const { surface } = rte;
  let value = '';      // the source when the menu opened
  let target = null;   // linkTarget() of the selection then
  let kind = 'internal';
  let pages = null;
  let timer = 0;

  const host = menuHost('mb-link-pills');
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-label', 'Link');
  const group = menuGroup('Link');
  const kindPills = KINDS.map(([key, label]) => {
    const pill = menuPill(label);
    pill.dataset.kind = key;
    pill.append(menuTick());
    return pill;
  });
  const off = menuPill('Remove link', { extraClass: '--remove' });
  off.dataset.remove = '';
  off.prepend(iconGlyph('x'));
  group.row.append(...kindPills, off);
  const fieldRow = menuRow();
  const input = menuInput('text');
  const add = menuPill('Add link');
  add.dataset.add = '';
  fieldRow.append(input, add);
  const matches = menuRow();
  const note = document.createElement('p');
  note.className = 'mb-fm__note';
  group.el.append(fieldRow, matches, note);
  host.append(group.el);
  document.body.append(host);
  const veil = createVeil();

  const isOpen = () => !host.hidden;
  const currentHref = () => (target?.link && isInternalHrefShape(target.link.href) ? target.link.href : '');

  function draw() {
    for (const pill of kindPills) pill.setAttribute('aria-pressed', String(pill.dataset.kind === kind));
    fieldRow.hidden = kind === 'support';
    add.hidden = kind !== 'url';
    const pills = kind === 'internal' ? pageMatchPills(pages, input.value, currentHref()) : [];
    matches.replaceChildren(...pills);
    matches.hidden = !pills.length;
    note.textContent = kind === 'support' ? 'Opens the support widget popup instead of going to a page.'
      : kind !== 'internal' || pills.length ? ''
        : !pages ? 'Loading pages…' : input.value.trim() ? 'No pages match.' : 'No pages found.';
    note.hidden = !note.textContent;
    place();
  }

  function setKind(next, { focus = true } = {}) {
    kind = next;
    clearTimeout(timer);
    input.value = kind === 'url' && target?.link && !currentHref() ? target.link.href : '';
    input.placeholder = kind === 'url' ? 'https://…' : 'Search pages…';
    input.setAttribute('aria-label', kind === 'url' ? 'Link address' : 'Search pages');
    draw();
    if (focus && kind !== 'support') input.focus({ preventScroll: true });
  }

  function place() {
    const at = rte.float?.at;
    if (host.hidden || !at) return;
    const box = { left: at.left - window.scrollX, top: at.top - window.scrollY, bottom: at.bottom - window.scrollY };
    host.style.maxWidth = `${menuMaxWidth(surface.getBoundingClientRect().width)}px`;
    host.style.left = '0px';
    host.style.top = '0px';
    // Under the text (the matches change as they are searched), above it with no room there.
    const size = { w: host.offsetWidth, h: host.offsetHeight };
    const view = menuView();
    const below = box.bottom + 8 + size.h <= view.bottom || box.top - 8 - size.h < view.top;
    const spot = below
      ? { x: Math.max(8, Math.min(box.left, view.width - size.w - 8)), y: box.bottom + 8, up: false }
      : placeAround(box, size, view, { gap: 8 });
    host.classList.toggle('--up', spot.up);
    host.style.left = `${Math.round(spot.x + window.scrollX)}px`;
    host.style.top = `${Math.round(spot.y + window.scrollY)}px`;
    veil.show(surface.getBoundingClientRect(), getComputedStyle(surface).borderRadius);
  }

  function open() {
    const saved = api.currentSelection(rte);
    value = saved.value;
    target = linkTarget(value, saved.selStart, saved.selEnd);
    off.hidden = !target.link && !target.support;
    host.hidden = false;
    document.addEventListener('mousedown', onDocDown, true);
    setKind(target.support ? 'support' : target.link && !currentHref() ? 'url' : 'internal');
    playIn(host);
    if (kind === 'support') kindPills[2].focus({ preventScroll: true });
    if (!pages) loadInternalPages().then(list => { pages = list; if (!host.hidden) draw(); }).catch(() => { pages = []; if (!host.hidden) draw(); });
  }

  function close({ refocus = false } = {}) {
    if (host.hidden) return;
    clearTimeout(timer);
    host.hidden = true;
    veil.hide();
    matches.replaceChildren();
    document.removeEventListener('mousedown', onDocDown, true);
    if (!refocus || !surface.isConnected) return;
    // The caret goes back where it was in the text.
    surface.focus({ preventScroll: true });
    const range = rte.float?.range;
    if (range && surface.contains(range.startContainer) && surface.contains(range.endContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  const finish = res => {
    close();
    api.clearArmed(rte);
    api.applyResult(rte, res);
  };

  function choosePage(href) {
    const page = href && pages ? pageForHref(pages, href) : null;
    if (!href) return;
    finish(applyLink(value, target.start, target.end, target.text || page?.label || href, href));
  }

  function addUrl() {
    const url = input.value.trim().replace(/[\s)]/g, '');
    if (!url) return;
    finish(applyLink(value, target.start, target.end, target.text || url, url));
  }

  function remove() {
    const end = target.start + target.text.length;
    finish({ value: value.slice(0, target.start) + target.text + value.slice(target.end), selStart: target.start, selEnd: end });
  }

  const onDocDown = e => { if (e.target instanceof Node && !host.contains(e.target)) close(); };

  // A press on a pill must not take the focus from the field.
  host.addEventListener('mousedown', e => { if (e.target !== input) e.preventDefault(); });
  host.addEventListener('click', e => {
    const pill = e.target instanceof Element ? e.target.closest('.mb-fm__pill') : null;
    if (!pill) return;
    if (pill.dataset.remove != null) remove();
    else if (pill.dataset.add != null) addUrl();
    else if (pill.dataset.pageHref) choosePage(pill.dataset.pageHref);
    else if (pill.dataset.kind === 'support') {
      // Already one: nothing to make. Otherwise the kind is the whole choice.
      if (target.support) setKind('support', { focus: false });
      else finish(applySupport(value, target.start, target.end, target.text || SUPPORT_TEXT));
    } else if (pill.dataset.kind) setKind(pill.dataset.kind);
  });
  input.addEventListener('input', () => {
    if (kind !== 'internal') return;
    clearTimeout(timer);
    timer = setTimeout(draw, SEARCH_WAIT);
  });
  host.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close({ refocus: true }); return; }
    if (e.target === input) {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(timer);
        if (kind === 'url') addUrl();
        else if (input.value.trim() && pages) choosePage(rankPages(pages, input.value, 1)[0]?.href);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        clearTimeout(timer);
        draw();
        (matches.querySelector('.mb-fm__pill') ?? kindPills[0]).focus({ preventScroll: true });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        (kindPills.find(p => p.dataset.kind === kind) ?? kindPills[0]).focus({ preventScroll: true });
      }
      return;
    }
    const focus = document.activeElement;
    // Up from the matches' first row, or Down from the kinds, goes to the field.
    if (!fieldRow.hidden && focus instanceof Element) {
      const inMatches = matches.contains(focus);
      const firstTop = matches.firstElementChild?.getBoundingClientRect().top;
      const toField = (e.key === 'ArrowUp' && (focus === add || (inMatches && focus.getBoundingClientRect().top <= firstTop + 1)))
        || (e.key === 'ArrowDown' && group.row.contains(focus));
      if (toField) { e.preventDefault(); input.focus({ preventScroll: true }); return; }
    }
    stepPills(host, e);
  });

  const onResize = () => place();
  window.addEventListener('resize', onResize);
  rte.cleanups?.push(() => {
    clearTimeout(timer);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('mousedown', onDocDown, true);
    host.remove();
    veil.remove();
  });

  return { open, close, isOpen };
}
