import assert from 'node:assert/strict';
import { buildSource, serialize, serializeWithSelection, locateOffset } from '../scripts/richEditorMapping.js';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ok -', name); }

// --- Minimal fake DOM (mirrors the Node interface buildSource reads) ---
const TEXT_NODE = 3, ELEMENT_NODE = 1;
function txt(value) {
  return { nodeType: TEXT_NODE, nodeValue: value, childNodes: [],
           get textContent() { return value; } };
}
function el(tag, ...children) {
  return {
    nodeType: ELEMENT_NODE, tagName: tag.toUpperCase(), childNodes: children, _attrs: {},
    getAttribute(n) { return this._attrs[n] ?? null; },
    setAttribute(n, v) { this._attrs[n] = v; },
    get firstChild() { return children[0] || null; },
    get textContent() { return children.map(c => c.textContent).join(''); },
  };
}
function link(href, text) { const a = el('a', txt(text)); a.setAttribute('href', href); return a; }
// Export-ish helpers reused by later tasks live in this same file.
globalThis.__rteFake = { txt, el, link, TEXT_NODE, ELEMENT_NODE };

test('serialize plain text', () => {
  assert.equal(serialize(el('root', txt('foo'))), 'foo');
});
test('serialize bold (strong -> **)', () => {
  assert.equal(serialize(el('root', el('strong', txt('foo')))), '**foo**');
});
test('serialize nested strong>em -> ***x***', () => {
  assert.equal(serialize(el('root', el('strong', el('em', txt('x'))))), '***x***');
});
test('serialize all marks', () => {
  assert.equal(serialize(el('root', el('u', txt('a')))), '^^a^^');
  assert.equal(serialize(el('root', el('s', txt('a')))), '~~a~~');
  assert.equal(serialize(el('root', el('mark', txt('a')))), '==a==');
  assert.equal(serialize(el('root', el('em', txt('a')))), '*a*');
});
test('serialize link -> [text](href)', () => {
  assert.equal(serialize(el('root', link('https://x', 'y'))), '[y](https://x)');
});
test('serialize <br> -> newline', () => {
  assert.equal(serialize(el('root', txt('a'), el('br'), txt('b'))), 'a\nb');
});
test('serialize div block -> newline boundary', () => {
  assert.equal(serialize(el('root', txt('a'), el('div', txt('b')))), 'a\nb');
});
test('serialize unknown element unwraps to contents', () => {
  assert.equal(serialize(el('root', el('span', txt('a')))), 'a');
});
test('buildSource onText reports source start offsets', () => {
  const fooNode = txt('foo');
  const seen = [];
  buildSource(el('root', el('strong', fooNode)), (node, start) => seen.push([node.nodeValue, start]));
  assert.deepEqual(seen, [['foo', 2]]); // after the leading '**'
});

// A fake Selection: anchor/focus are {node, offset} pairs.
function sel(aNode, aOff, fNode, fOff) {
  return { anchorNode: aNode, anchorOffset: aOff, focusNode: fNode ?? aNode, focusOffset: fNode ? fOff : aOff };
}

test('selection over whole bold inner text', () => {
  const t = txt('foo');
  const root = el('root', el('strong', t));
  assert.deepEqual(serializeWithSelection(root, sel(t, 0, t, 3)),
    { value: '**foo**', selStart: 2, selEnd: 5 });
});
test('partial selection inside a mark', () => {
  const t = txt('foo');
  const root = el('root', el('strong', t));
  assert.deepEqual(serializeWithSelection(root, sel(t, 1, t, 3)),
    { value: '**foo**', selStart: 3, selEnd: 5 });
});
test('selection spanning two text nodes', () => {
  const a = txt('a'); const b = txt('b');
  const root = el('root', a, el('strong', b));
  assert.deepEqual(serializeWithSelection(root, sel(a, 0, b, 1)),
    { value: 'a**b**', selStart: 0, selEnd: 4 }); // 'a'=1 + '**'=2 -> b starts at 3, +1
});
test('reversed selection (focus before anchor) normalizes', () => {
  const t = txt('foo');
  const root = el('root', t);
  assert.deepEqual(serializeWithSelection(root, sel(t, 3, t, 0)),
    { value: 'foo', selStart: 0, selEnd: 3 });
});
test('collapsed caret at element boundary (empty surface)', () => {
  const root = el('root');
  assert.deepEqual(serializeWithSelection(root, sel(root, 0)),
    { value: '', selStart: 0, selEnd: 0 });
});
test('caret at element child boundary between nodes', () => {
  const a = txt('a'); const strong = el('strong', txt('b'));
  const root = el('root', a, strong);
  // caret at root, childIndex 1 -> just after 'a', before '**b**'
  assert.deepEqual(serializeWithSelection(root, sel(root, 1)),
    { value: 'a**b**', selStart: 1, selEnd: 1 });
});

