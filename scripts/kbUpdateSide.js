/**
 * kbUpdateSide.js — the two text buttons that stand either side of an update
 * on the System Updates drafts page, in the in-page editor (kbPageEditor.js):
 *
 *     ← Delete from draft   [ the update ]   Push to live →
 *
 * On the live content (`live`), the two are instead:
 *
 *     ← Clone to draft   [ the update ]   Delete from live →
 *
 * Clone to draft copies the update into the drafts (to be edited and pushed
 * back over the live one); Delete from live takes it off the live page. An update that is in
 * the drafts already (`hasDraft`) reads "← View draft" instead: it goes there.
 *
 * And beside an update that has been published and is waiting for the site to
 * build it (`pending`), there is one only:
 *
 *     ← Cancel publish   [ the greyed update ]
 *
 * It takes the update off the live page and puts it back in the drafts.
 *
 * While a Slack message is being put together from the live updates (`slack`),
 * the live pair is instead:
 *
 *     ↓ Add to message   [ the update ]   Remove from message ↑
 *
 * Their arrows point down and up, not away: the message is made on the card at
 * the foot of the page, so adding sends the update down to it and removing
 * takes it back up. Only the one that can be done stands out: the other is
 * greyed (`inMessage`).
 *
 * They slide out of the update into the empty margin while the pointer is on
 * the update or anything inside it (the editor decides that). Delete asks once more in the
 * button before it runs. While either runs, its button shows a spinner and
 * holds its place; when it has succeeded the editor slides the update off the
 * page the way its button points (slideOut).
 *
 * Where the margin either side of the updates is too narrow to hold them (a
 * small window, or the page sharing it with a capture's tab), they stand in a
 * row over the update instead, the left one at its left corner and the right
 * one at its right, and slide up out of it. `mb-kb-upd-stack` on <html> says
 * so: the stylesheet opens the room over every update for that row, so
 * nothing moves when the pointer comes onto one.
 *
 * Placed in page px on <body>, like a block's menu. Needs a DOM.
 */

import { getLucideSvgMarkup } from './lucideIcons.js';

const GAP = 14;          // px between the update and a button
const EDGE = 8;          // px a button keeps inside the window
const NEED = 240;        // px of margin a side must have for its button, whatever it says at the time
const LIFT = 6;          // px between the row over an update and the update
const STACK_CLASS = 'mb-kb-upd-stack';

/**
 * Do the buttons stand over the update (true) or either side of it?
 * @param {{left: number, right: number}} box the update, in window px
 * @param {number} vw the window's width
 */
export const sideStacks = (box, vw) => box.left < NEED || vw - box.right < NEED;
const CONFIRM_MS = 4000; // how long "Confirm delete?" waits for its second click

const LABELS = {
  delete: { idle: 'Delete from draft', live: 'Delete from live', confirm: 'Confirm delete?', busy: 'Deleting…' },
  publish: { idle: 'Push to live', busy: 'Pushing to live…' },
  draft: { idle: 'Clone to draft', view: 'View draft', busy: 'Cloning to draft…' },
  cancel: { idle: 'Cancel publish', busy: 'Cancelling…' },
  add: { idle: 'Add to message' },
  remove: { idle: 'Remove from message' },
};

/**
 * @param {object} o
 * @param {(uuid: string) => Element|null} o.nodeOf   the update's element now (the page is redrawn often)
 * @param {() => {top: number, bottom: number}} o.view the window's clear band (under the header, over the bar)
 * @param {(uuid: string) => void} [o.onDelete]
 * @param {(uuid: string) => void} [o.onPublish]
 * @param {(uuid: string) => void} [o.onDraft]
 * @param {(uuid: string) => void} [o.onCancel]
 * @param {boolean} [o.pending] beside an update being published: Cancel publish to the left, nothing to the right
 * @param {boolean} [o.live] the live content's pair: Clone to draft to the left, Delete from live to the right
 * @param {(uuid: string) => boolean} [o.hasDraft] live only: the update is in the drafts already
 * @param {boolean} [o.slack] a Slack message is being made: Add to message to the left, Remove from message to the right
 * @param {(uuid: string) => void} [o.onAdd]
 * @param {(uuid: string) => void} [o.onRemove]
 * @param {(uuid: string) => boolean} [o.inMessage] slack only: the update is in the message already
 */
