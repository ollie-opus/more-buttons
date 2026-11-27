import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIssue, parseIssue, withText, withPage, makeAnchor, makeMediaAnchor, mediaName, mediaKindName, findAnchor, commentsForGuide, orderComments, stackTops, clampTops, boundTops, authorHue, AUTHOR_HUES } from '../scripts/kbComments.js';
import { textModel } from '../scripts/kbCommentsUi.js';

const anchor = { guide: 'g1', page: 'docs/pages/overview.md', block: 'b1', quote: 'click Save', before: 'Then ', after: ' to finish' };
const issueOf = (built, extra = {}) => ({ number: 7, body: built.body, title: built.title, user: { login: 'ollie-opus' }, created_at: '2026-11-17T10:00:00Z', comments: 2, html_url: 'https://github.com/x/y/issues/7', ...extra });

test('build then parse gives back the text and the anchor', () => {
  const built = buildIssue({ text: 'Out of date', guideTitle: 'Overview', liveUrl: 'https://support.opus-safety.co.uk/pages/overview/', anchor });
  assert.equal(built.title, 'Overview: "click Save"');
  const c = parseIssue(issueOf(built));
  assert.equal(c.text, 'Out of date');
  assert.deepEqual(c.anchor, anchor);
  assert.equal(c.author, 'ollie-opus');
  assert.equal(c.replyCount, 2);
  assert.equal(c.number, 7);
});

test('awkward characters in the quote survive', () => {
  const quote = 'a --> b "q" \\ <b>x</b>\nline two';
  const built = buildIssue({ text: 't', guideTitle: 'G', liveUrl: 'u', anchor: { ...anchor, quote } });
  const data = built.body.split('<!-- mb-comment ')[1]; // the hidden block: its only "-->" is the one that closes it
  assert.equal(data.indexOf('-->'), data.length - 3);
  assert.equal(parseIssue(issueOf(built)).anchor.quote, quote);
});

test('comment text holding markdown, a quote line and html is kept verbatim', () => {
  const text = '> not the quote\n**bold** <img src=x onerror=1>';
  assert.equal(parseIssue(issueOf(buildIssue({ text, guideTitle: 'G', liveUrl: 'u', anchor }))).text, text);
});

test('a long quote is cut in the title only', () => {
  const quote = 'x'.repeat(100);
  const built = buildIssue({ text: 't', guideTitle: 'G', liveUrl: 'u', anchor: { ...anchor, quote } });
  assert.equal(built.title, `G: "${'x'.repeat(60)}…"`);
  assert.equal(parseIssue(issueOf(built)).anchor.quote, quote);
});

test('pull requests and foreign issues are ignored', () => {
  const built = buildIssue({ text: 't', guideTitle: 'G', liveUrl: 'u', anchor });
  assert.equal(parseIssue(issueOf(built, { pull_request: {} })), null);
  assert.equal(parseIssue(issueOf({ title: 'x', body: 'just an issue' })), null);
  assert.equal(parseIssue(issueOf({ title: 'x', body: null })), null);
  assert.equal(parseIssue(issueOf({ title: 'x', body: '<!-- mb-comment {broken -->' })), null);
});

test('withText changes only the text; withPage only the path and link', () => {
  const built = buildIssue({ text: 'old', guideTitle: 'G', liveUrl: 'https://s/pages/a/', anchor });
  const edited = parseIssue(issueOf({ ...built, body: withText(built.body, 'new') }));
  assert.equal(edited.text, 'new');
  assert.deepEqual(edited.anchor, anchor);
  const moved = withPage(built.body, 'docs/pages/b.md', 'https://s/pages/b/', 'G2');
  assert.equal(parseIssue(issueOf({ ...built, body: moved })).anchor.page, 'docs/pages/b.md');
  assert.ok(moved.includes('[G2](https://s/pages/b/)'));
  assert.ok(!moved.includes('https://s/pages/a/'));
  assert.equal(parseIssue(issueOf({ ...built, body: moved })).text, 'old');
});