test('locateOffset into plain text', () => {
  const t = txt('foo');
  assert.deepEqual(locateOffset(el('root', t), 2), { node: t, offset: 2 });
});
test('locateOffset maps source offset past a marker to text-node start', () => {
  const t = txt('foo'); // value '**foo**', text starts at source 2
  const root = el('root', el('strong', t));
  assert.deepEqual(locateOffset(root, 2), { node: t, offset: 0 });
  assert.deepEqual(locateOffset(root, 5), { node: t, offset: 3 });
});
test('locateOffset in a delimiter gap clamps to next text node start', () => {
  const foo = txt('foo'); const bar = txt('bar');
  const root = el('root', el('strong', foo), bar); // '**foo**bar', bar starts at 7
  // source offset 6 sits inside the closing '**' -> clamp to start of next text
  assert.deepEqual(locateOffset(root, 6), { node: bar, offset: 0 });
});
test('locateOffset past the end returns end of last text node', () => {
  const t = txt('foo');
  assert.deepEqual(locateOffset(el('root', t), 99), { node: t, offset: 3 });
});
test('locateOffset on empty surface returns root,0', () => {
  const root = el('root');
  assert.deepEqual(locateOffset(root, 0), { node: root, offset: 0 });
});

// An emptied mark element (e.g. the user deleted all text inside a <strong>)
// must NOT serialize to bare delimiters '****' — that corrupts the source and
// renders literally. Empty marks are dropped entirely.
test('serialize drops an empty mark element (no bare delimiters)', () => {
  assert.equal(serialize(el('root', el('strong'))), '');
  assert.equal(serialize(el('root', el('strong', txt('')))), '');
});
test('serialize drops empty mark but keeps siblings', () => {
  assert.equal(serialize(el('root', txt('a'), el('strong'), txt('b'))), 'ab');
});
test('serialize keeps non-empty marks (regression)', () => {
  assert.equal(serialize(el('root', el('strong', txt('x')))), '**x**');
});
test('serialize drops nested empty marks', () => {
  assert.equal(serialize(el('root', el('strong', el('em')))), '');
});

// ── support-widget links serialize atomically to the canonical anchor ─────────────────
const SUPPORT = t => `<a href="#" onclick="event.preventDefault(); window.supportWidget.open();">${t}</a>`;
function support(...children) { const a = el('a', ...children); a.setAttribute('data-support', '1'); return a; }

test('serialize a support-widget link emits the canonical anchor (not [text](#))', () => {
  assert.equal(serialize(el('root', txt('go '), support(txt('chat')))), 'go ' + SUPPORT('chat'));
});
test('serialize a support-widget link is atomic — inner marks the browser added are ignored', () => {
  assert.equal(serialize(el('root', support(el('strong', txt('chat'))))), SUPPORT('chat'));
});
test('serializeWithSelection maps a caret inside a support-widget link to source', () => {
  const t = txt('chat');
  const root = el('root', txt('go '), support(t));
  const sel = { anchorNode: t, anchorOffset: 2, focusNode: t, focusOffset: 2 };
  const open = '<a href="#" onclick="event.preventDefault(); window.supportWidget.open();">';
  assert.equal(serializeWithSelection(root, sel).selStart, ('go ' + open).length + 2);
});

// ── Label pills ──────────────────────────────────────────────────────────────
const LABEL = (slug, t) => `<span class="mb-label mb-label-${slug}">${t}</span>`;
function labelEl(slug, ...children) {
  const s = el('span', ...children);
  s.setAttribute('class', `mb-label mb-label-${slug}`);
  return s;
}