export function attachUpdateSide({ nodeOf, view, onDelete, onPublish, onDraft, onCancel, onAdd, onRemove, hasDraft, inMessage, live = false, pending = false, slack = false }) {
  const el = document.createElement('div');
  el.className = 'mb-kb-upd-side';
  // `iconFirst`: the button stands to the update's left, its arrow pointing away.
  const make = (act, iconFirst) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mb-kb-upd-side__btn --${act} ${iconFirst ? '--left' : '--right'}`;
    const icon = document.createElement('span');
    icon.className = 'mb-kb-upd-side__icon';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'mb-kb-upd-side__label';
    btn.append(...(iconFirst ? [icon, label] : [label, icon]));
    el.append(btn);
    return { btn, icon, label, act, iconFirst };
  };
  // `del` is the button on the left and `pub` the one on the right, whatever each does.
  // `pending` has no button on the right.
  const del = make(slack ? 'add' : pending ? 'cancel' : live ? 'draft' : 'delete', true);
  const pub = pending ? null : make(slack ? 'remove' : live ? 'delete' : 'publish', false);
  const parts = pub ? [del, pub] : [del];
  document.body.append(el);

  const icons = { left: '', right: '', spinner: '', down: '', up: '' };
  const paint = part => {
    const busy = state.busy === part.act;
    part.icon.innerHTML = busy ? icons.spinner : part.act === 'add' ? icons.down : part.act === 'remove' ? icons.up : part.iconFirst ? icons.left : icons.right;
    part.btn.classList.toggle('--spin', busy);
    const words = LABELS[part.act];
    const drafted = part.act === 'draft' && !!state.uuid && !!hasDraft?.(state.uuid);
    part.label.textContent = busy ? words.busy : part.act === 'delete' && state.confirming ? words.confirm : drafted ? words.view : live && words.live ? words.live : words.idle;
    part.btn.classList.toggle('--view', drafted); // going to a draft that exists is no action: it is drawn neutral
    part.btn.classList.toggle('--confirm', part.act === 'delete' && state.confirming && !busy);
    part.btn.classList.toggle('--dim', !!state.busy && !busy);
    // Adding what is in the message already, or removing what is not: greyed.
    const off = !!inMessage && !!state.uuid && (part.act === 'add') === !!inMessage(state.uuid);
    part.btn.classList.toggle('--off', off);
    part.btn.disabled = !!state.busy || off;
  };
  const paintAll = () => { parts.forEach(paint); place(); };
  Promise.all(['arrow-left', 'arrow-right', 'loader-circle', 'arrow-down', 'arrow-up'].map(name => getLucideSvgMarkup(name)))
    .then(([left, right, spinner, down, up]) => {
      Object.assign(icons, { left: left || '', right: right || '', spinner: spinner || '', down: down || '', up: up || '' });
      paintAll();
    }).catch(() => {});

  const state = { uuid: null, busy: null, confirming: false };
  let confirmTimer = 0;

  const unconfirm = () => {
    clearTimeout(confirmTimer);
    if (!state.confirming) return;
    state.confirming = false;
    paintAll();
  };

  function place() {
    const node = state.uuid ? nodeOf(state.uuid) : null;
    if (!node) {
      el.classList.remove('--on');
      // The room over the updates follows the window even with no button out.
      const any = document.querySelector('[data-mb-update]');
      if (any) document.documentElement.classList.toggle(STACK_CLASS, sideStacks(any.getBoundingClientRect(), document.documentElement.clientWidth));
      return;
    }
    const box = node.getBoundingClientRect();
    const title = node.querySelector(':scope > summary, :scope > .admonition-title')?.getBoundingClientRect() ?? box;
    const bh = del.btn.offsetHeight;
    const { top: viewTop } = view();
    const vw = document.documentElement.clientWidth;
    // Every update is as wide as the next: one of the page's own decides for them all.
    const probe = (document.querySelector('[data-mb-update]') ?? node).getBoundingClientRect();
    const stacked = sideStacks(probe, vw);
    document.documentElement.classList.toggle(STACK_CLASS, stacked);
    if (stacked) {
      // In the room the stylesheet keeps over the update. An update being
      // published has its note there: its one button takes the right corner.
      const y = box.top - LIFT - bh;
      const only = !pub;
      del.btn.style.left = `${(only ? box.right - del.btn.offsetWidth : box.left) + window.scrollX}px`;
      del.btn.style.top = `${y + window.scrollY}px`;
      if (!pub) return;
      pub.btn.style.left = `${box.right - pub.btn.offsetWidth + window.scrollX}px`;
      pub.btn.style.top = `${y + window.scrollY}px`;
      return;
    }
    // Level with the title; once that has scrolled away, they come down the
    // page with the window, as far as the update goes.
    const level = title.top + (title.height - bh) / 2;
    const y = Math.max(box.top, Math.min(Math.max(level, viewTop + EDGE), box.bottom - bh));
    const left = Math.max(EDGE, box.left - GAP - del.btn.offsetWidth);
    del.btn.style.left = `${left + window.scrollX}px`;
    del.btn.style.top = `${y + window.scrollY}px`;
    if (!pub) return;
    const right = Math.min(vw - EDGE - pub.btn.offsetWidth, box.right + GAP);
    pub.btn.style.left = `${right + window.scrollX}px`;
    pub.btn.style.top = `${y + window.scrollY}px`;
  }

  // A copy of each button that can still be seen, left where it stands to
  // slide back in and fade from exactly where it has got to. It takes no
  // clicks and is gone when that is over.
  function leaveGhosts() {
    for (const part of parts) {
      const cs = getComputedStyle(part.btn);
      if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
      const ghost = part.btn.cloneNode(true);
      ghost.disabled = true;
      ghost.tabIndex = -1;
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, { transition: 'none', opacity: cs.opacity, transform: cs.transform, visibility: 'visible' });
      el.append(ghost);
      void ghost.offsetWidth;
      ghost.classList.add('--ghost');
      Object.assign(ghost.style, { transition: '', opacity: '', transform: '', visibility: '' });
      setTimeout(() => ghost.remove(), 320);
    }
  }

  const RUN = { delete: onDelete, publish: onPublish, draft: onDraft, cancel: onCancel, add: onAdd, remove: onRemove };
  for (const part of parts) {
    part.btn.addEventListener('click', () => {
      if (state.busy || !state.uuid) return;
      // Delete asks once more, in the button.
      if (part.act === 'delete' && !state.confirming) {
        state.confirming = true;
        paintAll();
        clearTimeout(confirmTimer);
        confirmTimer = setTimeout(unconfirm, CONFIRM_MS);
        return;
      }
      const uuid = state.uuid;
      unconfirm();
      RUN[part.act]?.(uuid);
      if (inMessage) paintAll(); // the message changed: the other button is the live one now
    });
  }
  // A press on a button must not take the caret out of the text being edited
  // before the click decides what happens.
  el.addEventListener('mousedown', e => e.preventDefault());

  paintAll();

  return {
    el,
    /** The update the buttons are out for now, or null. */
    get uuid() { return el.classList.contains('--on') ? state.uuid : null; },
    /** Bring the buttons out beside this update (null puts them away). A running action holds them where they are. */
    show(uuid) {
      if (state.busy) { place(); return; }
      const moving = !!uuid && uuid !== state.uuid && !!nodeOf(uuid);
      // Going to another update: the pair there now (out, or on its way back
      // in) finishes sliding in where it is, as a copy, while the real pair
      // starts tucked in beside the new one.
      if (moving) leaveGhosts();
      if (uuid !== state.uuid) unconfirm();
      if (!uuid || !nodeOf(uuid)) {
        unconfirm();
        el.classList.remove('--on'); // they keep their place while they slide back in
        return;
      }
      if (moving) {
        for (const part of parts) part.btn.style.transition = 'none';
        el.classList.remove('--on');
      }
      state.uuid = uuid;
      if (hasDraft || inMessage) paintAll(); // what the buttons say, or which is live, depends on the update
      else place();
      if (moving) {
        void el.offsetWidth; // the tucked-in start is taken up before the slide out begins
        for (const part of parts) part.btn.style.transition = '';
      }
      el.classList.add('--on');
    },
    /** Keep them beside what they are for (the page scrolled, or changed height). */
    place,
    /** `act` ('delete' | 'publish' | 'draft' | 'cancel') is running for this update: its button waits it out. null: done. */
    busy(act, uuid = state.uuid) {
      state.busy = act;
      if (act) { state.uuid = uuid; el.classList.add('--on'); }
      paintAll();
    },
    /** Put them away at once (their update is leaving the page). */
    release() {
      state.busy = null;
      unconfirm();
      el.classList.remove('--on');
      paintAll();
    },
  };
}

/**
 * An update leaving the page: it slides off the way its button pointed and
 * fades, then the gap it leaves closes. Resolves when that is over (at once
 * for a reader who asked for reduced motion; never later than its length, even
 * where no frames are drawn).
 * @param {Element|null} node @param {'left'|'right'} dir
 */
export function slideOut(node, dir) {
  if (!node?.isConnected) return Promise.resolve();
  const run = (frames, duration, easing) => new Promise(resolve => {
    let anim;
    try { anim = node.animate(frames, { duration, easing, fill: 'forwards' }); } catch { resolve(); return; }
    const timer = setTimeout(resolve, duration + 80);
    anim.finished.then(() => { clearTimeout(timer); resolve(); }, resolve);
  });
  node.style.pointerEvents = 'none';
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return run([{ opacity: 1 }, { opacity: 0 }], 120, 'linear');
  }
  const ease = 'cubic-bezier(.4, 0, .2, 1)';
  const x = dir === 'left' ? -80 : 80;
  const height = node.getBoundingClientRect().height;
  const cs = getComputedStyle(node);
  const margins = { marginTop: cs.marginTop, marginBottom: cs.marginBottom };
  return run([{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${x}px)`, opacity: 0 }], 320, ease)
    .then(() => {
      if (!node.isConnected) return undefined;
      node.style.overflow = 'hidden';
      return run([{ height: `${height}px`, ...margins }, { height: '0px', marginTop: '0px', marginBottom: '0px' }], 220, ease);
    });
}