test('withPage with no title never writes an empty link: the stored link line stays', () => {
  const built = buildIssue({ text: 'old', guideTitle: 'Stored title', liveUrl: 'https://s/pages/a/', anchor });
  const moved = withPage(built.body, 'docs/pages/b.md', 'https://s/pages/b/', '');
  assert.ok(moved.includes('[Stored title](https://s/pages/a/)'));
  assert.ok(!moved.includes('[]('));
  const parsed = parseIssue(issueOf({ ...built, body: moved }));
  assert.equal(parsed.anchor.page, 'docs/pages/b.md');
  assert.equal(parsed.text, 'old');
});

test('comment text holding the end marker round-trips; withText keeps the anchor', () => {
  const text = 'before <!-- mb-text-end --> after';
  const built = buildIssue({ text, guideTitle: 'G', liveUrl: 'u', anchor });
  const c = parseIssue(issueOf(built));
  assert.equal(c.text, text);
  assert.deepEqual(c.anchor, anchor);
  const edited = parseIssue(issueOf({ ...built, body: withText(built.body, 'new') }));
  assert.equal(edited.text, 'new');
  assert.deepEqual(edited.anchor, anchor);
});

const crlf = s => s.replace(/\n/g, '\r\n');

test('a body saved with CRLF line endings parses like its LF twin', () => {
  const text = 'line one\nline two';
  const built = buildIssue({ text, guideTitle: 'G', liveUrl: 'https://s/pages/a/', anchor });
  const c = parseIssue(issueOf({ ...built, body: crlf(built.body) }));
  assert.equal(c.text, text);
  assert.deepEqual(c.anchor, anchor);
  const edited = parseIssue(issueOf({ ...built, body: withText(crlf(built.body), 'new') }));
  assert.equal(edited.text, 'new');
  assert.deepEqual(edited.anchor, anchor);
  const moved = parseIssue(issueOf({ ...built, body: withPage(crlf(built.body), 'docs/pages/b.md', 'https://s/pages/b/', 'G2') }));
  assert.equal(moved.anchor.page, 'docs/pages/b.md');
  assert.equal(moved.text, text);
});

test('text holding the marker and a quote line round-trips', () => {
  const text = 'a <!-- mb-text-end -->\n\n> x';
  const built = buildIssue({ text, guideTitle: 'G', liveUrl: 'u', anchor });
  assert.equal(parseIssue(issueOf(built)).text, text);
});

test('a quote holding the marker round-trips', () => {
  const quote = 'q <!-- mb-text-end --> r\nsecond';
  const built = buildIssue({ text: 'mine', guideTitle: 'G', liveUrl: 'u', anchor: { ...anchor, quote } });
  const c = parseIssue(issueOf(built));
  assert.equal(c.text, 'mine');
  assert.equal(c.anchor.quote, quote);
});

test('a body with the data block but no end marker is not a comment and is not rewritten', () => {
  const built = buildIssue({ text: 't', guideTitle: 'G', liveUrl: 'u', anchor });
  const body = built.body.replace('<!-- mb-text-end -->', '');
  assert.equal(parseIssue(issueOf({ ...built, body })), null);
  assert.equal(withText(body, 'new'), body);
});

const model = (() => {
  const parts = [['b1', 'Open the form and click Save.'], ['b2', 'Then click Save again to click Save twice.'], ['b3', 'Done.']];
  let text = ''; const blocks = [];
  for (const [id, t] of parts) { const start = text.length; text += t + ' '; blocks.push({ id, start, end: start + t.length }); }
  return { text, blocks };
})();
const at = (needle, nth = 0) => { let i = -1; for (let n = 0; n <= nth; n++) i = model.text.indexOf(needle, i + 1); return i; };

