// Block structure for the in-page rich surface (attachRichSurface): the text is
// drawn as the page draws it (a <p> per paragraph, <ul>/<ol> for lists) and the
// keys that change that structure (Enter, Backspace / Delete at an edge, a
// selection across lines, paste) are worked out here on the markdown source,
// never left to the browser's own contentEditable.
//
// The CANONICAL source this module writes, and richEditorMapping.js reads back
// from the surface:
//   - blocks are separated by exactly one blank line;
//   - a paragraph is one line (soft-wrapped source lines are joined by a space,
//     as the page shows them);
//   - a list is consecutive item lines, 4 spaces per level, ordered items
//     numbered from 1 at every level; lists of one kind with only a blank line
//     between them are one list (as they are on the published site);
//   - a ``` fence is kept verbatim;
//   - an EMPTY paragraph (a line the caret can stand on with nothing typed yet)
//     is an empty block: "a\n\n\n\nb" is a, an empty paragraph, b.
//
// Pure, except htmlToMarkdown, which walks DOM nodes it is handed.

import { parseInline, renderHtml, matchListLine, markSpans, labelMarkup, iconMarkup, atomInnerText } from './markdownInline.js';

const FENCE_OPEN_RE = /^\s*```/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const ITEM_RE = /^( *)(- |\d+\. )(.*)$/;

const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One list read off lines[i..]: the items at the depth of lines[i], deeper lines
// as child lists of the item above them. A shallower line, or a line of the
// other kind at this depth, ends it. Depths in the tree are the tree's own: a
// line indented two levels under its parent is still one level down.
function parseList(lines, i, depth) {
  const kind = matchListLine(lines[i]).kind;
  const items = [];
  while (i < lines.length) {
    const it = matchListLine(lines[i]);
    if (!it || it.depth < depth) break;
    if (it.depth > depth) {
      const [sub, next] = parseList(lines, i, it.depth);
      items[items.length - 1].children.push(sub);
      i = next;
      continue;
    }
    if (it.kind !== kind) break;
    items.push({ line: i, content: it.content, children: [] });
    i++;
  }
  return [{ kind, items }, i];
}

/**
 * `text` as blocks. Each block has `from` / `to` (its first and last line):
 *   { type: 'p', from, to, empty? }   a paragraph (empty: an empty one, from === to)
 *   { type: 'list', from, to, tree }  tree = { kind, items: [{ line, content, children: tree[] }] }
 *   { type: 'fence', from, to }
 * Returns { lines, starts, blocks } (`starts[i]` is the offset of line i).
 */
export function splitBlocks(text) {
  const lines = String(text ?? '').split('\n');
  const starts = [];
  { let acc = 0; for (const l of lines) { starts.push(acc); acc += l.length + 1; } }
  const blocks = [];
  let real = false; // a block that is not an empty paragraph has been read
  let blanks = 0;
  let blankFrom = 0;
  // The empty paragraphs a run of blank lines stands for (see the header).
  const flushBlanks = atEnd => {
    if (!blanks) return;
    const count = real ? Math.floor((atEnd ? blanks : blanks - 1) / 2) : Math.floor(blanks / 2) + (atEnd ? 1 : 0);
    for (let k = 0; k < count; k++) {
      const at = blankFrom + (real ? 1 : 0) + 2 * k;
      blocks.push({ type: 'p', empty: true, from: at, to: at });
    }
    blanks = 0;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (!blanks) blankFrom = i;
      blanks++;
      i++;
      continue;
    }
    flushBlanks(false);
    real = true;
    if (FENCE_OPEN_RE.test(line)) {
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) if (FENCE_CLOSE_RE.test(lines[j])) { close = j; break; }
      if (close !== -1) { blocks.push({ type: 'fence', from: i, to: close }); i = close + 1; continue; }
    }
    if (matchListLine(line)) {
      const [tree, next] = parseList(lines, i, matchListLine(line).depth);
      const prev = blocks[blocks.length - 1];
      // Only blank lines since a list of the same kind: the same list goes on.
      if (prev && prev.type === 'list' && prev.tree.kind === tree.kind) {
        prev.tree.items.push(...tree.items);
        prev.to = next - 1;
      } else {
        blocks.push({ type: 'list', from: i, to: next - 1, tree });
      }
      i = next;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j].trim() && !matchListLine(lines[j]) && !FENCE_OPEN_RE.test(lines[j])) j++;
    blocks.push({ type: 'p', from: i, to: j - 1 });
    i = j;
  }
  flushBlanks(true);
  return { lines, starts, blocks };
}

// A paragraph's source lines as [offset in line, length] pieces to join with a space.
function paraPieces(lines, b) {
  const out = [];
  for (let i = b.from; i <= b.to; i++) {
    const line = lines[i];
    if (b.from === b.to) { out.push([i, 0, line.length]); continue; }
    const lead = i === b.from ? 0 : line.length - line.trimStart().length;
    const end = i === b.to ? line.length : line.trimEnd().length;
    out.push([i, lead, Math.max(0, end - lead)]);
  }
  return out;
}

/**
 * `text` in the canonical form, with source offsets carried across: returns
 * { value, offsets } where offsets[k] is where `at[k]` now stands. An offset in
 * something that went (a blank line, a list marker) moves to the text after it.
 */
export function canonBlocks(text, at = []) {
  const src = String(text ?? '');
  const { lines, starts, blocks } = splitBlocks(src);
  let out = '';
  const segs = []; // { src, out, len }: runs copied as they stand
  const copy = (from, len) => { segs.push({ src: from, out: out.length, len }); out += src.substr(from, len); };
  let first = true;
  const emitList = (list, depth) => list.items.forEach((it, idx) => {
    if (!first) out += '\n';
    first = false;
    out += '    '.repeat(depth) + (list.kind === 'ol' ? `${idx + 1}. ` : '- ');
    copy(starts[it.line] + lines[it.line].length - it.content.length, it.content.length);
    it.children.forEach(sub => emitList(sub, depth + 1));
  });
  blocks.forEach((b, n) => {
    if (n) out += '\n\n';
    if (b.empty) { segs.push({ src: starts[b.from], out: out.length, len: 0 }); return; }
    if (b.type === 'fence') { copy(starts[b.from], starts[b.to] + lines[b.to].length - starts[b.from]); return; }
    if (b.type === 'list') { first = true; emitList(b.tree, 0); return; }
    paraPieces(lines, b).forEach(([i, off, len], k) => { if (k) out += ' '; copy(starts[i] + off, len); });
  });
  const map = p => {
    for (const s of segs) if (p <= s.src + s.len) return s.out + Math.max(0, p - s.src);
    return out.length;
  };
  return { value: out, offsets: at.map(map) };
}

/** `text` in the canonical form without its empty paragraphs: what is kept. */
export function withoutEmptyParagraphs(text) {
  const { value } = canonBlocks(text);
  const { lines, blocks } = splitBlocks(value);
  return blocks.filter(b => !b.empty).map(b => lines.slice(b.from, b.to + 1).join('\n')).join('\n\n');
}

function listHtml(list) {
  return `<${list.kind}>${list.items.map(it =>
    `<li>${renderHtml(parseInline(it.content))}${it.children.map(listHtml).join('')}</li>`).join('')}</${list.kind}>`;
}

/**
 * The surface's HTML for `text`: one element per block, nothing between them.
 * Text with nothing in it is an empty surface (its placeholder shows).
 */
export function renderBlocksHtml(text) {
  const { lines, blocks } = splitBlocks(text);
  if (blocks.length === 1 && blocks[0].empty) return '';
  return blocks.map(b => {
    if (b.empty) return '<p><br></p>';
    if (b.type === 'fence') return `<p class="mb-rte-fencesrc">${lines.slice(b.from, b.to + 1).map(escapeHtml).join('<br>')}</p>`;
    if (b.type === 'list') return listHtml(b.tree);
    return `<p>${renderHtml(parseInline(paraPieces(lines, b).map(([i, off, len]) => lines[i].substr(off, len)).join(' ')))}</p>`;
  }).join('');
}

// ── Edits ────────────────────────────────────────────────────────────────────
// Each takes the canonical value and source offsets and returns
// { value, selStart, selEnd } (to be put through canonBlocks: what they return
// need not be canonical), { noop: true } when the key does nothing here, or
// null when the browser's own handling is right (an edit inside one line).

const NOOP = { noop: true };

// Where `p` stands: its line, its block and that block's text.
function locate(value, p) {
  const sb = splitBlocks(value);
  let li = sb.lines.length - 1;
  for (let i = 0; i < sb.lines.length; i++) if (p <= sb.starts[i] + sb.lines[i].length) { li = i; break; }
  const bi = sb.blocks.findIndex(b => li >= b.from && li <= b.to);
  const block = bi < 0 ? null : sb.blocks[bi];
  const texts = sb.blocks.map(b => sb.lines.slice(b.from, b.to + 1).join('\n'));
  return { ...sb, li, bi, block, texts, lineStart: sb.starts[li], line: sb.lines[li], blockStart: block ? sb.starts[block.from] : 0 };
}

function itemOf(line) {
  const m = ITEM_RE.exec(line);
  return m ? { indent: m[1], marker: m[2], content: m[3], prefix: m[1].length + m[2].length, depth: Math.floor(m[1].length / 4) } : null;
}

// The value made of `texts` (one per block), with the caret `off` into block `k`.
function rebuild(texts, k, off) {
  let caret = off;
  for (let i = 0; i < k; i++) caret += texts[i].length + 2;
  return { value: texts.join('\n\n'), selStart: caret, selEnd: caret };
}

// One line of text cut in two at `col` without breaking what it stands in: a
// cut at the inner edge of a mark moves outside it, a cut inside a link, a label
// or a support link moves to its end, and a mark cut through is closed on the
// left and opened again on the right. Returns [head, tail].
const ATOM_RE = /\[[^\]\n]*\]\([^)\n]*\)|<span class=["']mb-label [^>]*>[^<]*<\/span>|<a\s+href="#"[^>]*>[^<]*<\/a>|:lucide-[a-z0-9-]+:/g;
function cutLine(text, col) {
  for (const m of text.matchAll(ATOM_RE)) {
    if (col > m.index && col < m.index + m[0].length) col = m.index + m[0].length;
  }
  const spans = markSpans(text);
  for (let moved = true; moved;) {
    moved = false;
    for (const sp of spans) {
      if (col > sp.open[0] && col <= sp.open[1]) { col = sp.open[0]; moved = true; }
      else if (col >= sp.close[0] && col < sp.close[1]) { col = sp.close[1]; moved = true; }
    }
  }
  const through = spans.filter(sp => col > sp.open[1] && col < sp.close[0]); // outer first
  const close = through.map(sp => sp.marker).reverse().join('');
  const open = through.map(sp => sp.marker).join('');
  return [text.slice(0, col) + close, open + text.slice(col)];
}

// A selection across lines taken out, the value canonical again: { value, at }.
function cutOut(value, s, e) {
  const d = deleteRange(value, s, e);
  if (!d) return { value: value.slice(0, s) + value.slice(e), at: s };
  const c = canonBlocks(d.value, [d.selStart]);
  return { value: c.value, at: c.offsets[0] };
}

/** Enter: a new paragraph, a new item, or out of the list from an empty item. */
export function enterAt(value, s, e = s) {
  if (e > s) ({ value, at: s } = cutOut(value, s, e));
  const L = locate(value, s);
  if (!L.block) return NOOP;
  const { texts, bi } = L;
  const off = s - L.blockStart;
  if (L.block.type === 'list') {
    const it = itemOf(L.line);
    const lines = texts[bi].split('\n');
    const n = L.li - L.block.from;
    const next = n + 1 < lines.length ? itemOf(lines[n + 1]) : null;
    if (it.content === '' && !(next && next.depth > it.depth)) {
      if (it.depth > 0) { // an empty nested item steps out one level
        lines[n] = it.indent.slice(4) + it.marker;
        const caret = lines.slice(0, n).reduce((a, l) => a + l.length + 1, 0) + lines[n].length;
        return rebuild([...texts.slice(0, bi), lines.join('\n'), ...texts.slice(bi + 1)], bi, caret);
      }
      // An empty top-level item leaves the list: an empty paragraph in its place.
      const before = lines.slice(0, n).join('\n');
      const after = lines.slice(n + 1).join('\n');
      const parts = [...(n > 0 ? [before] : []), '', ...(n + 1 < lines.length ? [after] : [])];
      return rebuild([...texts.slice(0, bi), ...parts, ...texts.slice(bi + 1)], bi + (n > 0 ? 1 : 0), 0);
    }
    const fresh = it.indent + it.marker;
    const [h, t] = cutLine(it.content, Math.max(s - L.lineStart, it.prefix) - it.prefix);
    lines.splice(n, 1, fresh + h, fresh + t);
    const caret = lines.slice(0, n + 1).reduce((a, l) => a + l.length + 1, 0) + fresh.length;
    return rebuild([...texts.slice(0, bi), lines.join('\n'), ...texts.slice(bi + 1)], bi, caret);
  }
  const text = texts[bi];
  if (L.block.type === 'fence' && off > 0 && off < text.length) {
    return { value: value.slice(0, s) + '\n' + value.slice(s), selStart: s + 1, selEnd: s + 1 };
  }
  const [h, t] = L.block.type === 'fence' ? [text.slice(0, off), text.slice(off)] : cutLine(text, off);
  return rebuild([...texts.slice(0, bi), h, t, ...texts.slice(bi + 1)], bi + 1, 0);
}

/** Backspace with a bare caret at the start of an item or of a block. */
export function backspaceAt(value, p) {
  const L = locate(value, p);
  if (!L.block) return NOOP;
  const { texts, bi } = L;
  if (L.block.type === 'list') {
    const it = itemOf(L.line);
    if (p - L.lineStart > it.prefix) return null;
    const lines = texts[bi].split('\n');
    const n = L.li - L.block.from;
    if (it.depth > 0) { // a nested item steps out one level
      lines[n] = it.indent.slice(4) + it.marker + it.content;
      const caret = lines.slice(0, n).reduce((a, l) => a + l.length + 1, 0) + lines[n].length - it.content.length;
      return rebuild([...texts.slice(0, bi), lines.join('\n'), ...texts.slice(bi + 1)], bi, caret);
    }
    // A top-level item becomes a paragraph; what was nested under it steps out.
    let m = n + 1;
    while (m < lines.length && itemOf(lines[m]).depth > 0) { lines[m] = lines[m].slice(4); m++; }
    const before = lines.slice(0, n).join('\n');
    const after = lines.slice(n + 1).join('\n');
    const parts = [...(n > 0 ? [before] : []), it.content, ...(n + 1 < lines.length ? [after] : [])];
    return rebuild([...texts.slice(0, bi), ...parts, ...texts.slice(bi + 1)], bi + (n > 0 ? 1 : 0), 0);
  }
  if (p !== L.blockStart) return null;
  if (bi === 0) return NOOP;
  const prev = L.blocks[bi - 1];
  if (L.block.empty) return rebuild([...texts.slice(0, bi), ...texts.slice(bi + 1)], bi - 1, texts[bi - 1].length);
  if (prev.empty) return rebuild([...texts.slice(0, bi - 1), ...texts.slice(bi)], bi - 1, 0);
  if (prev.type === 'fence' || L.block.type === 'fence') return NOOP;
  // Joined to the end of the paragraph (or of the last item) above.
  return rebuild([...texts.slice(0, bi - 1), texts[bi - 1] + texts[bi], ...texts.slice(bi + 1)], bi - 1, texts[bi - 1].length);
}

/** Delete (forward) with a bare caret at the end of an item or of a block. */
export function deleteAt(value, p) {
  const L = locate(value, p);
  if (!L.block) return NOOP;
  const { texts, bi } = L;
  const keep = { selStart: p, selEnd: p };
  if (p !== L.lineStart + L.line.length) return null;
  if (L.block.type === 'list' && L.li < L.block.to) { // the next item joins this one
    const next = itemOf(L.lines[L.li + 1]);
    const cut = L.starts[L.li + 1] + next.prefix;
    return { value: value.slice(0, p) + value.slice(cut), ...keep };
  }
  if (L.block.type === 'fence' && L.li < L.block.to) return null;
  const nextBlock = L.blocks[bi + 1];
  if (!nextBlock) return NOOP;
  if (L.block.empty) return { ...rebuild([...texts.slice(0, bi), ...texts.slice(bi + 1)], bi, 0) };
  if (nextBlock.empty) return { value: texts.filter((_, k) => k !== bi + 1).join('\n\n'), ...keep };
  if (nextBlock.type === 'fence' || L.block.type === 'fence') return NOOP;
  const nextLines = texts[bi + 1].split('\n');
  const lead = nextBlock.type === 'list' ? itemOf(nextLines[0]).content : nextLines[0];
  const rest = nextLines.slice(1).join('\n');
  const merged = [...texts.slice(0, bi), texts[bi] + lead, ...(rest ? [rest] : []), ...texts.slice(bi + 2)];
  return { value: merged.join('\n\n'), ...keep };
}

/**
 * A selection across lines taken out: the start of its first line and the end
 * of its last become one line, of the first line's kind. Null inside one line.
 */
export function deleteRange(value, s, e) {
  const a = locate(value, s);
  const b = locate(value, e);
  if (a.li === b.li) return null;
  // Never through a list marker: an end in one stands at the item's text.
  const clamp = (L, p) => {
    if (L.block?.type !== 'list') return p;
    return Math.max(p, L.lineStart + itemOf(L.line).prefix);
  };
  const from = clamp(a, s);
  const to = clamp(b, e);
  // A mark the cut goes through is closed before it and opened again after it.
  const marksAt = (L, p) => (L.block?.type === 'fence' ? [] : markSpans(L.line)
    .filter(sp => p - L.lineStart >= sp.open[1] && p - L.lineStart <= sp.close[0]).map(sp => sp.marker));
  const left = marksAt(a, from);
  const right = marksAt(b, to);
  const same = left.join() === right.join();
  const close = same ? '' : left.slice().reverse().join('');
  const open = same ? '' : right.join('');
  const at = from + close.length;
  return { value: value.slice(0, from) + close + open + value.slice(to), selStart: at, selEnd: at };
}

/** Typed text taking the place of a selection across lines. Null inside one line. */
export function typeOver(value, s, e, data) {
  if (!deleteRange(value, s, e)) return null;
  const { value: v, at } = cutOut(value, s, e);
  return { value: v.slice(0, at) + data + v.slice(at), selStart: at + data.length, selEnd: at + data.length };
}

// Pasted markdown as blocks: every line of plain text a paragraph of its own.
function pastedBlocks(md) {
  const { lines, blocks } = splitBlocks(md);
  const out = [];
  for (const b of blocks) {
    if (b.empty) continue;
    const text = lines.slice(b.from, b.to + 1).join('\n');
    if (b.type === 'p') for (let i = b.from; i <= b.to; i++) out.push({ type: 'p', text: lines[i].trim() });
    else if (b.type === 'fence') out.push({ type: 'fence', text });
    else for (const t of canonBlocks(text).value.split('\n\n')) out.push({ type: 'list', text: t });
  }
  return out;
}

/**
 * Markdown pasted at the selection. One line goes in where the caret is; more
 * become blocks of their own (in a list: items of that list), the first and
 * last joined to the text either side of the caret when they are plain text.
 */
export function pasteAt(value, s, e, md) {
  md = String(md ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  // What was copied from the start of a line stays on a line of its own.
  const ownLine = /^[ \t]*\n/.test(md);
  md = md.replace(/^\s*\n|\s+$/g, '');
  if (e > s) ({ value, at: s } = cutOut(value, s, e));
  if (!md) return { value, selStart: s, selEnd: s };
  const inline = () => ({ value: value.slice(0, s) + md + value.slice(s), selStart: s + md.length, selEnd: s + md.length });
  if (!md.includes('\n') && !matchListLine(md)) return inline();
  const L = locate(value, s);
  if (!L.block || L.block.type === 'fence') return inline();
  const pasted = pastedBlocks(md);
  if (!pasted.length) return { value, selStart: s, selEnd: s };
  const { texts, bi } = L;

  if (L.block.type === 'list') {
    const it = itemOf(L.line);
    const prefix = it.indent + it.marker;
    const [h, tail] = cutLine(it.content, Math.max(s - L.lineStart, it.prefix) - it.prefix);
    const head = prefix + h;
    const added = [];
    pasted.forEach((p, k) => {
      if (p.type === 'list') added.push(...p.text.split('\n').map(l => it.indent + l));
      else if (k === 0 && !(ownLine && h)) added.push(head + p.text);
      else added.push(...p.text.split('\n').map(l => prefix + l));
    });
    // The item pasted into stays above what was pasted, unless it was empty.
    if ((pasted[0].type === 'list' || ownLine) && h) added.unshift(head);
    const caretLine = added.length - 1;
    const caretCol = added[caretLine].length;
    added[caretLine] += tail;
    const lines = texts[bi].split('\n');
    const n = L.li - L.block.from;
    lines.splice(n, 1, ...added);
    const caret = lines.slice(0, n + caretLine).reduce((a, l) => a + l.length + 1, 0) + caretCol;
    return rebuild([...texts.slice(0, bi), lines.join('\n'), ...texts.slice(bi + 1)], bi, caret);
  }

  const [head, tail] = cutLine(texts[bi], s - L.blockStart);
  const seq = pasted.map(p => p.text);
  if (pasted[0].type === 'p' && !ownLine) seq[0] = head + seq[0];
  else if (head) seq.unshift(head);
  const last = seq.length - 1;
  const caretOff = seq[last].length;
  if (pasted[pasted.length - 1].type === 'p') seq[last] += tail;
  else if (tail) seq.push(tail);
  return rebuild([...texts.slice(0, bi), ...seq, ...texts.slice(bi + 1)], bi + last, caretOff);
}

/**
 * The markdown a copy of [s, e) puts on the clipboard: the source itself, with
 * the first item's marker when the copy runs on from inside a list, and with a
 * mark that the selection cuts through closed (or opened) at the cut.
 */
export function copySlice(value, s, e) {
  if (e <= s) return '';
  const a = locate(value, s);
  let from = s;
  if (value.slice(s, e).includes('\n') && a.block?.type === 'list') from = a.lineStart;
  let pre = '';
  let post = '';
  for (const sp of markSpans(value)) {
    const opens = from <= sp.open[0] && e >= sp.open[1];
    const closes = from <= sp.close[0] && e >= sp.close[1];
    if (opens && !closes && e > sp.open[1] && e <= sp.close[0]) post = sp.marker + post;
    if (closes && !opens && from >= sp.open[1] && from < sp.close[0]) pre += sp.marker;
  }
  return pre + value.slice(from, e) + post;
}

// ── Pasted HTML ──────────────────────────────────────────────────────────────

const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'header', 'footer', 'main', 'aside', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'hr', 'pre', 'ul', 'ol', 'li', 'br']);
const SKIP_TAGS = new Set(['style', 'script', 'meta', 'title', 'head', 'link', 'img', 'svg', 'picture', 'video', 'audio', 'iframe', 'object', 'noscript', 'template']);
const TAG_MARK = { strong: '**', b: '**', em: '*', i: '*', u: '^^', s: '~~', strike: '~~', del: '~~', mark: '==', code: '`' };

