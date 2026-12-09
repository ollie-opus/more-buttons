import assert from 'node:assert/strict';
import { slackPost, plainOfMarkdown, updateText, clipText, SLACK_TEXT_CAP, UPDATES_URL } from '../scripts/kbSlackPost.js';
import { liveUpdateGroups } from '../scripts/kbUpdates.js';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ok -', name); }

const span = (id, indent = '    ') => `${indent}<span data-uuid="${id}" style="display:none"></span>`;

const LONG = 'Checklists, Playbooks and Audit submissions now autosave to your device! We know this will be a big help to prevent losing information if you forget to click save when completing your audits. This sentence is here to take the text well past the cap so that it has to be cut short somewhere sensible.';

const LIVE = [
  '# System Updates',
  '',
  '## 2026',
  '',
  '### November 2026',
  '',
  '??? feature-release "Feature release: Document sensitivity<span class="meta">19th November 2026</span>"',
  '',
  span('u1'),
  '',
  span('t1'),
  `    ${LONG}`,
  '',
  span('c1'),
  '    ![](../assets/media/system-update-captures/a-light-mode.png#only-light){ style="border-radius: 8px" loading=lazy }',
  '    ![](../assets/media/system-update-captures/a-dark-mode.png#only-dark){ style="border-radius: 8px" loading=lazy }',
  '',
  '??? improvement "Improvement: Training & Gaps<span class="meta">12th November 2026</span>"',
  '',
  span('u2'),
  '',
  span('t2'),
  '    The **Preferences** section is [easier](settings.md) to use :lucide-smile:.',
  '',
  span('tb'),
  '    | Before | After |',
  '    | --- | --- |',
  '    | Slow | Fast |',
  '',
  span('t3'),
  '    - A search bar',
  '    - Visual previews',
  '',
].join('\n');

const updates = liveUpdateGroups(LIVE).flatMap(g => g.updates);

test('markdown is read as its words', () => {
  assert.equal(plainOfMarkdown('The **bold** and *slanted* `code` [link](a.md){ target="_blank" } :lucide-send: here'), 'The bold and slanted code link here');
  assert.equal(plainOfMarkdown('- one\n- two\n\n1. three'), 'one two three');
  assert.equal(plainOfMarkdown('1. **:lucide-megaphone: Reported at** - when\n\n***:lucide-info: For managers.***'), 'Reported at - when For managers.');
  assert.equal(plainOfMarkdown('Tom &amp; Jerry <span class="mb-label mb-label-blue">New</span>'), 'Tom & Jerry New');
  assert.equal(plainOfMarkdown('2 * 3 * 4 and snake_case_name'), '2 * 3 * 4 and snake_case_name');
});

test("an update's text is its text blocks only", () => {
  assert.equal(updateText(updates[0].body), LONG);
  assert.equal(updateText(updates[1].body), 'The Preferences section is easier to use. A search bar Visual previews');
});

test('text laid out in a grid is the update\'s own; a note\'s is only used when there is nothing else', () => {
  const s = id => `<span data-uuid="${id}" style="display:none"></span>`;
  const grid = [s('u'), '', s('g'), '', '<div class="grid" markdown>', '', '<div markdown>', '', s('c1'), '', s('t1'), 'Some improvements:', '', '- **Styling:** A new look', '', '</div>', '', '<div markdown>', '', s('c2'), '', s('i1'), '![](../assets/a.png){ loading=lazy }', '', '</div>', '', '</div>', ''].join('\n');
  assert.equal(updateText(grid), 'Some improvements: Styling: A new look');
  const note = ['', s('n'), '', s('nt'), 'Only in a note.'].join('\n    ');
  const noteOnly = [s('u'), '', '!!! info "Note"', '    ' + note, ''].join('\n');
  assert.equal(updateText(noteOnly), 'Only in a note.');
  assert.equal(updateText([s('u'), '', s('t0'), 'Lead text.', '', '!!! info "Note"', '    ' + note, ''].join('\n')), 'Lead text.');
});

test('text within the cap is given whole, longer is cut at a word', () => {
  assert.equal(clipText('Short one.', 250), 'Short one.');
  const cut = clipText(LONG);
  assert.ok(cut.endsWith('...'));
  assert.ok(cut.length <= SLACK_TEXT_CAP + 3);
  const kept = cut.slice(0, -3);
  assert.ok(LONG.startsWith(kept));
  assert.equal(LONG[kept.length], ' '); // it stopped at the end of a word
  assert.equal(clipText('a'.repeat(300), 250), `${'a'.repeat(250)}...`); // no word to stop at
});