test('makeAnchor records block, quote and neighbours; blank is null', () => {
  const s = at('click Save', 1);
  const a = makeAnchor(model, s, s + 10, { guide: 'g', page: 'p' });
  assert.equal(a.block, 'b2');
  assert.equal(a.quote, 'click Save');
  assert.equal(a.before, model.text.slice(s - 32, s));
  assert.equal(a.after, model.text.slice(s + 10, s + 42));
  assert.equal(makeAnchor(model, 5, 6, { guide: 'g', page: 'p' }).block, 'b1');
  assert.equal(makeAnchor(model, model.blocks[0].end, model.blocks[0].end + 1, { guide: 'g', page: 'p' }), null);
});

test('repeated words: the selected occurrence is found again', () => {
  for (const nth of [1, 2]) {
    const s = at('click Save', nth);
    const a = makeAnchor(model, s, s + 10, { guide: 'g', page: 'p' });
    assert.deepEqual(findAnchor(model, a), { start: s, end: s + 10, found: true });
  }
});

test('a moved block is still found by its id; a deleted block falls back to the whole text', () => {
  const s = at('Done.');
  const a = makeAnchor(model, s, s + 5, { guide: 'g', page: 'p' });
  const moved = { text: 'Done. ' + model.text.slice(0, model.blocks[2].start), blocks: [{ id: 'b3', start: 0, end: 5 }, { id: 'b1', start: 6, end: 35 }, { id: 'b2', start: 36, end: 78 }] };
  assert.equal(findAnchor(moved, a).start, 0);
  assert.equal(findAnchor({ text: 'x Done. y', blocks: [{ id: 'z', start: 0, end: 9 }] }, a).start, 2);
});

test('changed words: not found, at the block if it survives, else null', () => {
  const a = { guide: 'g', page: 'p', block: 'b2', quote: 'words no longer here', before: '', after: '' };
  assert.deepEqual(findAnchor(model, a), { start: model.blocks[1].start, found: false });
  assert.equal(findAnchor(model, { ...a, block: 'gone' }), null);
});

test('a selection across two blocks is found from its first block', () => {
  const s = at('Save.'), e = at('Then') + 4;
  const a = makeAnchor(model, s, e, { guide: 'g', page: 'p' });
  assert.equal(a.block, 'b1');
  assert.deepEqual(findAnchor(model, a), { start: s, end: e, found: true });
});

test('an empty quote is never found; a long quote is kept whole and found whole', () => {
  assert.deepEqual(findAnchor(model, { guide: '', page: '', block: 'b1', quote: '', before: '', after: '' }), { start: 0, found: false });
  const big = { text: 'x'.repeat(400), blocks: [{ id: 'a', start: 0, end: 400 }] };
  const whole = makeAnchor(big, 0, 400, { guide: '', page: '' });
  assert.equal(whole.quote.length, 400);
  assert.deepEqual(findAnchor(big, whole), { start: 0, end: 400, found: true });
  const words = Array.from({ length: 2000 }, (_, i) => 'word' + i).join(' ');
  const page = { text: 'Intro. ' + words + ' End.', blocks: [{ id: 'a', start: 0, end: 6 }, { id: 'b', start: 7, end: 7 + words.length }] };
  const a = makeAnchor(page, 7, 7 + words.length, { guide: 'g', page: 'p' });
  assert.equal(a.quote, words);
  assert.deepEqual(findAnchor(page, a), { start: 7, end: 7 + words.length, found: true });
  const { body } = buildIssue({ text: 'Hi', guideTitle: 'T', liveUrl: 'https://x/', anchor: a });
  assert.equal(parseIssue({ number: 1, body }).anchor.quote, words);
});

test('commentsForGuide matches by guide id, then block, then path', () => {
  const c = (n, anchor) => ({ number: n, anchor });
  const list = [c(1, { guide: 'g', page: 'old', block: 'x' }), c(2, { guide: '', page: 'old', block: 'b2' }), c(3, { guide: '', page: 'p', block: 'x' }), c(4, { guide: 'other', page: 'q', block: 'y' })];
  assert.deepEqual(commentsForGuide(list, { guide: 'g', page: 'p', blockIds: new Set(['b1', 'b2']) }).map(x => x.number), [1, 2, 3]);
  assert.deepEqual(commentsForGuide(list, { guide: '', page: 'p', blockIds: new Set() }).map(x => x.number), [3]);
});