/** True when clipboard HTML holds something plain text would lose (a list, a mark, a link). */
export function htmlHasStructure(html) {
  return /<(li|ol|ul|b|strong|i|em|a|u|s|del|strike|code|mark)\b/i.test(html || '');
}

/** The markdown for pasted HTML: paragraphs, lists (nested), marks and links. `root` is a parsed element. */
export function htmlToMarkdown(root) {
  const tagOf = n => (n.tagName || '').toLowerCase();
  const styleOf = el => String(el.getAttribute?.('style') || '').toLowerCase();
  const markersOf = el => {
    const tag = tagOf(el);
    const st = styleOf(el);
    if (tag === 'b' || tag === 'strong') return /font-weight:\s*(normal|[1-4]00)/.test(st) ? [] : ['**'];
    if (tag === 'i' || tag === 'em') return /font-style:\s*normal/.test(st) ? [] : ['*'];
    if (TAG_MARK[tag]) return [TAG_MARK[tag]];
    if (tag !== 'span') return [];
    const out = [];
    if (/font-weight:\s*(bold|[6-9]00)/.test(st)) out.push('**');
    if (/font-style:\s*italic/.test(st)) out.push('*');
    if (/text-decoration[^;]*line-through/.test(st)) out.push('~~');
    return out;
  };
  // White space at the edge of marked text goes outside the markers.
  const wrap = (inner, open, close) => {
    const core = inner.trim();
    if (!core) return inner;
    const lead = inner.length - inner.trimStart().length;
    return inner.slice(0, lead) + open + core + close + inner.slice(lead + core.length);
  };
  const hasBlocks = el => [...el.querySelectorAll('*')].some(d => BLOCK_TAGS.has(tagOf(d)));
  // Everything in `node` as one line of text; `lists` false leaves nested lists out.
  const inline = (node, lists = true) => {
    if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = tagOf(node);
    if (SKIP_TAGS.has(tag)) return '';
    if (!lists && (tag === 'ul' || tag === 'ol')) return '';
    if (tag === 'br') return ' ';
    const icon = node.getAttribute('data-mb-icon');
    if (icon) return iconMarkup(icon);
    const cls = node.getAttribute('class') || '';
    if (tag === 'span' && /(?:^|\s)mb-label(?:\s|$)/.test(cls)) {
      const slug = (cls.match(/mb-label-([a-z0-9-]+)/) || [])[1];
      const text = atomInnerText(node).replace(/[<>\n\r]/g, '');
      return slug && text ? labelMarkup(slug, text) : text;
    }
    let inner = '';
    for (const child of node.childNodes) inner += (BLOCK_TAGS.has(tagOf(child)) && inner && !/\s$/.test(inner) ? ' ' : '') + inline(child, lists);
    if (tag === 'a') {
      const href = node.getAttribute('href') || '';
      const text = inner.trim().replace(/[[\]]/g, '');
      return /^(https?:|mailto:)/i.test(href) && text ? wrap(inner.replace(/[[\]]/g, ''), '[', `](${href})`) : inner;
    }
    for (const m of markersOf(node).reverse()) inner = wrap(inner, m, m);
    return inner;
  };
  const blocks = [];
  let cur = '';
  const flush = () => { const t = cur.replace(/\s+/g, ' ').trim(); if (t) blocks.push(t); cur = ''; };
  const list = (el, depth, lines) => {
    let n = 0;
    for (const child of el.childNodes) {
      const tag = tagOf(child);
      if (tag === 'ul' || tag === 'ol') { list(child, depth + 1, lines); continue; } // a list straight inside a list
      if (tag !== 'li') continue;
      n++;
      const text = inline(child, false).replace(/\s+/g, ' ').trim();
      lines.push('    '.repeat(depth) + (tagOf(el) === 'ol' ? `${n}. ` : '- ') + text);
      for (const sub of child.querySelectorAll('ul, ol')) {
        // Only the lists that are this item's own, not ones deeper down.
        let up = sub.parentNode;
        while (up && up !== child && tagOf(up) !== 'li') up = up.parentNode;
        if (up === child) list(sub, depth + 1, lines);
      }
    }
    return lines;
  };
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { cur += child.nodeValue.replace(/\s+/g, ' '); continue; }
      if (child.nodeType !== 1) continue;
      const tag = tagOf(child);
      if (SKIP_TAGS.has(tag)) continue;
      if (tag === 'br' || tag === 'hr') { flush(); continue; }
      if (tag === 'ul' || tag === 'ol') { flush(); const lines = list(child, 0, []); if (lines.length) blocks.push(lines.join('\n')); continue; }
      if (tag === 'pre') { flush(); for (const l of child.textContent.split('\n')) if (l.trim()) blocks.push(l.trimEnd()); continue; }
      if (BLOCK_TAGS.has(tag) || hasBlocks(child)) { flush(); walk(child); flush(); continue; }
      cur += inline(child);
    }
  };
  walk(root);
  flush();
  // Lists of one kind that stood apart in the HTML stay apart only by a blank line.
  return blocks.join('\n\n');
}
