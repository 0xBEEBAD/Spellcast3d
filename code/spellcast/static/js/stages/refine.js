// "3D-Refine All": a second pass over the 3D models. Hi3D takes a model that exists and carves it finer by the
// prop's picture - cleaner surfaces, crisper edges -, then the model's texture is made again on the new shape. It is
// the 3D stage's work with one parameter more (a 3D job with `refine`: the passes; adapters/pixal3d.py), so its jobs,
// their progress and their errors are the 3D stage's; the model as it was is kept for the way back. Only a model
// made here can be refined: an imported one has no picture it was made from.

import { api, propApi } from '../api.js';
import { h, plural } from '../dom.js';
import { icon } from '../icons.js';
import { boxesOf, getProp, jobFor, projectId, store } from '../store.js';
import { downloadHi3d, replaceProp, startJob, updateUi } from '../actions.js';
import { field, segmented } from '../controls.js';
import { attempt, confirmDialog, modal } from '../ui.js';
import {
  afterMove, boxFile, boxHeading, busyLayer, donateCorner, emptyState, errorLine, fadeIn, focusBox, gateLine, gateOpen,
  jobState, stageJob, statsBlock, thumbUrl, toolGate,
} from './common.js';
import { DEFAULT_VIEW, modelPane } from './preview.js';
import { tileable } from './rules.js';

export const PASSES = [1, 2];       // the hub's adapters/pixal3d.py REFINE_PASSES
const HI3D_BYTES = 11_364_913_260;  // Hi3D's AI models (install/models.py HI3D_BYTES), until the hub says
const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
const ABOUT = 'Hi3D goes over a 3D model once more by its picture: cleaner surfaces, crisper edges and small parts. '
  + 'The texture is made again on the new shape. It takes several minutes a prop, and the model as it was is kept: '
  + '“Back to the original” brings it back.';
const PASSES_HINT = 'One pass works at Hi3D’s finest grid and keeps the shape. Two passes start a grid coarser: '
  + 'slower, and they may reshape small parts.';

/** The passes a refinement runs, as picked last in this project. */
export const passesOf = () => (PASSES.includes(store.project?.ui?.refine_passes) ? store.project.ui.refine_passes : 1);

/** Why this prop's 3D model cannot be refined ('' when it can): none yet, a tileable texture, or an imported model. */
export function cannotRefine(prop) {
  if (tileable(prop)) return 'A tileable texture: it has no 3D model';
  if (!prop.mesh?.glb) return 'No 3D model yet: it is made in 3D first';
  if (prop.mesh.imported) return 'Your own 3D model: one is refined by the picture it was made from';
  return '';
}

/** The props "3D-Refine all" works on: every model that can be refined, was not yet, and is in no 3D job. */
export const toRefine = (boxes) => boxes.filter((p) => !cannotRefine(p) && !p.mesh.refined && !jobFor('mesh', p.id));

/**
 * Hi3D's AI models are a download of their own. With them on this PC nothing is asked; while they download the
 * artist is told to wait; without them a question first, and, agreed, the download starts (the refinement is asked
 * for again once it is through). Resolves whether a refinement can start now.
 */
export async function hi3dHere() {
  const hi3d = store.status?.hi3d;
  if (!hi3d || hi3d.available) return true;
  const size = gb(hi3d.total_bytes || HI3D_BYTES);
  if (hi3d.code === false) {
    await confirmDialog({ title: 'Hi3D is not here', message: 'Hi3D is not part of this Spellcast3D yet, so models cannot be refined.', cancel: null });
    return false;
  }
  if (hi3d.downloading) {
    await confirmDialog({
      title: 'Hi3D is still downloading',
      message: `Its AI models (${size}) are on their way into the models folder. Refine once the download is through.`, cancel: null,
    });
    return false;
  }
  const m = modal({
    title: 'Download Hi3D to refine 3D models?',
    body: h('div', { class: 'modal-text' },
      h('p', null, 'Refining is done by Hi3D. Before it runs:'),
      h('ul', null,
        h('li', null, `Its AI models are a one-time ${size} download, into the models folder, in the background.`),
        h('li', null, 'A prop takes several minutes to refine.'),
        h('li', null, 'Press “Refine” again once the download is through.'))),
    actions: [{ label: 'Cancel', value: false }, { label: `Download ${size}`, kind: 'primary', value: true }],
  });
  if ((await m.done) === true) await attempt(() => downloadHi3d());
  return false;
}

/** Asks the 3D generator to refine these props' models (a 3D job with the parameter `refine`). */
export async function refine(ids) {
  if (!ids.length || !(await hi3dHere())) return;
  await startJob('mesh', ids, { params: { refine: passesOf() } });
}

let host = null;
let ctx = null;
let view = null;         // the prop view on screen: {key, el, update(prop), destroy()}
let shownId = null;      // the prop shown last, kept while nobody picks another
let lastView = DEFAULT_VIEW;

function status(prop) {
  const job = jobState('mesh', prop);
  if (job) return job;
  const why = cannotRefine(prop);
  if (why) return { state: 'unreachable', message: why };
  if (prop.mesh.refined) return { state: 'done', message: `Refined (${plural(prop.mesh.refined.passes || 1, 'pass', 'passes')})` };
  return { state: 'idle', message: 'Not refined' };
}