test('order is page order, unplaceable last and oldest first', () => {
  const e = (n, at, createdAt = '2026-01-01') => ({ comment: { number: n, createdAt }, at });
  const out = orderComments([e(1, null, '2026-02-01'), e(2, { start: 50, end: 60, found: true }), e(3, null, '2026-01-01'), e(4, { start: 10, found: false })]);
  assert.deepEqual(out.map(x => x.comment.number), [4, 2, 3, 1]);
});

test('stackTops never overlaps and honours the pinned card', () => {
  const items = [{ id: 1, want: 100, height: 80 }, { id: 2, want: 120, height: 50 }, { id: 3, want: 400, height: 40 }];
  assert.deepEqual([...stackTops(items)], [[1, 100], [2, 188], [3, 400]]);
  assert.deepEqual([...stackTops(items, { pinned: 2 })], [[1, 32], [2, 120], [3, 400]]);
  assert.deepEqual([...stackTops([], {})], []);
});

test('clampTops keeps cards in the room: none above its top, none overlapping', () => {
  const items = [{ id: 1, want: 10, height: 80 }, { id: 2, want: 30, height: 50 }, { id: 3, want: 60, height: 40 }];
  // Pinned on the last card, the two above it stack upward past the top of the room.
  const up = stackTops(items, { pinned: 3 });
  assert.ok(up.get(1) < 0);
  const kept = clampTops(items, up, { gap: 8, floor: 0 });
  assert.deepEqual([...kept], [[1, 0], [2, 88], [3, 146]]);
  // Tops clear of the floor are left exactly where stackTops put them (the pinned card keeps its line).
  const clear = stackTops(items.map(it => ({ ...it, want: it.want + 300 })), { pinned: 3 });
  assert.deepEqual([...clampTops(items, clear)], [...clear]);
  // A floor other than 0, and nothing at all.
  assert.deepEqual([...clampTops([{ id: 'a', height: 10 }], new Map([['a', -5]]), { floor: 20 })], [['a', 20]]);
  assert.deepEqual([...clampTops([], new Map())], []);
});

// ── Headings across views ──
// The same guide drawn two ways: in the editor a heading IS its marker, so the heading's words follow
// the marker; on the built page a section's id span comes after the heading. The words of both
// headings also turn up later in the body.
const GUIDE = [
  { section: 'T', heading: 'Overview', blocks: [['t1', 'This guide covers sites. Read on.']] },
  { section: 'S', heading: 'Adding a site', blocks: [['b1', 'Open the form.'], ['b2', 'Adding a site takes a minute. See the Overview again.']] },
];
function drawn(layout) {
  const pieces = [];
  const headings = [];
  const heading = text => { headings.push(text); pieces.push({ gap: true }, { text, node: { heading: text } }, { gap: true }); };
  for (const sec of GUIDE) {
    if (layout === 'editor') { pieces.push({ marker: sec.section }); heading(sec.heading); }
    else { heading(sec.heading); pieces.push({ gap: true }, { marker: sec.section }, { gap: true }); }
    for (const [id, t] of sec.blocks) pieces.push({ marker: id }, { gap: true }, { text: t, node: { id } }, { gap: true });
  }
  const m = textModel(pieces);
  // Where each heading's words are: the seg drawn from the heading's own node.
  m.headingAt = Object.fromEntries(m.segs.filter(sg => sg.node.heading).map(sg => [sg.node.heading, sg.start]));
  return m;
}

