// Bidirectional position map between the rich-text contentEditable surface and
// the markdown source string. The markdown string is the source of truth; this
// module translates DOM selections to source offsets (to feed the existing
// markdownToolbarActions transforms) and back (to restore the caret after a
// re-render). DOM-free except placeCaret, so the rest is unit tested with a
// fake DOM in tests/richEditorMapping.test.mjs.

import { supportMarkup, supportTextOffset, labelMarkup, labelTextOffset, iconMarkup, atomInnerText } from './markdownInline.js';

// A label's text as the source can hold it: no tag can open or close inside
// the span, and it stays on one line.
const labelText = text => text.replace(/[<>\n\r]/g, '');

const TEXT_NODE = 3, ELEMENT_NODE = 1;

// Editor tag -> markdown delimiter. Mirrors renderHtml's TAG map and
// renderMarkdown's MARK_DELIM, plus the browser synonyms (b/i, del/strike) that
// contentEditable / paste can produce.
const TAG_MARKER = {
  strong: '**', b: '**',
  em: '*', i: '*',
  u: '^^',
  s: '~~', strike: '~~', del: '~~',
  mark: '==',
  code: '`',
};

// Walk `root`'s descendants in document order, reconstructing the markdown
// source string. Hooks let callers capture source positions during the walk:
//   onText(textNode, srcStart)          — fired for each non-empty text node
//   onBoundary(parentEl, childIndex, srcLen) — fired at every child slot
//                                          (0..childCount) of every element,
//                                          so element-anchored selections map.
// Returns the reconstructed markdown string.
//
// White space at the edge of a mark is written OUTSIDE its markers
// (`<strong> a</strong>` is ` **a**`, never `** a**`): a marker beside white
// space is not a marker to the published site or to this editor's own reader,
// so a space typed at the start or end of bold text would otherwise turn the
// whole run into literal asterisks at the next redraw. A text node holding such
// a space no longer maps to the source in one straight run, so onText is given
// a third argument, `remap`: the source offset of a place in the node is
// `remap(srcStart + offsetInNode)`. (Right after a render no mark has a space
// at its edge and `remap` changes nothing.) The hooks fire once the walk is
// over, in document order.
export function buildSource(root, onText, onBoundary) {
  let out = '';
  // Each hoist swaps a run of white space with a marker beside it, which moves
  // the places inside that run and no others: { from, to, by } shifts the
  // offsets in [from, to) noted before the swap.
  const rules = [];
  const remap = (p) => { for (const r of rules) if (p >= r.from && p < r.to) p += r.by; return p; };
  const calls = [];
  const textHook = onText, boundaryHook = onBoundary;
  if (textHook) onText = (node, start) => { calls.push(() => textHook(node, start, remap)); };
  if (boundaryHook) onBoundary = (parent, idx, srcLen) => { calls.push(() => boundaryHook(parent, idx, remap(srcLen))); };
  // A <div>/<p> whose sole child is a <br> is the browser's empty-line shape:
  // the wrapper stands for the line, the <br> is only a caret placeholder and
  // must not add a second newline. (A bare root-level <br> is still a real line
  // break — br-based documents come straight from the renderer.)
  const isEmptyLine = (node) =>
    node !== root && node.nodeType === ELEMENT_NODE &&
    (node.tagName.toLowerCase() === 'div' || node.tagName.toLowerCase() === 'p') &&
    node.childNodes.length === 1 && node.firstChild.nodeType === ELEMENT_NODE &&
    node.firstChild.tagName.toLowerCase() === 'br';
  // `depth` is the current list-nesting level: each <li> emits 4 spaces per level
  // before its prefix, and a nested <ul>/<ol> inside an <li> recurses at depth+1.
  // Blocks mode (the surface says so itself: `data-mb-blocks`, set by
  // attachRichSurface): the root holds one element per block (<p>, <ul>, <ol>;
  // richBlocks.js draws them) and blocks are a blank line apart, an empty <p>
  // being an empty block. Anything else found at the root (text the browser
  // put there) is read as a paragraph of its own.
  const blocksMode = !!root.getAttribute && root.getAttribute('data-mb-blocks') != null;
  const tagOf = (node) => (node && node.nodeType === ELEMENT_NODE ? node.tagName.toLowerCase() : '');
  const isList = (node) => tagOf(node) === 'ul' || tagOf(node) === 'ol';
  const walk = (parent, inListItem = false, depth = 0) => {
    const kids = parent.childNodes;
    const atRoot = blocksMode && parent === root;
    let blockCount = 0;   // blocks emitted so far (root, blocks mode)
    let implicit = false; // inside a run of loose root nodes read as one paragraph
    let listCount = 0;    // items / lists emitted so far in this <ul>/<ol>
    // True while the previous sibling was a top-level list: markdown needs a
    // blank line after a list, or the next line lazily continues the last item.
    let prevWasList = false;
    if (onBoundary) onBoundary(parent, 0, out.length);
    for (let k = 0; k < kids.length; k++) {
      const child = kids[k];
      if (atRoot) {
        const ctag = tagOf(child);
        if (ctag === 'p' || ctag === 'div' || ctag === 'ul' || ctag === 'ol') {
          if (blockCount++) out += '\n\n';
          implicit = false;
          walk(child, false, 0);
          if (onBoundary) onBoundary(parent, k + 1, out.length);
          continue;
        }
        // A bare <br> at the root is what the browser leaves in an emptied surface.
        const nothing = ctag === 'br' || (child.nodeType === TEXT_NODE && !child.nodeValue) || (child.nodeType !== TEXT_NODE && child.nodeType !== ELEMENT_NODE);
        if (nothing) { if (onBoundary) onBoundary(parent, k + 1, out.length); continue; }
        if (!implicit) { if (blockCount++) out += '\n\n'; implicit = true; }
      }
      if (child.nodeType === TEXT_NODE) {
        if (child.nodeValue) {
          if (prevWasList) { out += '\n\n'; prevWasList = false; }
          if (onText) onText(child, out.length); out += child.nodeValue;
        }
      } else if (child.nodeType === ELEMENT_NODE) {
        const tag = child.tagName.toLowerCase();
        const afterList = prevWasList;
        prevWasList = (tag === 'ul' || tag === 'ol') && !inListItem;
        if (tag === 'br') {
          // Inside a list item a <br> is a browser placeholder (empty <li>) or a
          // soft break we can't represent on a single item line — emit nothing.
          // An empty-line wrapper's placeholder <br> is silent too: its parent
          // <div>/<p> already contributed the newline.
          // In blocks mode a paragraph's closing <br> is the browser's too.
          if (!inListItem && !isEmptyLine(parent) && !(blocksMode && k === kids.length - 1)) out += '\n';
        } else {
          const marker = TAG_MARKER[tag];
          // Drop an emptied mark element (no text inside) rather than emit bare
          // delimiters: an empty <strong> must serialize to '' not '****', which
          // would corrupt the source and render literally. Happens when the user
          // deletes all the text inside a mark but the browser keeps the wrapper.
          // A mark holding nothing but white space is that white space: there
          // is nothing for its markers to stand against. (Code keeps its spaces:
          // the backtick has no such rule.)
          if (marker) {
            if (marker === '`' ? child.textContent : child.textContent.trim()) {
              const open = out.length;
              out += marker;
              walk(child, inListItem, depth);
              out = marker === '`' ? out + marker : closeMark(out, open, marker);
            } else { walk(child, inListItem, depth); }
          }
          else if (tag === 'a' && child.getAttribute('data-support') != null) {
            // A support-widget link is atomic: emit the canonical anchor from its text and
            // don't walk inside (any inner marks the browser added are dropped), so
            // the DOM->source sync can never downgrade or corrupt the raw HTML.
            const txt = child.textContent;
            if (onText && child.firstChild && child.firstChild.nodeType === TEXT_NODE) onText(child.firstChild, out.length + supportTextOffset);
            out += supportMarkup(txt);
          }
          else if (tag === 'span' && /(?:^|\s)mb-label(?:\s|$)/.test(child.getAttribute('class') || '')) {
            // A label pill is typed into where it stands, so every piece of
            // text inside it maps to its own place in the source. What is
            // emitted is still the canonical class-only span: the colour comes
            // from the slug alone (never the painted inline style), icon atoms
            // go back to their shortcodes (never their <svg>), any other
            // element the browser left inside is flattened to its text, and
            // the text itself can hold no tag or line break. A pill emptied of
            // its text is no pill: nothing is emitted for it.
            const cls = child.getAttribute('class') || '';
            const slug = (cls.match(/mb-label-([a-z0-9-]+)/) || [])[1] || '';
            const open = out.length;
            let inner = '';
            // (An emptied pill has no place in the source: a caret left in
            // it maps to where the pill stood.)
            const empty = !labelText(atomInnerText(child));
            const at = () => (empty ? open : open + labelTextOffset(slug) + inner.length);
            if (onBoundary) onBoundary(child, 0, at());
            const parts = child.childNodes;
            for (let j = 0; j < parts.length; j++) {
              const part = parts[j];
              if (part.nodeType === TEXT_NODE) {
                if (part.nodeValue) { if (onText) onText(part, at()); inner += labelText(part.nodeValue); }
              } else if (part.nodeType === ELEMENT_NODE) {
                const icon = part.getAttribute && part.getAttribute('data-mb-icon');
                inner += icon ? iconMarkup(icon) : labelText(atomInnerText(part));
              }
              if (onBoundary) onBoundary(child, j + 1, at());
            }
            if (inner) out += labelMarkup(slug, inner);
          }
          else if (tag === 'span' && child.getAttribute('data-mb-icon')) {
            // An icon atom has no text of its own: emit the shortcode from its
            // name and never walk inside — the painted <svg> must not serialize.
            // Caret mapping goes through onBoundary (there is no text node).
            out += iconMarkup(child.getAttribute('data-mb-icon'));
          }
          else if (tag === 'a') { out += '['; walk(child, inListItem, depth); out += '](' + (child.getAttribute('href') || '') + ')'; }
          else if (tag === 'ul' || tag === 'ol') {
            // A nested list lives inside an <li>: open it with a newline and step
            // one level deeper. A top-level list keeps the current depth.
            // A list standing straight inside a list (the browser's own
            // outdent can leave one) is read as nested under the item above it.
            if (inListItem) { out += '\n'; walk(child, false, depth + 1); }
            else if (isList(parent)) { if (listCount++) out += '\n'; walk(child, false, depth + 1); }
            else { walk(child, false, depth); }
          }
          else if (tag === 'li') {
            // One source line per item: indentation (4 spaces × depth), a '- ' /
            // 'N. ' prefix, content (which may include a nested list), then a
            // newline between items. The list element itself emits no newlines —
            // those around it belong to the neighbouring text runs.
            const siblings = [];
            for (const n of parent.childNodes) {
              if (n.nodeType === ELEMENT_NODE && n.tagName.toLowerCase() === 'li') siblings.push(n);
            }
            const idx = siblings.indexOf(child);
            const ordered = parent.tagName.toLowerCase() === 'ol';
            if (listCount++) out += '\n';
            out += '    '.repeat(depth) + (ordered ? `${idx + 1}. ` : '- ');
            walk(child, true, depth);
          }
          else if (tag === 'div' || tag === 'p') {
            // After a list a paragraph needs a blank line, not just a newline —
            // unless the block is itself an empty line, which IS the blank line
            // (the following block's own newline completes the pair).
            if (out.length) out += (afterList && !isEmptyLine(child)) ? '\n\n' : '\n';
            walk(child, inListItem, depth);
          }
          else { walk(child, inListItem, depth); } // unknown element -> unwrap to contents
        }
      }
      if (onBoundary) onBoundary(parent, k + 1, out.length);
    }
  };
  // Close the mark opened at `open`, moving the white space at either edge of
  // what it holds outside the markers.
  const closeMark = (src, open, marker) => {
    const m = marker.length;
    const inner = src.slice(open + m);
    if (!inner.trim()) return src + marker;
    const lead = inner.length - inner.trimStart().length;
    const trail = inner.length - inner.trimEnd().length;
    if (lead) {
      src = src.slice(0, open) + inner.slice(0, lead) + marker + inner.slice(lead);
      rules.push({ from: open + m, to: open + m + lead, by: -m });
    }
    if (!trail) return src + marker;
    const end = src.length;
    rules.push({ from: end - trail + 1, to: end + 1, by: m });
    return src.slice(0, end - trail) + marker + src.slice(end - trail);
  };
  walk(root);
  for (const call of calls) call();
  return out;
}