test('the message counts, numbers and links the updates', () => {
  const { text, html, count } = slackPost(updates);
  assert.equal(count, 2);
  const lines = text.split('\n');
  assert.equal(lines[0], '@channel 2 new updates have been posted!');
  assert.equal(lines[2], '# 1: Feature release - Document sensitivity');
  assert.ok(lines[3].endsWith(`... [Read more](${UPDATES_URL}#u1)`));
  assert.ok(text.includes('\n\n---\n\n# 2: Improvement - Training & Gaps\n'));
  assert.ok(text.endsWith(`The **Preferences** section is easier to use.\n- A search bar\n- Visual previews\n[Read more](${UPDATES_URL}#u2)`));
  assert.ok(!text.includes('light-mode') && !text.includes('Slow'));

  assert.ok(html.startsWith('<p>@channel 2 new updates have been posted!</p><h1>1: Feature release - Document sensitivity</h1><p>'));
  assert.ok(html.includes(`... <a href="${UPDATES_URL}#u1">Read more</a></p><hr><h1>2: Improvement - Training &amp; Gaps</h1>`));
  assert.equal(html.match(/<hr>/g).length, 1);
  assert.ok(html.endsWith(`<p>The <b>Preferences</b> section is easier to use.</p><ul><li>A search bar</li><li>Visual previews</li></ul><p><a href="${UPDATES_URL}#u2">Read more</a></p>`));
});

test('formatting is kept: marks, lists, labels and code as inline code; links and icons are not', () => {
  const s = id => `<span data-uuid="${id}" style="display:none"></span>`;
  const body = [s('u'), '', s('t'),
    'A ***very*** *slanted* ~~old~~ `code` <span class="mb-label mb-label-blue">:lucide-star: New</span> [page](other.md){ target="_blank" } :lucide-send: here.',
    '',
    '1. **:lucide-megaphone: First** step',
    '2. Second step',
    '   goes on',
    '',
    'Closing words.',
  ].join('\n');
  const { text, html } = slackPost([{ uuid: 'x', type: 'improvement', title: 'Improvement: Marks', body }]);
  assert.ok(text.endsWith(`# 1: Improvement - Marks\nA **_very_** _slanted_ ~~old~~ \`code\` \`New\` page here.\n1. **First** step\n2. Second step goes on\nClosing words. [Read more](${UPDATES_URL}#x)`));
  assert.ok(html.endsWith(`<p>A <b><i>very</i></b> <i>slanted</i> <s>old</s> <code>code</code> <code>New</code> page here.</p><ol><li><b>First</b> step</li><li>Second step goes on</li></ol><p>Closing words. <a href="${UPDATES_URL}#x">Read more</a></p>`));
  assert.equal(html.match(/<a /g).length, 1); // only Read more
});

test('the cut counts what is read, not the marks, and closes what it cuts', () => {
  const s = id => `<span data-uuid="${id}" style="display:none"></span>`;
  const body = [s('u'), '', s('t'), 'Intro words here.', '', '- **Bold item** number one', '- Item number two is long', '- Item three'].join('\n');
  const { html, text } = slackPost([{ uuid: 'x', type: 'improvement', title: 'Improvement: Cut', body }], { cap: 40 });
  assert.ok(html.endsWith(`<p>Intro words here.</p><ul><li><b>Bold item</b> number one...</li></ul><p><a href="${UPDATES_URL}#x">Read more</a></p>`));
  assert.ok(text.endsWith(`Intro words here.\n- **Bold item** number one...\n[Read more](${UPDATES_URL}#x)`));
});

test('one update reads in the singular, and one with no text is only its link', () => {
  const { text, html } = slackPost([{ uuid: 'x', type: 'new-addition', title: 'New addition: Maps<span class="meta">1st May 2026</span>', body: '' }]);
  assert.equal(text, `@channel 1 new update has been posted!\n\n# 1: New addition - Maps\n[Read more](${UPDATES_URL}#x)`);
  assert.ok(html.endsWith(`<h1>1: New addition - Maps</h1><p><a href="${UPDATES_URL}#x">Read more</a></p>`));
});

console.log(`kbSlackPost: ${passed} passed`);