function buildProp(prop) {
  const pane = modelPane({ onView: (mode) => { lastView = mode; } });
  const heading = boxHeading();
  const busy = busyLayer('mesh');
  const error = errorLine('mesh');
  const gate = gateLine('mesh');
  const facts = h('div');
  const passes = segmented(PASSES.map((n) => ({ value: n, label: plural(n, 'pass', 'passes'), title: PASSES_HINT })), passesOf(),
    (n) => updateUi({ refine_passes: n }));
  const go = h('button', { class: 'btn primary sv-refine-go', onclick: () => attempt(() => refine([prop.id])) }, icon('sparkles'), h('span'));
  const back = h('button', {
    class: 'btn ghost', hidden: true, title: 'The 3D model as it was before it was refined comes back; the refined one goes.',
    onclick: () => attempt(async () => {
      const now = getProp(prop.id);
      replaceProp(await api('POST', `${propApi(projectId(), prop.id)}/mesh/unrefine?glb=${encodeURIComponent(now.mesh.glb)}`));
    }),
  }, icon('reset'), 'Back to the original');
  const why = h('p', { class: 'hint', hidden: true });
  const side = h('div', { class: 'sv-side' },
    h('div', { class: 'sv-side-scroll' }, heading, error, gate,
      h('p', { class: 'hint' }, ABOUT), why, facts,
      field('Passes', passes, PASSES_HINT),
      h('div', { class: 'sv-refine-actions' }, go, back)));
  pane.stage.append(busy);
  const el = h('div', { class: 'sv sv-refine' }, h('div', { class: 'sv-media' }, pane.el), side);

  let shown = null;
  const update = (p) => {
    const made = p.mesh || {};
    const cannot = cannotRefine(p);
    const working = !!jobFor('mesh', p.id);
    heading.set(p, status(p).message, thumbUrl(p, 'mesh')
      || (p.images?.chosen ? thumbUrl(p, 'images') || boxFile(p, p.images.chosen, 'images') : null));
    error.sync(p);
    gate.sync();
    busy.sync(p);
    why.hidden = !cannot;
    why.textContent = cannot ? `${cannot}.` : '';
    passes.set(passesOf());
    go.disabled = !!cannot || working || !gateOpen(toolGate('mesh'));
    go.lastChild.textContent = made.refined ? 'Refine it once more' : 'Refine this model';
    back.hidden = !made.unrefined || working;
    facts.replaceChildren(made.refined ? statsBlock([
      ['Refined', plural(made.refined.passes || 1, 'pass', 'passes')],
      ['Made in', made.stats?.seconds ? `${Math.round(made.stats.seconds / 60)} min` : null],
    ], [made.stats?.warning]) : '');
    const key = made.glb ? boxFile(p, made.glb, 'mesh') : 'none';
    if (key === shown) return;
    shown = key;
    if (!made.glb) {
      pane.message(emptyState('cube', 'No 3D model yet', 'This prop becomes 3D in the 3D stage first.'));
      return;
    }
    pane.show(key, 'glb', { view: lastView, ...afterMove(ctx, thumbUrl(p, 'mesh')) });
  };
  return { key: prop.id, el, update, destroy: () => pane.destroy() };
}

function buildEmpty() {
  const el = h('div', { class: 'sv sv-refine sv-single' },
    h('div', { class: 'sv-stagebox' }, emptyState('cube', 'Nothing to refine yet', 'Make some 3D models in the 3D stage first.'),
      donateCorner()));
  return { key: 'empty', el, update() {}, destroy() {} };
}

function render() {
  if (!host) return;
  const { box: prop } = focusBox(ctx, 'mesh', { needsWork: (b) => !cannotRefine(b) && !b.mesh.refined, previousId: shownId });
  shownId = prop?.id ?? null;
  if (view?.key !== (prop ? prop.id : 'empty')) {
    view?.destroy();
    view = prop ? buildProp(prop) : buildEmpty();
    host.replaceChildren(view.el);
    fadeIn(view.el);
  }
  if (prop) view.update(prop);
}

export default {
  id: 'refine',
  title: '3D-Refine',
  // The call to action that leads here; it queues nothing - refining is asked for in this stage.
  enter: {
    label: '3D-Refine',
    hover: 'Goes on to 3D-Refine, where Hi3D goes over the 3D models once more for cleaner, crisper shapes. Nothing '
      + 'starts by itself there.',
  },
  plus: null,

  mount(el, c) {
    host = el;
    ctx = c;
    render();
  },

  update(c) {
    ctx = c;
    render();
  },

  unmount() {
    view?.destroy();
    view = null;
    host = null;
  },

  status,

  /** The prop the workbench shows. */
  shownId: () => shownId,

  /** Nothing is held back here but a model that is being made: the stage is optional. */
  ctaEnabled: () => (stageJob('mesh') ? { enabled: false, blocked: true, hint: 'The 3D models are being made. Wait until they are done.' }
    : { enabled: true }),

  /** "3D-Refine 3 props": every model that can be refined and was not yet. */
  rowAction() {
    const ids = toRefine(boxesOf()).map((p) => p.id);
    if (!ids.length || (ids.length === 1 && ids[0] === shownId)) return null;
    return {
      label: `3D-Refine ${plural(ids.length, 'prop')}`,
      icon: 'sparkles',
      hint: `Hi3D refines the 3D model of ${plural(ids.length, 'prop')}, one after the other (${plural(passesOf(), 'pass', 'passes')} each).`,
      run: () => refine(toRefine(boxesOf()).map((p) => p.id)),
    };
  },
};