// Convenience: just the markdown string (used to sync the textarea on input).
export function serialize(root) { return buildSource(root); }

// Translate a DOM Selection (anchor/focus) into source offsets within the
// reconstructed markdown string. Handles text-node anchors (offset = chars into
// the node) and element anchors (offset = child index). Returns the normalized
// { value, selStart<=selEnd }. If a boundary is not found (detached node), it
// falls back to the end of the value.
export function serializeWithSelection(root, selection) {
  let a = null, f = null;
  const onText = (node, srcStart, remap) => {
    if (selection.anchorNode === node && node.nodeType === TEXT_NODE) a = remap(srcStart + selection.anchorOffset);
    if (selection.focusNode === node && node.nodeType === TEXT_NODE) f = remap(srcStart + selection.focusOffset);
  };
  const onBoundary = (parent, idx, srcLen) => {
    if (selection.anchorNode === parent && parent.nodeType !== TEXT_NODE && selection.anchorOffset === idx) a = srcLen;
    if (selection.focusNode === parent && parent.nodeType !== TEXT_NODE && selection.focusOffset === idx) f = srcLen;
  };
  const value = buildSource(root, onText, onBoundary);
  if (a === null) a = value.length;
  if (f === null) f = value.length;
  return { value, selStart: Math.min(a, f), selEnd: Math.max(a, f) };
}