test('serialize a label pill → canonical class-only span', () => {
  assert.equal(serialize(el('root', labelEl('red', txt('Beta')))), LABEL('red', 'Beta'));
});
test('serialize a label pill: inline style / inner marks are dropped', () => {
  const pill = labelEl('teal', el('strong', txt('New')));
  pill.setAttribute('style', '--bg: rgb(1,2,3)'); // the painter's cosmetic style
  assert.equal(serialize(el('root', pill)), LABEL('teal', 'New'));
});
test('serializeWithSelection maps a caret inside a label pill to source', () => {
  const t = txt('New');
  const root = el('root', txt('go '), labelEl('amber', t));
  const sel = { anchorNode: t, anchorOffset: 1, focusNode: t, focusOffset: 1 };
  const open = '<span class="mb-label mb-label-amber">';
  assert.equal(serializeWithSelection(root, sel).selStart, ('go ' + open).length + 1);
});
test('a caret after an icon inside a label pill maps past the icon shortcode', () => {
  const icon = el('span');
  icon.setAttribute('data-mb-icon', 'check');
  const t = txt(' Done');
  const root = el('root', labelEl('green', icon, t));
  const sel = { anchorNode: t, anchorOffset: 2, focusNode: t, focusOffset: 2 };
  const res = serializeWithSelection(root, sel);
  assert.equal(res.value, LABEL('green', ':lucide-check: Done'));
  assert.equal(res.selStart, '<span class="mb-label mb-label-green">:lucide-check:'.length + 2);
});
test('a label pill emptied of its text is dropped, and a caret in it maps to where it stood', () => {
  const pill = labelEl('red');
  const root = el('root', txt('a '), pill, txt(' b'));
  const sel = { anchorNode: pill, anchorOffset: 0, focusNode: pill, focusOffset: 0 };
  const res = serializeWithSelection(root, sel);
  assert.equal(res.value, 'a  b');
  assert.equal(res.selStart, 2);
});
test('label pill text can hold no tag and no line break', () => {
  assert.equal(serialize(el('root', labelEl('red', txt('a<b>\nc')))), LABEL('red', 'abc'));
});
test('serializeWithSelection maps a selection wrapping a pill node to its full span range', () => {
  // Range.selectNode(pill) — the surface's click gesture: anchor/focus are the
  // parent with child-index offsets, mapping to exactly [start, end).
  const root = el('root', txt('go '), labelEl('amber', txt('WIP')), txt(' on'));
  const sel = { anchorNode: root, anchorOffset: 1, focusNode: root, focusOffset: 2 };
  const { selStart, selEnd } = serializeWithSelection(root, sel);
  assert.deepEqual([selStart, selEnd], ['go '.length, ('go ' + LABEL('amber', 'WIP')).length]);
});

// ── Lucide icon atoms ────────────────────────────────────────────────────────
function iconEl(name, ...children) {
  const s = el('span', ...children);
  s.setAttribute('class', 'mb-icon');
  s.setAttribute('data-mb-icon', name);
  return s;
}

test('serialize a label pill containing a painted icon atom → shortcode inside the span', () => {
  const pill = labelEl('green', iconEl('check', el('svg', el('path', txt('stray')))), txt(' Done'));
  pill.setAttribute('contenteditable', 'false');
  assert.equal(serialize(el('root', pill)), LABEL('green', ':lucide-check: Done'));
});
test('serialize an icon span → its :lucide-name: shortcode', () => {
  assert.equal(serialize(el('root', txt('a '), iconEl('check'), txt(' b'))), 'a :lucide-check: b');
});
test('serialize an icon is atomic — the painted <svg> children are never walked', () => {
  const icon = iconEl('check', el('svg', el('path', txt('stray'))));
  assert.equal(serialize(el('root', icon)), ':lucide-check:');
});
test('serializeWithSelection maps a selection wrapping an icon node to its shortcode range', () => {
  const root = el('root', txt('go '), iconEl('x'), txt(' on'));
  // Range.selectNode(icon): anchor/focus are the parent with child-index offsets.
  const sel = { anchorNode: root, anchorOffset: 1, focusNode: root, focusOffset: 2 };
  assert.deepEqual(serializeWithSelection(root, sel), { value: 'go :lucide-x: on', selStart: 3, selEnd: 3 + ':lucide-x:'.length });
});
test('locateOffset just past a trailing icon lands on the parent boundary after it', () => {
  const root = el('root', txt('go '), iconEl('x'));
  assert.deepEqual(locateOffset(root, 'go :lucide-x:'.length), { node: root, offset: 2 });
});
test('locateOffset just past an icon followed by text lands at the start of that text', () => {
  const t = txt(' on');
  const root = el('root', txt('go '), iconEl('x'), t);
  assert.deepEqual(locateOffset(root, 'go :lucide-x:'.length), { node: t, offset: 0 });
});