test('a heading comment made in one view finds the heading in the other', () => {
  const editor = drawn('editor'), live = drawn('live');
  assert.equal(editor.text, live.text); // the same words; only the block edges differ
  for (const [from, to] of [[editor, live], [live, editor]]) {
    for (const h of ['Overview', 'Adding a site']) {
      const s = from.headingAt[h];
      assert.ok(from.text.indexOf(h, s + 1) > s, 'the heading words also occur later');
      const a = makeAnchor(from, s, s + h.length, { guide: 'T', page: 'p' });
      assert.deepEqual(findAnchor(to, a), { start: to.headingAt[h], end: to.headingAt[h] + h.length, found: true }, `${h}`);
      assert.deepEqual(findAnchor(from, a), { start: s, end: s + h.length, found: true });
    }
  }
});

test('a quote moved to an earlier block is found there, not at a later look-alike', () => {
  const build = parts => { let text = ''; const blocks = []; for (const [id, t] of parts) { const start = text.length; text += t + ' '; blocks.push({ id, start, end: start + t.length }); } return { text, blocks }; };
  const before = build([['b1', 'Open the form.'], ['b2', 'Read this.'], ['b3', 'Then click Save to finish.'], ['b4', 'Later click Save twice.']]);
  const s = before.text.indexOf('click Save');
  const a = makeAnchor(before, s, s + 10, { guide: 'g', page: 'p' });
  assert.equal(a.block, 'b3');
  const after = build([['b1', 'Then click Save to finish. Open the form.'], ['b2', 'Read this.'], ['b3', 'Later, press Enter.'], ['b4', 'Later click Save twice.']]);
  assert.deepEqual(findAnchor(after, a), { start: 5, end: 15, found: true });
  // Equal neighbours either side: the one at or after the block's start wins.
  const tie = build([['b1', 'x click Save y'], ['b2', 'Read.'], ['b3', 'z'], ['b4', 'x click Save y']]);
  const t = findAnchor(tie, { guide: '', page: '', block: 'b3', quote: 'click Save', before: '', after: '' });
  assert.equal(t.start, tie.text.lastIndexOf('click Save'));
});

test('an empty block id or page path never matches', () => {
  const c = (n, anchor) => ({ number: n, anchor });
  const list = [c(1, { guide: 'other', page: 'docs/pages/other.md', block: '' }), c(2, { guide: '', page: '', block: 'x' })];
  assert.deepEqual(commentsForGuide(list, { guide: 'g', page: 'p', blockIds: new Set(['', 'b1']) }).map(x => x.number), []);
  assert.deepEqual(commentsForGuide(list, { guide: 'g', page: '', blockIds: new Set(['']) }).map(x => x.number), []);
});

test('a long guide title is cut so the whole issue title fits; the format never is', () => {
  const quote = 'q'.repeat(100);
  const built = buildIssue({ text: 't', guideTitle: 'G'.repeat(400), liveUrl: 'u', anchor: { ...anchor, quote } });
  assert.equal(built.title.length, 250);
  assert.ok(built.title.endsWith(`…: "${'q'.repeat(60)}…"`));
  assert.ok(built.title.startsWith('GGG'));
  // The link in the body keeps the full title.
  assert.ok(built.body.includes(`[${'G'.repeat(400)}](u)`));
  // Short titles are left alone, and one exactly at the limit is not cut.
  assert.equal(buildIssue({ text: 't', guideTitle: 'Overview', liveUrl: 'u', anchor }).title, 'Overview: "click Save"');
  const exact = 'E'.repeat(250 - 'click Save'.length - 4);
  assert.equal(buildIssue({ text: 't', guideTitle: exact, liveUrl: 'u', anchor }).title, `${exact}: "click Save"`);
});