// Map a source offset to a position in the (freshly rendered) DOM. Valid only
// right after a render, when the DOM round-trips to the same source string.
// Walks the text nodes in document order; returns the first text node whose
// source span reaches `target`, clamped into that node. Offsets sitting in a
// delimiter/link-syntax gap clamp to the start of the following text node;
// offsets past the end clamp to the end of the last text node.
export function locateOffset(root, target) {
  const texts = [];
  const bounds = [];
  buildSource(root,
    (node, start) => texts.push({ node, start, len: node.nodeValue.length }),
    (parent, idx, srcLen) => bounds.push({ parent, idx, srcLen }));
  // A block with no text in it (an empty paragraph or list item, or one that
  // holds only an icon) has no text node to stand in: when the offset is in no
  // text node's own run, a place inside such a block that maps to it is taken.
  if (!texts.some(t => target >= t.start && target <= t.start + t.len)) {
    const hollow = bounds.find(b => b.srcLen === target && b.parent !== root
      && (b.parent.tagName === 'P' || b.parent.tagName === 'LI' || b.parent.tagName === 'DIV')
      // (An item's nested list is not its own text.)
      && ![...b.parent.childNodes].some(c => c.textContent && !(c.nodeType === ELEMENT_NODE && (c.tagName === 'UL' || c.tagName === 'OL'))));
    if (hollow) return { node: hollow.parent, offset: hollow.idx };
  }
  for (const t of texts) {
    if (target <= t.start + t.len) {
      return { node: t.node, offset: Math.max(0, Math.min(target - t.start, t.len)) };
    }
  }
  // Past every text node. An element boundary may still sit deeper into the
  // source than the last text node — e.g. the caret belongs inside a trailing
  // empty <li>, whose '- ' prefix contributes source chars but holds no text
  // node. Prefer the deepest such boundary; otherwise keep the old behaviour
  // (end of last text node, or root for an empty surface).
  const lastEnd = texts.length ? texts[texts.length - 1].start + texts[texts.length - 1].len : -1;
  let best = null;
  for (const b of bounds) {
    if (b.srcLen <= target && b.srcLen > lastEnd && (!best || b.srcLen > best.srcLen)) best = b;
  }
  if (best) return { node: best.parent, offset: best.idx };
  const last = texts[texts.length - 1];
  if (last) return { node: last.node, offset: last.len };
  return { node: root, offset: 0 };
}

// Apply a selection at the given source offsets to the live document. DOM-only
// (needs document/window) so it is exercised by manual QA, not unit tests.
export function placeCaret(root, selStart, selEnd) {
  const s = locateOffset(root, selStart);
  const e = locateOffset(root, selEnd);
  const range = document.createRange();
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}
