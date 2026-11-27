// scripts/internalPages.js
// Data layer for the link popover's "Internal Page" tab: maps zensical.toml nav
// entries to insertable hrefs and kbTree nodes, and resolves an existing href
// back to its nav leaf. Pure functions except loadInternalNav (memoized fetch).

import { parseNavBlock, baseOf } from './navToml.js';
import { readRepoText } from './repoClient.js';

// Nav value → the relative href to author in page markdown. Guide markdown
// lives one level deep (docs/pages/, docs/drafts/) and live pages are flat in
// docs/pages/, so the bare filename is correct — except Home (docs/index.md),
// which sits a level above.
export function navValueToHref(value) {
  const base = baseOf(value);
  return base === 'index.md' ? '../index.md' : base;
}

// Cheap synchronous shape test: could this href be an internal page link?
// Usable before the nav data has loaded.
export function isInternalHrefShape(href) {
  const h = String(href ?? '').trim();
  if (!h || h.startsWith('#') || h.startsWith('/')) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return false; // https:, mailto:, etc.
  return /\.md$/i.test(h);
}

function navNodeToKbNode(node) {
  if (node.children) {
    return { kind: 'folder', label: node.name, children: node.children.map(navNodeToKbNode) };
  }
  return {
    kind: 'file',
    label: node.name,
    attrs: { 'data-kb-file': navValueToHref(node.value), 'data-kb-label': node.name },
  };
}

// Two group roots — Listed (nav) and Unlisted (unlisted_nav) — kept as separate
// trees. No section exclusions: Home and System are linkable pages too.
export function buildInternalTreeNodes(listedItems, unlistedItems) {
  const nodes = [];
  if (listedItems?.length) {
    nodes.push({ kind: 'folder', label: 'Live pages', attrs: { 'data-kb-group': '1' }, children: listedItems.map(navNodeToKbNode) });
  }
  if (unlistedItems?.length) {
    nodes.push({ kind: 'folder', label: 'Unlisted pages', attrs: { 'data-kb-group': '1' }, children: unlistedItems.map(navNodeToKbNode) });
  }
  return nodes;
}

function findLeafByBase(nodes, base) {
  for (const n of nodes ?? []) {
    if (n.children) {
      const hit = findLeafByBase(n.children, base);
      if (hit) return hit;
    } else if (baseOf(n.value) === base) {
      return n;
    }
  }
  return null;
}

// Existing href → its nav leaf as { href, label }, or null when unknown.
// Tolerates 'pages/foo.md', './foo.md' and '../index.md' spellings; the
// returned href is normalized to the navValueToHref form.
export function resolveInternalHref(href, listedItems, unlistedItems) {
  if (!isInternalHrefShape(href)) return null;
  const base = baseOf(String(href).trim());
  const leaf = findLeafByBase(listedItems, base) ?? findLeafByBase(unlistedItems, base);
  return leaf ? { href: navValueToHref(leaf.value), label: leaf.name } : null;
}

// Memoized for the page-load lifetime (same trade-off as navLinksEditor's nav
// cache). draft_nav is deliberately not parsed: drafts-only pages would make
// broken links until published; a page being re-drafted still has its live
// `nav` entry.
let _navPromise = null;
export function loadInternalNav() {
  _navPromise ??= readRepoText('zensical.toml')
    .then(toml => ({
      listed: parseNavBlock(toml, 'nav').items,
      unlisted: parseNavBlock(toml, 'unlisted_nav').items,
    }))
    .catch(() => ({ listed: [], unlisted: [] }));
  return _navPromise;
}

// ── Pages as a flat, searchable list (the in-page editor's link and button menus) ──

// Every linkable page once, in nav order (listed first): { href, label,
// section, unlisted, twin }. `section` is the nav folder the page is in ('' at
// the top); `twin` says another page has the same name, so the name alone does
// not tell them apart.
export function flattenInternalPages(listedItems, unlistedItems) {
  const out = [];
  const seen = new Set();
  const walk = (nodes, section, unlisted) => {
    for (const n of nodes ?? []) {
      if (n.children) { walk(n.children, n.name, unlisted); continue; }
      const href = navValueToHref(n.value);
      if (seen.has(href)) continue;
      seen.add(href);
      out.push({ href, label: n.name, section, unlisted, twin: false });
    }
  };
  walk(listedItems, '', false);
  walk(unlistedItems, '', true);
  const count = new Map();
  for (const p of out) count.set(p.label.toLowerCase(), (count.get(p.label.toLowerCase()) ?? 0) + 1);
  for (const p of out) p.twin = count.get(p.label.toLowerCase()) > 1;
  return out;
}

// The pages matching `query`, best first: every word typed must be somewhere in
// the page's name, section or file. A name that starts with what was typed
// leads, then a name with a word that does, then a name holding it, then the
// rest; nav order within each. Nothing typed gives the pages as they are.
export function rankPages(pages, query, max = Infinity) {
  const q = String(query ?? '').toLowerCase().trim();
  if (!q) return pages.slice(0, max);
  const words = q.split(/\s+/);
  const tiers = [[], [], [], []];
  for (const p of pages) {
    const name = p.label.toLowerCase();
    const all = `${name} ${p.section.toLowerCase()} ${p.href.toLowerCase()}`;
    if (!words.every(w => all.includes(w))) continue;
    const tier = name.startsWith(q) ? 0
      : name.split(/[^a-z0-9]+/).some(w => w.startsWith(words[0])) && words.every(w => name.includes(w)) ? 1
        : name.includes(q) ? 2 : 3;
    tiers[tier].push(p);
  }
  return tiers.flat().slice(0, max);
}

// The page an href points at, among flattened pages (any spelling resolveInternalHref takes).
export function pageForHref(pages, href) {
  if (!isInternalHrefShape(href)) return null;
  const base = baseOf(String(href).trim());
  return pages.find(p => baseOf(p.href) === base) ?? null;
}

// The flat list, read once per page load (loadInternalNav's memo).
let _pagesPromise = null;
export function loadInternalPages() {
  _pagesPromise ??= loadInternalNav().then(({ listed, unlisted }) => flattenInternalPages(listed, unlisted));
  return _pagesPromise;
}
