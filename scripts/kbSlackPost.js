/**
 * kbSlackPost.js — the Slack message that announces some live system updates,
 * made in the in-page editor (kbPageEditor.js) from the updates picked on the
 * live content of the System Updates page:
 *
 *     @channel 2 new updates have been posted!
 *
 *     # 1: Feature release - Document sensitivity
 *     The opening words of the update... Read more
 *     ---
 *     # 2: Improvement - Better e-learning certificates
 *     An update short enough to be given whole. Read more
 *
 * Each heading is the update's type and name; under it are the first
 * SLACK_TEXT_CAP characters of the update's own text (its text blocks only:
 * captures, tables, buttons and anything else it holds are left out), and
 * "Read more" links to the update on the published page.
 *
 * The text keeps its formatting: bold, italic, struck through, inline code,
 * and bulleted and numbered lists. A label pill reads as inline code (Slack
 * has no pills); a link reads as its words only ("Read more" is the message's
 * one link); icons are left out. The cap counts the characters a
 * reader sees, not the markup.
 *
 * It is made twice over, for the clipboard: as HTML (headings, a line between
 * the updates, lists, links), which Slack's message box takes as formatted
 * text, and as the same thing in markdown, for anywhere that reads only plain
 * text.
 *
 * No DOM: strings in, strings out.
 */

import { parseBlocks } from './components.js';
import { GUIDE_ADMONITION_TYPES_RE } from './admonitions.js';
import { UPDATE_TYPE_LABELS, splitUpdateTitle } from './kbUpdates.js';

/** How much of an update's text the message carries before it is cut short. */
export const SLACK_TEXT_CAP = 250;

/** The published System Updates page: an update is at `#<its uuid>` there. */
export const UPDATES_URL = 'https://support.opus-safety.co.uk/pages/system-updates/';

/**
 * Slack's mark, as lucide drew it (the icon set the site is built with no
 * longer carries brand marks, so it is not in the bundled set): the inside of
 * a 24px lucide outline, for lucideIcons.js wrapLucideBody.
 */
export const SLACK_ICON_BODY = '<rect width="3" height="8" x="13" y="2" rx="1.5"/><path d="M19 8.5V10h1.5A1.5 1.5 0 1 0 19 8.5"/><rect width="3" height="8" x="8" y="14" rx="1.5"/><path d="M5 15.5V14H3.5A1.5 1.5 0 1 0 5 15.5"/><rect width="8" height="3" x="14" y="13" rx="1.5"/><path d="M15.5 19H14v1.5a1.5 1.5 0 1 0 1.5-1.5"/><rect width="8" height="3" x="2" y="8" rx="1.5"/><path d="M8.5 5H10V3.5A1.5 1.5 0 1 0 8.5 5"/>';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Markdown as the words a reader sees: no markers, no pictures, a link as its
 * text, a list as its items one after another. All on one line.
 */
