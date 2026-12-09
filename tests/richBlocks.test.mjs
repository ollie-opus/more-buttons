import assert from 'node:assert/strict';
import { splitBlocks, canonBlocks, withoutEmptyParagraphs, renderBlocksHtml, enterAt, backspaceAt, deleteAt, deleteRange, typeOver, pasteAt, copySlice, htmlHasStructure } from '../scripts/richBlocks.js';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ok -', name); }

// `|` marks the caret (one) or the selection (two) in a value.
const mark = s => { const a = s.indexOf('|'); const rest = s.slice(0, a) + s.slice(a + 1); const b = rest.indexOf('|'); return b < 0 ? { value: rest, s: a, e: a } : { value: rest.slice(0, b) + rest.slice(b + 1), s: a, e: b }; };
const show = r => { const c = canonBlocks(r.value, [r.selStart, r.selEnd]); const [a, b] = c.offsets; return a === b ? c.value.slice(0, a) + '|' + c.value.slice(a) : c.value.slice(0, a) + '|' + c.value.slice(a, b) + '|' + c.value.slice(b); };
const run = (fn, src, ...rest) => { const m = mark(src); const r = fn(m.value, m.s, ...(fn.length > 2 || rest.length || fn === enterAt || fn === deleteRange ? [m.e] : []), ...rest); return r == null ? null : r.noop ? 'noop' : show(r); };
const at = (fn, src) => { const m = mark(src); const r = fn(m.value, m.s); return r == null ? null : r.noop ? 'noop' : show(r); };