test('boundTops ends a stack at the bottom of the room, moving as little as it can', () => {
  const items = [{ id: 1, height: 50 }, { id: 2, height: 50 }, { id: 3, height: 50 }];
  // Room enough: nothing moves.
  const fits = new Map([[1, 0], [2, 100], [3, 200]]);
  assert.deepEqual([...boundTops(items, fits, { gap: 8, ceiling: 300 })], [...fits]);
  assert.deepEqual([...boundTops(items, fits)], [...fits]);
  // The last card runs 30 past the bottom: it moves up 30, the one above only as much as it must.
  const low = new Map([[1, 0], [2, 150], [3, 280]]);
  assert.deepEqual([...boundTops(items, low, { gap: 8, ceiling: 300 })], [[1, 0], [2, 150], [3, 250]]);
  const lower = new Map([[1, 0], [2, 200], [3, 280]]);
  assert.deepEqual([...boundTops(items, lower, { gap: 8, ceiling: 300 })], [[1, 0], [2, 192], [3, 250]]);
  // Taller than the room: starts at the floor and runs on, never overlapping.
  const tall = new Map([[1, 0], [2, 58], [3, 116]]);
  assert.deepEqual([...boundTops(items, tall, { gap: 8, ceiling: 100 })], [[1, 0], [2, 58], [3, 116]]);
  assert.deepEqual([...boundTops([], new Map(), { ceiling: 10 })], []);
});

test('boundTops keeps a pinned card in place when the cards under it fit', () => {
  const items = [{ id: 1, want: 0, height: 40 }, { id: 2, want: 200, height: 100 }, { id: 3, want: 250, height: 40 }];
  const stacked = clampTops(items, stackTops(items, { gap: 8, pinned: 2 }));
  assert.deepEqual([...stacked], [[1, 0], [2, 200], [3, 308]]);
  // 3 ends at 348: a room of 360 holds it.
  assert.deepEqual([...boundTops(items, stacked, { gap: 8, ceiling: 360 })], [...stacked]);
  // A room of 340: 3 moves up to end at 340, pushing into the pin, so the pin gives 8.
  assert.deepEqual([...boundTops(items, stacked, { gap: 8, ceiling: 340 })], [[1, 0], [2, 192], [3, 300]]);
});

test("a user's colour: the same for the same login whatever its case, one of the hues, none for no login", () => {
  assert.equal(authorHue('Ollie-Opus'), authorHue('ollie-opus'));
  assert.ok(AUTHOR_HUES.includes(authorHue('sam-ops')));
  assert.equal(authorHue('Ollie-Opus'), 235, 'a colour of their own: light blue');
  assert.equal(authorHue(''), null);
  assert.equal(authorHue(null), null);
  const seen = new Set(['priya-s', 'sam-ops', 'dana-k', 'kb-tester', 'ollie-opus'].map(authorHue));
  assert.ok(seen.size >= 3, 'different people mostly get different colours');
});

// ── Comments on a capture, image or video ──

const where = { guide: 'g1', page: 'docs/pages/overview.md' };
const mediaAnchor = makeMediaAnchor({ block: 'm1', media: 'capture', name: 'pick-workspace.png' }, where);

test('a media anchor holds the block, the kind and the name, and no words', () => {
  assert.deepEqual(mediaAnchor, { ...where, block: 'm1', quote: '', before: '', after: '', media: 'capture', name: 'pick-workspace.png' });
  assert.equal(makeMediaAnchor({ block: '', media: 'capture', name: 'x.png' }, where), null);
  assert.equal(makeMediaAnchor({ block: 'm1', media: 'button', name: 'x' }, where), null);
  assert.equal(makeMediaAnchor({ block: 'm1', media: 'constructor', name: 'x' }, where), null);
});

test('a media comment builds an issue that names the item, and parses back', () => {
  const built = buildIssue({ text: 'Out of date', guideTitle: 'Adding a contractor', liveUrl: 'u', anchor: mediaAnchor });
  assert.equal(built.title, 'Adding a contractor: [Capture] pick-workspace.png');
  assert.match(built.body, /<!-- mb-text-end -->\n\n> \[Capture\] pick-workspace\.png\n\n/);
  const c = parseIssue(issueOf(built));
  assert.equal(c.text, 'Out of date');
  assert.deepEqual(c.anchor, mediaAnchor);
});