export function plainOfMarkdown(md) {
  return String(md ?? '').split('\n')
    .map(line => line
      .replace(/^\s*(?:>\s*)*/, '')                       // a quote's marker
      .replace(/^(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')) // a heading's, a list item's
    .join(' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')                 // pictures
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')              // links: their text
    .replace(/\{[:.#][^{}]*\}|\{\s[^{}]*\}/g, '')         // attribute lists
    .replace(/<[^>]+>/g, '')                              // HTML (identity spans, label pills' tags)
    .replace(/:(?:lucide|material|octicons|fontawesome|simple)-[a-z0-9-]+: ?/g, '') // icons (and the space after one, so a marker before it still meets its word)
    .replace(/(\*\*\*|\*\*|__|~~|==|\^\^)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?=\S)(.+?)(?<=\S)[*_](?![\w*])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

// ── An update's text, with its formatting ────────────────────────────────────
// Read into a small tree, so it can be cut to length by the characters a
// reader sees and then written out twice (HTML, markdown):
//   block: { list: null, units: [runs] }           a paragraph (one unit)
//          { list: 'ul' | 'ol', units: [runs...] }  a list (a unit an item)
//   run:   { text, b?, i?, s?, code? }

// What is dropped or turned into something Slack has, before the marks are read.
const cleanInline = src => String(src ?? '')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')                 // pictures
  .replace(/:(?:lucide|material|octicons|fontawesome|simple)-[a-z0-9-]+: ?/g, '') // icons
  .replace(/<span class="mb-label[^"]*">(.*?)<\/span>/g, (_, words) => (words.trim() ? `\`${words.replace(/<[^>]+>|[*_`]/g, '').trim()}\`` : '')) // a label pill: inline code
  .replace(/<code>(.*?)<\/code>/g, '`$1`')
  .replace(/<[^>]+>/g, '')                              // other HTML (identity spans)
  .replace(/(\]\([^)]*\))\{[^{}]*\}/g, '$1')            // a link's attribute list
  .replace(/\{[:.#][^{}]*\}|\{\s[^{}]*\}/g, '')         // other attribute lists
  .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name) => ENTITIES[name]);

const MARK_RE = /\[([^\]]+)\]\(\s*([^)\s]*)[^)]*\)|(\*\*\*|\*\*|__|~~|==|\^\^)(?=\S)(.+?)(?<=\S)\3|(?<![\w*])([*_])(?=\S)(.+?)(?<=\S)\5(?![\w*])|`([^`]+)`/;

/** Cleaned inline markdown → runs, each carrying the marks it stands in. */
function inlineRuns(src, style = {}) {
  const runs = [];
  let rest = src;
  for (let m; (m = MARK_RE.exec(rest)); rest = rest.slice(m.index + m[0].length)) {
    if (m.index) runs.push({ ...style, text: rest.slice(0, m.index) });
    if (m[1] != null) runs.push(...inlineRuns(m[1], style)); // a link: its words only
    else if (m[3] != null) {
      const add = m[3] === '***' ? { b: true, i: true } : m[3] === '**' || m[3] === '__' ? { b: true } : m[3] === '~~' ? { s: true } : {};
      runs.push(...inlineRuns(m[4], { ...style, ...add }));
    } else if (m[5] != null) runs.push(...inlineRuns(m[6], { ...style, i: true }));
    else runs.push({ ...style, code: true, text: m[7] });
  }
  if (rest) runs.push({ ...style, text: rest });
  return runs;
}

/** One paragraph's or list item's runs, its spacing made single and its ends trimmed. */
function tidyRuns(runs) {
  const out = [];
  let spaced = true; // nothing yet, or a space last: a space now would be a second one
  for (const run of runs) {
    let text = run.text.replace(/\s+/g, ' ');
    if (spaced) text = text.replace(/^ /, '');
    // An icon taken out can leave a space before the full stop it stood before.
    if (/^[,.;:!?]/.test(text) && out.length && out.at(-1).text.endsWith(' ')) out.at(-1).text = out.at(-1).text.slice(0, -1);
    if (!text) continue;
    out.push({ ...run, text });
    spaced = text.endsWith(' ');
  }
  while (out.length && !(out.at(-1).text = out.at(-1).text.replace(/ +$/, ''))) out.pop();
  for (const run of out) run.text = run.text.replace(/ ([,.;:!?])/g, '$1');
  return out.filter(run => run.text);
}

const ITEM_RE = /^\s*(?:([-*+])|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;

/** One text block's markdown → its paragraphs and lists. */
function richOfMarkdown(md) {
  const blocks = [];
  let para = null;  // lines of the paragraph being read
  let list = null;  // the list being read: { list, items: [lines] }
  const endPara = () => { if (para) blocks.push({ list: null, units: [para.join(' ')] }); para = null; };
  const endList = () => { if (list) blocks.push({ list: list.list, units: list.items.map(lines => lines.join(' ')) }); list = null; };
  for (const raw of String(md ?? '').split('\n')) {
    const line = raw.replace(/^\s*(?:>\s*)+/, ''); // a quote reads as its words
    if (!line.trim()) { endPara(); continue; }    // (a blank line inside a list does not end it)
    const item = ITEM_RE.exec(line);
    if (item) {
      endPara();
      const kind = item[1] ? 'ul' : 'ol';
      if (list && list.list !== kind) endList();
      list ??= { list: kind, items: [] };
      list.items.push([item[2]]);
    } else if (list && /^\s{2,}\S/.test(line) && !para) list.items.at(-1).push(line.trim()); // an item going on
    else {
      endList();
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      if (heading) { endPara(); blocks.push({ list: null, units: [`**${heading[1]}**`] }); }
      else (para ??= []).push(line.trim());
    }
  }
  endPara();
  endList();
  return blocks
    .map(b => ({ list: b.list, units: b.units.map(u => tidyRuns(inlineRuns(cleanInline(u)))).filter(u => u.length) }))
    .filter(b => b.units.length);
}

/**
 * An update's own words, with their formatting: its text blocks, in order
 * (nothing else it holds). A grid only lays the update out, so the text in
 * its cells counts as the update's own, read cell by cell. What a tab or a
 * note inside the update says is an aside and is left out, unless the update
 * has no other words at all.
 */
export function updateRich(body) {
  const read = (src, deep) => parseBlocks(src ?? '', GUIDE_ADMONITION_TYPES_RE).blocks.flatMap(b => {
    if (b.kind === 'text') return richOfMarkdown(b.txt.body);
    if (b.kind === 'grid') return b.grid.cells.flatMap(cell => read(cell.body, deep));
    if (deep && b.kind === 'tabs') return b.grp.tabs.flatMap(tab => read(tab.body, deep));
    if (deep && b.kind === 'admonition') return read(b.adm.body, deep);
    return [];
  });
  const own = read(body, false);
  return own.length ? own : read(body, true);
}

const unitsOf = blocks => blocks.flatMap(b => b.units);
const wordsOf = runs => runs.map(r => r.text).join('');
/** The tree as a reader's line of words: what the cap counts. */
const flatOf = blocks => unitsOf(blocks).map(wordsOf).join(' ');

/** An update's own words, as plain text on one line. */
export const updateText = body => flatOf(updateRich(body));

/**
 * `text` as the message gives it: whole when it is within `cap` characters,
 * else its first `cap`, back to the end of a word, and "...".
 */
export function clipText(text, cap = SLACK_TEXT_CAP) {
  const whole = String(text ?? '').trim();
  if (whole.length <= cap) return whole;
  const cut = whole.slice(0, cap + 1);
  const at = cut.lastIndexOf(' ');
  const kept = (at > cap / 2 ? cut.slice(0, at) : whole.slice(0, cap)).replace(/[\s,.;:!?…-]+$/, '');
  return `${kept}...`;
}

/** The tree cut where clipText would cut its words, "..." closing what is left. */
export function clipRich(blocks, cap = SLACK_TEXT_CAP) {
  const flat = flatOf(blocks);
  const clipped = clipText(flat, cap);
  if (clipped === flat) return blocks;
  let left = clipped.length - 3; // the characters kept
  const out = [];
  let first = true;
  for (const block of blocks) {
    const units = [];
    for (const unit of block.units) {
      if (!first) left -= 1; // the space that stands between two of them
      first = false;
      if (left <= 0) break;
      const runs = [];
      for (const run of unit) {
        if (left <= 0) break;
        runs.push({ ...run, text: run.text.slice(0, left) });
        left -= run.text.length;
      }
      units.push(runs);
    }
    if (units.length) out.push({ list: block.list, units });
    if (left <= 0) break;
  }
  out.at(-1)?.units.at(-1).push({ text: '...' });
  return out;
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const runHtml = r => {
  let h = esc(r.text);
  if (r.code) h = `<code>${h}</code>`;
  if (r.s) h = `<s>${h}</s>`;
  if (r.i) h = `<i>${h}</i>`;
  if (r.b) h = `<b>${h}</b>`;
  return h;
};
const runMd = r => {
  let t = r.text;
  if (r.code) t = `\`${t}\``;
  if (r.s) t = `~~${t}~~`;
  if (r.i) t = `_${t}_`;
  if (r.b) t = `**${t}**`;
  return t;
};
const unitHtml = runs => runs.map(runHtml).join('');
const unitMd = runs => runs.map(runMd).join('');