test('canonBlocks: blocks one blank line apart, soft wraps joined, lists renumbered', () => {
  assert.equal(canonBlocks('a\nb\n\n\nc').value, 'a b\n\nc');
  assert.equal(canonBlocks('para\n- one\n- two\nafter').value, 'para\n\n- one\n- two\n\nafter');
  assert.equal(canonBlocks('1. a\n1. b\n    5. c').value, '1. a\n2. b\n    1. c');
  assert.equal(canonBlocks('- a\n\n- b').value, '- a\n- b');
  assert.equal(canonBlocks('- a\n\n1. b').value, '- a\n\n1. b');
  assert.equal(canonBlocks('    - orphan\n    - two').value, '- orphan\n- two');
  assert.equal(canonBlocks('- a\n        - deep').value, '- a\n    - deep');
});
test('canonBlocks: a fence is kept as it stands', () => {
  const src = 'a\n\n```js\nx\n\n\ny\n```\n\nb';
  assert.equal(canonBlocks(src).value, src);
});
test('canonBlocks: empty paragraphs are empty blocks', () => {
  for (const v of ['', 'a\n\n', '\n\na', 'a\n\n\n\nb', '\n\n', 'a\n\n\n\n', '- a\n\n\n\n- b']) assert.equal(canonBlocks(v).value, v, JSON.stringify(v));
  assert.equal(splitBlocks('a\n\n\n\nb').blocks.length, 3);
  assert.equal(splitBlocks('').blocks.length, 1);
  assert.equal(withoutEmptyParagraphs('a\n\n\n\nb\n\n'), 'a\n\nb');
});
test('canonBlocks carries offsets over', () => {
  assert.deepEqual(canonBlocks('a\n\n\n\nb', [3]).offsets, [3]);
  assert.deepEqual(canonBlocks('para\n- one', [7]).offsets, [8]);
  assert.deepEqual(canonBlocks('- a\n- ', [6]).offsets, [6]);
  assert.deepEqual(canonBlocks('9. a\n9. b', [8]).offsets, [8]);
});
test('renderBlocksHtml: a <p> per paragraph, lists nested, nothing for nothing', () => {
  assert.equal(renderBlocksHtml(''), '');
  assert.equal(renderBlocksHtml('a **b**\n\n- x\n    - y\n\n\n\nz'), '<p>a <strong>b</strong></p><ul><li>x<ul><li>y</li></ul></li></ul><p><br></p><p>z</p>');
});
test('Enter splits a paragraph, and makes an empty one at its end', () => {
  assert.equal(run(enterAt, 'one| two'), 'one\n\n| two');
  assert.equal(run(enterAt, 'one|\n\nnext'), 'one\n\n|\n\nnext');
  assert.equal(run(enterAt, '|one'), '\n\n|one');
  assert.equal(run(enterAt, 'a **bo|ld** b'), 'a **bo**\n\n|**ld** b');
  assert.equal(run(enterAt, 'a **bold|** b'), 'a **bold**\n\n| b');
  assert.equal(run(enterAt, 'see [the |page](x.md) now'), 'see [the page](x.md)\n\n| now');
});
test('Enter in a list: a new item, and out of the list from an empty one', () => {
  assert.equal(run(enterAt, '- one|\n- two'), '- one\n- |\n- two');
  assert.equal(run(enterAt, '1. on|e\n2. two'), '1. on\n2. |e\n3. two');
  assert.equal(run(enterAt, '- a\n    - b\n    - |\n- c'), '- a\n    - b\n- |\n- c');
  assert.equal(run(enterAt, '- a\n- |\n- c'), '- a\n\n|\n\n- c');
  assert.equal(run(enterAt, '- a\n- |'), '- a\n\n|');
  assert.equal(run(enterAt, '- |'), '|');
  assert.equal(run(enterAt, '- a|\n    - b'), '- a\n- |\n    - b');
});
test('Enter over a selection across lines takes it out first', () => {
  assert.equal(run(enterAt, 'on|e\n\n- tw|o'), 'on\n\n|o');
});
test('Backspace at the start of an item steps it out, then makes it a paragraph', () => {
  assert.equal(at(backspaceAt, '- a\n    - |b'), '- a\n- |b');
  assert.equal(at(backspaceAt, '- a\n- |b\n- c'), '- a\n\n|b\n\n- c');
  assert.equal(at(backspaceAt, '- |a\n    - b\n- c'), '|a\n\n- b\n- c');
  assert.equal(at(backspaceAt, '- a|b'), null);
});
test('Backspace at the start of a block joins it to the one above', () => {
  assert.equal(at(backspaceAt, 'one\n\n|two'), 'one|two');
  assert.equal(at(backspaceAt, '- a\n- b\n\n|after'), '- a\n- b|after');
  assert.equal(at(backspaceAt, 'one\n\n|\n\ntwo'), 'one|\n\ntwo');
  assert.equal(at(backspaceAt, 'one\n\n\n\n|two'), 'one\n\n|two');
  assert.equal(at(backspaceAt, '|one'), 'noop');
  assert.equal(at(backspaceAt, 'on|e'), null);
});
test('Delete at the end of a line joins the next one to it', () => {
  assert.equal(at(deleteAt, '- a|\n- b\n    - c'), '- a|b\n    - c');
  assert.equal(at(deleteAt, 'one|\n\ntwo'), 'one|two');
  assert.equal(at(deleteAt, 'one|\n\n- a\n- b'), 'one|a\n\n- b');
  assert.equal(at(deleteAt, '- a|\n\nafter'), '- a|after');
  assert.equal(at(deleteAt, 'one|\n\n\n\ntwo'), 'one|\n\ntwo');
  assert.equal(at(deleteAt, 'one|'), 'noop');
  assert.equal(at(deleteAt, 'o|ne'), null);
});
test('a selection across lines is taken out without leaving a marker behind', () => {
  assert.equal(run(deleteRange, 'para o|ne\n\n- a\n- tw|o\n    - n\n- c'), 'para o|o\n\n- n\n- c');
  assert.equal(run(deleteRange, '- o|ne\n- two\n    - |nested\n- c'), '- o|nested\n- c');
  assert.equal(run(deleteRange, 'a **bo|ld**\n\npl|ain'), 'a **bo**|ain');
  assert.equal(run(deleteRange, 'a **bo|ld**\n\nb **bo|ld**'), 'a **bo|ld**');
  assert.equal(run(deleteRange, 'on|e t|wo'), null);
  assert.equal(run(typeOver, '- |one\n- two|\n- c', 'X'), '- X|\n- c');
});
test('paste: one line goes in at the caret', () => {
  assert.equal(run(pasteAt, 'one |two', 'X'), 'one X|two');
  assert.equal(run(pasteAt, 'one |two| three', 'X'), 'one X| three');
});
test('paste: a list at the end of a paragraph is a list below it', () => {
  assert.equal(run(pasteAt, 'para|', '- a\n- b\n    - c'), 'para\n\n- a\n- b\n    - c|');
  assert.equal(run(pasteAt, 'pa|ra', '- a'), 'pa\n\n- a|\n\nra');
});
test('paste: lines of text are paragraphs, the first and last joined to the text around', () => {
  assert.equal(run(pasteAt, 'he|ad', 'a\nb\n\nc'), 'hea\n\nb\n\nc|ad');
  assert.equal(run(pasteAt, 'head|', '\na\nb'), 'head\n\na\n\nb|');
});
test('paste into a list item: items of that list', () => {
  assert.equal(run(pasteAt, '- one|\n- two', '- a\n- b'), '- one\n- a\n- b|\n- two');
  assert.equal(run(pasteAt, '- x\n    - |', '- a\n    - b'), '- x\n    - a\n        - b|');
  assert.equal(run(pasteAt, '1. on|e', 'a\nb'), '1. ona\n2. b|e');
});
test('copySlice: list markers and cut marks', () => {
  const m = mark('- o|ne\n- two\n    - nest|ed');
  assert.equal(copySlice(m.value, m.s, m.e), '- one\n- two\n    - nest');
  const b = mark('a **bo|ld** wor|ds');
  assert.equal(copySlice(b.value, b.s, b.e), '**ld** wor');
  const c = mark('|a **bo|ld**');
  assert.equal(copySlice(c.value, c.s, c.e), 'a **bo**');
});
test('htmlHasStructure', () => {
  assert.equal(htmlHasStructure('<span>plain</span>'), false);
  assert.equal(htmlHasStructure('<ul><li>x</li></ul>'), true);
});

console.log(`\n${passed} passed`);
