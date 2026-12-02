// The pictures Omni-Texture goes by for one prop, at the top of the stage's right panel: four slots - Front, Back,
// "← Left", "Right →", as Images' Multi-view has them (importpanel.js), smaller. A slot shows what the next painting
// is shown of that side: the prop's own picture (one its 3D model was made from), or one the artist gave here in
// its place - for a model of their own, which has no pictures, or because another says more. A picture given here
// is this prop's Omni-Texture's alone: the prop's pictures, its 3D model and what was made from them stay as they
// are. The hub says what the slots show (GET .../omnitexture/examples: adapters/omnitexture.py examples_shown) and
// keeps what is given (PUT / DELETE .../omnitexture/examples/<side>).

import { api, propApi, putBytes } from '../api.js';
import { replaceProp } from '../actions.js';
import { dropTarget, h } from '../dom.js';
import { icon } from '../icons.js';
import { getProp, jobFor, projectId } from '../store.js';
import { attempt, toast } from '../ui.js';
import { boxFile } from './common.js';
import { SLOTS, choosePicture, facingIcon, notAnImage, pastePicture } from './importpanel.js';
import { viewsSignature } from './rules.js';

const TITLE = 'Will use these for inspiration when omni-texturing:';
const HINT = 'At least the front is needed: click a side to choose its picture, or drop one on it. Front will be shown in full res, if you give 3 images.';
const NEEDS_FRONT = 'Add the Front picture: Omni-Texture needs that one at least to go by.';
const PAINTING = 'This prop is being painted: its pictures can be changed once that is done.';
const SAVING = 'Wait a moment: the last picture is still being added.';

/** What the hub is asked anew for: the prop's own pictures, its 3D model and what was given here, as one text. */
const examplesKey = (p) => JSON.stringify([p.images?.chosen, viewsSignature(p.images?.views), p.mesh?.glb,
  p.mesh?.source, !!jobFor('mesh', p.id), p.omnitexture?.settings?.examples]);

/**
 * The box for the prop `propId`. busy() -> true while the prop is being painted (nothing changes then).
 * Returns {el, update(p): follows the prop, destroy()}.
 */
export function createExamplesBox(propId, { busy = () => false } = {}) {
  const project = projectId();
  const url = `${propApi(project, propId)}/omnitexture/examples`;
  let shown = [];        // what the hub says the slots show: [{side, path, given}]
  let asked = null;      // examplesKey() of the prop when the hub was last asked
  let reading = 0;       // the newest reading (an older answer is dropped)
  let working = false;   // a picture is on its way to the hub, or out of it
  let drawn = null;
  let dead = false;

  const slots = h('div', { class: 'ot-slots' });
  const note = h('p', { class: 'ip-note warn', hidden: true }, icon('alert'), NEEDS_FRONT);
  const el = h('div', { class: 'ot-given' },
    h('div', { class: 'ot-given-title' }, TITLE), h('div', { class: 'hint' }, HINT), slots, note);

  /** The hub's answer to a reading or a change: the slots follow, and the prop when the change made it anew. */
  function took(said) {
    reading += 1;
    shown = Array.isArray(said?.examples) ? said.examples : [];
    if (said?.prop && projectId() === project) {
      asked = examplesKey(said.prop);      // (what follows from it is on screen already)
      replaceProp(said.prop);
    }
    draw();
  }

  async function read() {
    const mine = ++reading;
    let said = null;
    try {
      said = await api('GET', url);
    } catch {
      return;                              // (the next change of the prop asks again)
    }
    if (!dead && mine === reading) took(said);
  }

  /** One change of what is given: the slots wait for it, a failure shows as a toast. */
  async function change(fn) {
    const why = working ? SAVING : busy() ? PAINTING : '';
    if (dead || why) {
      if (why) toast(why, 'warn');
      return;
    }
    working = true;
    draw();
    const said = await attempt(fn);
    working = false;
    if (dead) return;
    if (said) took(said);
    else draw();
  }
  const give = (side, file) => change(() => putBytes(`${url}/${side}`, file));
  const take = (side) => change(() => api('DELETE', `${url}/${side}`));

  function card(p, slot, off) {
    const have = shown.find((e) => e.side === slot.view);
    const use = (file) => give(slot.view, file);
    const zone = h('button', {
      type: 'button', class: 'ot-slot-zone', disabled: off, onclick: () => choosePicture(use),
      title: !have ? `${slot.label}: choose a picture, or drop one here`
        : have.given ? `${slot.label}: the picture you gave. Click to use another.`
          : `${slot.label}: the prop’s own picture. Click to give Omni-Texture another in its place.`,
      'aria-label': have ? `${slot.label}: use another picture` : `${slot.label}: choose a picture`,
    }, have
      ? h('span', { class: 'ip-thumb' }, h('img', { src: boxFile(p, have.path, have.path.split('/')[0]), alt: '', draggable: 'false' }))
      : slot.view === 'left' || slot.view === 'right' ? facingIcon(slot.view) : icon('upload'));
    const out = `Take your ${slot.label} picture out (the prop’s own comes back, when it has one)`;
    const el = h('div', { class: `ot-slot${have ? ' filled' : ''}`, 'data-view': slot.view },
      zone,
      have?.given ? h('span', { class: 'ot-slot-tag', title: 'You gave this picture here, for Omni-Texture alone' }, 'yours') : null,
      have?.given ? h('button', { type: 'button', class: 'ip-x', title: out, 'aria-label': out, disabled: off, onclick: () => take(slot.view) },
        icon('x')) : null,
      h('span', { class: 'ot-slot-name', title: slot.hint }, slot.label),
      h('button', {
        type: 'button', class: 'btn ghost small ip-paste', disabled: off, onclick: () => pastePicture(use),
        title: `Use the picture you copied as the ${slot.label} one`,
      }, 'Paste'));
    dropTarget(el, use, notAnImage);
    return el;
  }

  function draw() {
    const p = getProp(propId);
    if (dead || !p) return;
    const off = working || busy();
    const key = JSON.stringify([off, shown]);
    if (key === drawn) return;
    drawn = key;
    slots.replaceChildren(...SLOTS.map((slot) => card(p, slot, off)));
    note.hidden = shown.some((e) => e.side === 'front');
  }

  return {
    el,
    update(p) {
      const key = examplesKey(p);
      if (key !== asked) {
        asked = key;
        read();
      }
      draw();
    },
    destroy() {
      dead = true;
    },
  };
}