/**
 * The message for these updates, in the order given (the editor hands them
 * over in the page's own order: newest release first).
 * @param {Array<{uuid: string, type: string, title: string, body: string}>} updates
 *   as kbUpdates.js liveUpdateGroups reads them (`title` is the raw title string)
 * @param {{cap?: number, url?: string}} [opts]
 * @returns {{text: string, html: string, count: number}}
 */
export function slackPost(updates, { cap = SLACK_TEXT_CAP, url = UPDATES_URL } = {}) {
  const items = (updates ?? []).map((u, i) => {
    const name = plainOfMarkdown(splitUpdateTitle(u.type, u.title).title);
    const type = UPDATE_TYPE_LABELS[u.type] ?? u.type;
    const blocks = clipRich(updateRich(u.body), cap);
    const link = `${url}#${u.uuid}`;
    // "Read more" closes the last paragraph; after a list it stands on its own.
    const inLast = blocks.length > 0 && !blocks.at(-1).list;
    const lead = inLast ? blocks.slice(0, -1) : blocks;
    const last = inLast ? blocks.at(-1).units[0] : null;
    const md = [
      ...lead.map(b => (b.list
        ? b.units.map((unit, n) => `${b.list === 'ol' ? `${n + 1}.` : '-'} ${unitMd(unit)}`).join('\n')
        : unitMd(b.units[0]))),
      `${last ? `${unitMd(last)} ` : ''}[Read more](${link})`,
    ].join('\n');
    const html = [
      ...lead.map(b => (b.list
        ? `<${b.list}>${b.units.map(unit => `<li>${unitHtml(unit)}</li>`).join('')}</${b.list}>`
        : `<p>${unitHtml(b.units[0])}</p>`)),
      `<p>${last ? `${unitHtml(last)} ` : ''}<a href="${esc(link)}">Read more</a></p>`,
    ].join('');
    const head = `${i + 1}: ${name ? `${type} - ${name}` : type}`;
    return { md: `# ${head}\n${md}`, html: `<h1>${esc(head)}</h1>${html}` };
  });
  const n = items.length;
  const first = `@channel ${n} new ${n === 1 ? 'update has' : 'updates have'} been posted!`;
  return {
    text: [first, items.map(it => it.md).join('\n\n---\n\n')].join('\n\n'),
    html: `<p>${esc(first)}</p>${items.map(it => it.html).join('<hr>')}`,
    count: n,
  };
}