// White space at the edge of a mark is written outside its markers: the
// published site (and the editor's own reader) takes `** a**` as plain text.
test('a space typed at the start of bold is written before the markers', () => {
  assert.equal(serialize(el('root', el('strong', txt(' Heatmap')), txt(' rest'))), ' **Heatmap** rest');
  assert.equal(serialize(el('root', el('strong', txt(' Heatmap')))), ' **Heatmap**');
});
test('a space typed at the end of bold is written after the markers', () => {
  assert.equal(serialize(el('root', el('strong', txt('Heatmap ')), txt('rest'))), '**Heatmap** rest');
  assert.equal(serialize(el('root', el('em', txt(' a ')))), ' *a* ');
});
test('edge space comes out of nested marks, and inner space stays', () => {
  assert.equal(serialize(el('root', el('strong', el('em', txt(' a'))))), ' ***a***');
  assert.equal(serialize(el('root', el('strong', txt(' a b ')))), ' **a b** ');
});
test('a mark holding only white space is plain white space', () => {
  assert.equal(serialize(el('root', txt('a'), el('strong', txt(' ')), txt('b'))), 'a b');
});
test('spaces inside code stay inside the backticks', () => {
  assert.equal(serialize(el('root', el('code', txt(' a ')))), '` a `');
});
test('list item opening with a space inside bold', () => {
  const root = el('root', el('ol', el('li', el('strong', txt(' Heatmap')), txt(' - x'))));
  assert.equal(serialize(root), '1.  **Heatmap** - x');
});
test('caret after a leading space inside bold maps to after the opening markers', () => {
  const t = txt(' Heatmap');
  const root = el('root', el('strong', t));
  assert.deepEqual(serializeWithSelection(root, sel(t, 1)), { value: ' **Heatmap**', selStart: 3, selEnd: 3 });
  assert.deepEqual(serializeWithSelection(root, sel(t, 0)), { value: ' **Heatmap**', selStart: 0, selEnd: 0 });
  assert.deepEqual(serializeWithSelection(root, sel(t, 8)), { value: ' **Heatmap**', selStart: 10, selEnd: 10 });
});
test('caret after a trailing space inside bold maps to after the closing markers', () => {
  const t = txt('Heatmap ');
  const root = el('root', el('strong', t));
  assert.deepEqual(serializeWithSelection(root, sel(t, 8)), { value: '**Heatmap** ', selStart: 12, selEnd: 12 });
  assert.deepEqual(serializeWithSelection(root, sel(t, 7)), { value: '**Heatmap** ', selStart: 9, selEnd: 9 });
});
test('caret in a nested mark with a leading space', () => {
  const t = txt(' a');
  const root = el('root', txt('x'), el('strong', el('em', t)));
  assert.deepEqual(serializeWithSelection(root, sel(t, 1)), { value: 'x ***a***', selStart: 5, selEnd: 5 });
  assert.deepEqual(serializeWithSelection(root, sel(t, 0)), { value: 'x ***a***', selStart: 1, selEnd: 1 });
});
test('text after a hoisted mark keeps its own offsets', () => {
  const t = txt('rest');
  const root = el('root', el('strong', txt(' a ')), t);
  assert.deepEqual(serializeWithSelection(root, sel(t, 2)), { value: ' **a** rest', selStart: 9, selEnd: 9 });
});

// --- Blocks mode (the in-page surface: one element per block) ---
const blocksRoot = (...kids) => { const r = el('root', ...kids); r.setAttribute('data-mb-blocks', ''); return r; };
test('blocks mode: paragraphs and lists are a blank line apart', () => {
  const root = blocksRoot(el('p', txt('one')), el('ul', el('li', txt('a')), el('li', txt('b'), el('ul', el('li', txt('c'))))), el('p', txt('two')));
  assert.equal(serialize(root), 'one\n\n- a\n- b\n    - c\n\ntwo');
});
test('blocks mode: an empty <p> is an empty block, a closing <br> is nothing', () => {
  assert.equal(serialize(blocksRoot(el('p', txt('a')), el('p', el('br')), el('p', txt('b')))), 'a\n\n\n\nb');
  assert.equal(serialize(blocksRoot(el('p', el('br')), el('p', txt('b')))), '\n\nb');
  assert.equal(serialize(blocksRoot(el('p', txt('a'), el('br')))), 'a');
  assert.equal(serialize(blocksRoot(el('br'))), '');
});
test('blocks mode: a fence paragraph keeps its lines', () => {
  assert.equal(serialize(blocksRoot(el('p', txt('```'), el('br'), txt('x'), el('br'), txt('```')))), '```\nx\n```');
});
test('blocks mode: loose text at the root is a paragraph of its own', () => {
  assert.equal(serialize(blocksRoot(txt('typed'), el('p', txt('b')))), 'typed\n\nb');
  assert.equal(serialize(blocksRoot(el('p', txt('a')), txt('x'), el('strong', txt('y')), el('div', txt('c')))), 'a\n\nx**y**\n\nc');
});
test('a list straight inside a list is read as nested under the item above', () => {
  const root = el('root', el('ul', el('li', txt('a')), el('ul', el('li', txt('b'))), el('li', txt('c'))));
  assert.equal(serialize(root), '- a\n    - b\n- c');
});
test('locateOffset: an offset in an empty paragraph or item lands inside it', () => {
  const empty = el('p', el('br'));
  const root = blocksRoot(el('p', txt('a')), empty, el('p', txt('b')));
  assert.deepEqual(locateOffset(root, 3), { node: empty, offset: 0 });
  const li = el('li', el('br'));
  const list = el('root', el('ul', el('li', txt('a')), li, el('li', txt('c'))));
  assert.deepEqual(locateOffset(list, 6), { node: li, offset: 0 });
});

console.log(`\n${passed} passed`);