test('a text comment gains no media fields, and an unknown kind is read as text', () => {
  const built = buildIssue({ text: 't', guideTitle: 'G', liveUrl: 'u', anchor });
  assert.ok(!built.body.includes('"media"'));
  const odd = built.body.replace('"after":" to finish"', '"after":" to finish","media":"pin","name":"x"');
  assert.deepEqual(parseIssue(issueOf({ body: odd })).anchor, anchor);
});

test('a media comment keeps its kind and name through an edit and a page move', () => {
  const built = buildIssue({ text: 'old', guideTitle: 'G', liveUrl: 'u', anchor: mediaAnchor });
  assert.deepEqual(parseIssue(issueOf({ body: withText(built.body, 'new') })).anchor, mediaAnchor);
  const moved = parseIssue(issueOf({ body: withPage(built.body, 'docs/pages/other.md', 'u2', 'Other') }));
  assert.deepEqual(moved.anchor, { ...mediaAnchor, page: 'docs/pages/other.md' });
  assert.equal(moved.text, 'old');
});

test('a long guide title is cut for a media comment, never the item', () => {
  const built = buildIssue({ text: 't', guideTitle: 'G'.repeat(400), liveUrl: 'u', anchor: mediaAnchor });
  assert.equal(built.title.length, 250);
  assert.ok(built.title.endsWith('…: [Capture] pick-workspace.png'));
});

test('a media comment is where its block is, wherever that has moved, and nowhere once it has gone', () => {
  const model = { text: 'One two three', blocks: [{ id: 'a', start: 0, end: 4 }, { id: 'm1', start: 4, end: 4 }, { id: 'b', start: 4, end: 13 }] };
  assert.deepEqual(findAnchor(model, mediaAnchor), { start: 4, end: 4, found: true, media: true, block: 'm1' });
  const moved = { text: 'One two three', blocks: [{ id: 'a', start: 0, end: 13 }, { id: 'm1', start: 13, end: 13 }] };
  assert.equal(findAnchor(moved, mediaAnchor).start, 13);
  assert.equal(findAnchor({ text: 'One', blocks: [{ id: 'a', start: 0, end: 3 }] }, mediaAnchor), null);
});

test('media comments take their place in page order and belong to the guide by block id', () => {
  const model = { text: 'One two', blocks: [{ id: 'a', start: 0, end: 4 }, { id: 'm1', start: 4, end: 4 }, { id: 'b', start: 4, end: 7 }] };
  const words = { number: 1, createdAt: '1', anchor: { ...anchor, block: 'b', quote: 'two', before: '', after: '' } };
  const media = { number: 2, createdAt: '2', anchor: { ...mediaAnchor, guide: '', page: '' } };
  const first = { number: 3, createdAt: '3', anchor: { ...anchor, block: 'a', quote: 'One', before: '', after: '' } };
  const ordered = orderComments([words, media, first].map(comment => ({ comment, at: findAnchor(model, comment.anchor) })));
  assert.deepEqual(ordered.map(e => e.comment.number), [3, 2, 1]);
  assert.deepEqual(commentsForGuide([media], { guide: 'g9', page: 'p9', blockIds: new Set(['m1']) }), [media]);
});

test('the name a media item goes by', () => {
  assert.equal(mediaName('../../assets/media/occ-captures/dashboard/pick-workspace-light-mode.png#only-light', 'capture'), 'pick-workspace.png');
  assert.equal(mediaName('/assets/media/occ-captures/x-dark-mode.png#only-dark', 'capture'), 'x.png');
  assert.equal(mediaName('/assets/media/images/site%20plan.jpg?v=2', 'image'), 'site plan.jpg');
  assert.equal(mediaName('/assets/media/videos/x-light-mode.mp4', 'video'), 'x-light-mode.mp4');
  assert.equal(mediaName('/a/100%.png', 'image'), '100%.png');
  assert.equal(mediaName('', 'image'), '');
  assert.equal(mediaKindName('video'), 'Video');
  assert.equal(mediaKindName('toString'), '');
});
