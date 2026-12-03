// "3D-Refine All": a second pass over the 3D models the artist chooses. Hi3D takes a model that exists and carves it
// finer by the prop's picture - cleaner surfaces, crisper edges -, then the model's texture is made again on the new
// shape. It is the 3D stage's work with one parameter more (a 3D job with `refine`; adapters/pixal3d.py),
// so its jobs, their progress and their errors are the 3D stage's. The panel's Front and Back slots (omniexamples.js,
// the pictures Omni-Texture's slots hold too) show the pictures Hi3D reads the shape by: the prop's own, or ones the
// artist gives in their place. Hi3D reads one picture, the model's front: so a model refined once more is read by the
// picture of its back where the prop has one - the 3D generator turns it round for that -, then by its front again
// (rules.js refineSide); the slot whose turn is next says so. The artist's own imported model has no picture: it is
// refined only once a Front one is given, and its texture is painted from a drawing of it that the 3D generator makes
// - from the front, or from all four sides where the artist picks that under the slots ("Texture from": SIDES).
// Nothing is refined by arriving here: on each prop's tile in the props column the artist picks "Skip | 1024 | 1536"
// (tileChoice: whether it is chosen, mesh.settings.refine_chosen, and the grid of its pass, refine_passes - 1024 only
// where its model may take it, rules.js refineChoices), and "3D-Refine more" in the viewport's lower-left corner refines
// the chosen props' models as they are now - a refined one once more - with "Textures now: NO" to its right, their shapes
// alone (plain grey maps: quicker, for props Omni-Texture paints anyway). The workbench shows the prop's model:
// "Original | Refined 1 | Refined 2 | …" in the viewport's upper-right corner goes between the model as it was first
// and the model each refinement made (all kept beside the prop's own: rules.js refinedModels); the Smooth and Sharpen
// brushes of the 3D stage (sculptbar.js) work on the prop's model, the latest refinement's - never on a kept one.
// "Reset to the original mesh" gives the prop the model as it was.

import { api, propApi } from '../api.js';
import { h, plural } from '../dom.js';
import { icon } from '../icons.js';
import { boxesOf, bump, getProp, jobFor, projectId, store } from '../store.js';
import { queueSettings, replaceProp, startJob } from '../actions.js';
import { rowField, segmented, spinner } from '../controls.js';
import { attempt, confirmDialog, toast } from '../ui.js';
import { ring } from '../shell/anim.js';
import {
  afterMove, boxFile, boxHeading, busyLayer, donateCorner, emptyState, errorLine, fadeIn, focusBox, gateLine, gateOpen,
  jobState, modelHeld, stageJob, statsBlock, texturesBox, texturesOn, thumbUrl, toolGate,
} from './common.js';
import { hi3dDownloadNote, hi3dHere, hi3dNote, poweredByHi3d } from './hi3d.js';
import { DEFAULT_VIEW, modelPane, rememberWireframe, wireframeOn } from './preview.js';
import {
  REFINE_SIDES, frontGiven, meshFresh, meshGrid, refineChoices, refinePasses, refineSide, refineTextured, refinedModels,
  refinedSides, tileable,
} from './rules.js';
import { createExamplesBox } from './omniexamples.js';
import { createSculptBar } from './sculptbar.js';

/** "1024 → 1536": passes in words. */
const passesWords = (passes) => (Array.isArray(passes) ? passes.join(' → ') : '');
const GO = '3D-Refine more';
// The choice on a prop's tile: left out, or refined at one of the grids its model may take.
const SKIP = 'skip';
const CHOICE_DO = {
  skip: 'Left out: “3D-Refine more” does not refine it.',
  1024: 'Refined at the 1024 grid by “3D-Refine more”: the quicker.',
  1536: 'Refined at the 1536 grid by “3D-Refine more”: finer, two to four times as long as at 1024.',
};
const CHOICE_TITLE = 'Whether “3D-Refine more” refines this 3D model, and at which grid';
const PICK = 'Pick 1024 or 1536 on a prop’s tile on the left to choose it, then press “3D-Refine more”.';
const RESET = 'Reset to the original mesh';
const NO_TEXTURE = 'This model has no texture, and a refinement gives it none: its shape alone is refined.';
// The Front and Back slots (omniexamples.js, the pictures Omni-Texture's slots hold too).
const PICTURES = {
  title: 'Hi3D refines the shape by these pictures:',
  hint: 'The first refinement uses Front. The second uses Back (if provided), then the Front again. Click or drag-drop '
    + 'an image to give your own; Omni-Texture’s Front and Back will use the same ones.',
  note: 'Add the Front picture: your own model is refined by it.',
  nextHint: 'The next refinement of this model reads its shape by this picture.',
};
const SIDE_NAME = { front: 'Front', back: 'Back' };
// "Texture from: Front | All sides", under the Front slot of the artist's own model that has a texture, where
// Pixal3D's multi-view models are on this PC (mesh.settings.refine_all_round; the front at first).
const SIDES = {
  front: 'The new texture is painted by a drawing of your model seen from the front: its colours stay closest to '
    + 'yours; the sides and the back are painted to match.',
  all: 'The new texture is painted by drawings of your model from all four sides, so your own texture guides every '
    + 'side. Light colours can come out paler: the multi-view AI models paint them so.',
  paler: 'From all sides, light colours can come out paler than yours.',
};
// Over a prop that has its 3D model while models are being refined: the card is the job's (as in 3D).
const HELD = 'Its 3D model shows once all are made';
const WORKED_ON = 'This prop is being worked on: its 3D model cannot change until that is done.';

/**
 * Why this prop's 3D model cannot be refined ('' when it can): none yet, a tileable texture, one made from another
 * picture than the prop has now (Hi3D carves a model by its picture: 3D makes it again first), or the artist's own
 * without a Front picture to be refined by (the panel's slot). As the hub's adapters/pixal3d.py _refining: a model
 * made from the front view alone is refined as it is, whether the multi-view models have arrived since or not.
 */
export function cannotRefine(prop) {
  if (tileable(prop)) return 'A tileable texture: it has no 3D model';
  if (!prop.mesh?.glb) return 'No 3D model yet: it is made in 3D first';
  if (!meshFresh(prop)) return 'Made from an older picture: make it again in 3D first';
  if (prop.mesh.imported && !frontGiven(prop)) return 'Your own model needs a Front picture to be refined by';
  return '';
}

/** The artist picked a grid on the prop's tile: "3D-Refine more" refines it. */
export const refineChosen = (prop) => prop?.mesh?.settings?.refine_chosen === true;

/** The prop's tile offers the pick: it has a 3D model that this computer could refine and no 3D job has it. */
const canChoose = (prop) => !prop.draft && !unsupported() && !!prop.mesh?.glb && !tileable(prop) && !jobFor('mesh', prop.id);

/**
 * The props "3D-Refine more" works on: every chosen model that can be refined and is in no 3D job, as it is now - a
 * refined one is refined once more.
 */
export const refineBatch = (boxes) => boxes.filter((p) => refineChosen(p) && !cannotRefine(p) && !jobFor('mesh', p.id));

/**
 * Asks the 3D generator to refine these props' models, each in its own passes (a 3D job with the parameter
 * `refine`). textured false: their shapes alone, no texture made on them (the job's "textured": false: "Textures now: NO").
 */
export async function refine(ids, textured = true) {
  if (!ids.length || !(await hi3dHere())) return;
  await startJob('mesh', ids, { params: { refine: true, ...(textured ? {} : { textured: false }) } });
}

let host = null;
let ctx = null;
let view = null;         // the prop view on screen: {key, el, go (the corner's button row), update(prop), destroy()}
let shownId = null;      // the prop shown last, kept while nobody picks another
let lastView = DEFAULT_VIEW;

const unsupported = () => toolGate('mesh').kind === 'unsupported';

function status(prop) {
  const job = jobState('mesh', prop);
  if (job) return job;
  const why = cannotRefine(prop);
  if (why) return { state: 'unreachable', message: why };
  if (prop.mesh.refined) return { state: 'done', message: `Refined at ${passesWords(prop.mesh.refined.passes) || meshGrid(prop)}` };
  return { state: 'idle', message: refineChosen(prop) ? `Chosen: waits for “${GO}”` : 'Not chosen: stays as it was made' };
}

// ---- "3D-Refine more" and "Textures now: YES | NO", in the viewport's lower-left corner (as the 3D stage's) -----

/**
 * The button that starts the job for the chosen props (refineBatch) - each model as it is now, a refined one refined
 * once more -, and to its right whether their texture is made again on the new shapes (common.texturesBox; OFF: their
 * shapes alone, about a fifth quicker). Hidden where this computer makes no 3D models. (What the brushes did last is
 * in the model's file before any job reads it: actions.js startJob.)
 */
function goButtons() {
  const words = h('span');
  const count = h('span', { class: 'go-count' });
  const glyph = h('span', { class: 'ms-glyph' });
  let starting = false;
  const btn = h('button', { type: 'button', class: 'btn primary ms-go', onclick: () => go() }, glyph, words, count);
  const textures = texturesBox('refine', () => sync());
  const el = h('div', { class: 'ms-go-row' }, btn, textures);

  async function go() {
    const ids = refineBatch(boxesOf()).map((p) => p.id);
    if (starting || !ids.length) return;
    starting = true;
    sync();
    await attempt(() => refine(ids, texturesOn('refine')));
    starting = false;
    sync();
  }

  function sync() {
    el.hidden = unsupported();
    if (el.hidden) return;
    const n = refineBatch(boxesOf()).length;
    const busy = starting || (!n && !!stageJob('mesh'));
    btn.disabled = busy || !n || !gateOpen(toolGate('mesh'));
    textures.sync();
    btn.classList.toggle('working', busy);
    words.textContent = busy ? 'Refining…' : GO;
    count.textContent = n && !busy ? String(n) : '';
    count.hidden = !count.textContent;
    const shown = busy ? 'working' : 'sparkles';
    if (glyph.dataset.icon !== shown) {
      glyph.dataset.icon = shown;
      glyph.replaceChildren(busy ? spinner() : icon('sparkles'));
    }
    const refused = [...new Set(boxesOf().filter(refineChosen).map(cannotRefine).filter(Boolean))];
    btn.title = busy ? 'The 3D models are being made. The props’ tiles say how far each one is.'
      : n ? `Hi3D refines the 3D model of ${plural(n, 'chosen prop')} as it is now (a refined one once more), one after `
        + `the other${texturesOn('refine') ? '.' : ': their shapes alone, with plain grey maps in place of a texture (Textures now: NO).'}`
        : refused.length ? `The chosen props cannot be refined yet. ${refused.join('. ')}.` : PICK;
  }
  el.sync = sync;
  el.button = btn;
  return el;
}

// ---- one prop -------------------------------------------------------------------------------------------------

function buildProp(prop) {
  const id = prop.id;
  const cur = () => getProp(id) || prop;
  // "Original | Refined 1 | Refined 2 | …": built anew for each list of refinements (refinedModels: one not kept has
  // no button), the latest - the prop's own model - picked then; the pick stays while the prop is refined no further.
  const sides = h('div', { class: 'rf-sides' });
  let listed = null;          // the refinements' models the switch was built for, as one text
  let side = 0;               // the refinement shown, by its number; 0: the original
  function buildSides(models) {
    const latest = models.length;
    const refinements = models.map((file, i) => ({ value: i + 1, file })).filter((o) => o.file).map(({ value }) => ({
      value, label: `Refined ${value}`,
      title: value === latest ? 'The model as Hi3D refined it last: the prop’s 3D model now'
        : `The model as refinement ${value} made it, before it was refined again`,
    }));
    const seg = segmented([{ value: 0, label: 'Original', title: 'The 3D model as it was before Hi3D refined it' },
      ...(latest ? refinements : [{ value: 1, label: 'Refined 1', title: `Not refined yet. ${PICK}` }])], latest, (v) => {
      side = v;
      renderMedia(cur());
    });
    if (!latest) seg.buttons[1].disabled = true;
    sides.replaceChildren(seg);
  }
  const pane = modelPane({ tools: [sides], onView: (mode) => { lastView = mode; } });
  pane.maps.offerWireframe(wireframeOn('refine', false), (on) => rememberWireframe('refine', on));
  const busy = busyLayer('mesh');
  let changing = false;       // the reset to the original is on its way: no stroke begins, nothing is asked twice
  const sculpt = createSculptBar({
    busy: () => changing || modelHeld(id),
    brushUp: () => pane.maps.select('none', true),
  });
  const go = goButtons();
  pane.stage.append(busy, go, sculpt.el);

  let shown = null;
  let framed = false;         // after the first model, the switch keeps the camera: the artist compares up close
  function renderMedia(p) {
    const made = p.mesh || {};
    const models = made.unrefined ? refinedModels(p) : [];
    const refined = models.length > 0;
    if (JSON.stringify(models) !== listed) {     // refined (once more), or back to its original: the prop's model shows
      listed = JSON.stringify(models);
      side = models.length;
      buildSides(models);
    }
    sides.hidden = !made.glb || (!refined && !!cannotRefine(p));      // (nothing to compare)
    const file = !refined ? made.glb : side ? models[side - 1] : made.unrefined;
    const own = file === made.glb;
    const chosen = refineChosen(p);
    pane.badges(
      cannotRefine(p) || unsupported() || jobFor('mesh', p.id) ? null
        : !chosen ? h('span', { class: 'chip', title: PICK }, icon('info'),
          refined ? 'Not chosen: stays as it is' : 'Not chosen: stays as it was made')
          : h('span', { class: 'chip ot-chosen' }, icon('sparkles'), `Chosen: waits for “${GO}”`));
    const held = !!file && !!stageJob('mesh');
    const key = held ? 'held' : file ? boxFile(p, file, 'mesh') : 'none';
    if (key === shown) return;
    shown = key;
    sculpt.unbind();
    if (held) {
      pane.message(h('div'));
      return;
    }
    if (!file) {
      pane.message(emptyState('cube', 'No 3D model yet', 'This prop becomes 3D in the 3D stage first.',
        h('button', { class: 'btn ghost', onclick: () => ctx?.goto('mesh') }, icon('cube'), 'Go to 3D')));
      return;
    }
    pane.show(key, 'glb', { keepView: framed, view: lastView, ...afterMove(ctx, thumbUrl(p, 'mesh')) }).then((ok) => {
      if (!ok) return;
      framed = true;
      // The brushes change the prop's model, never a model kept beside it (the original, an earlier refinement's).
      if (shown !== key || !own || !pane.viewer) return;
      sculpt.bind({ viewer: pane.viewer, project: projectId(), propId: id, glb: made.glb, sculpted: !!cur().mesh?.sculpted });
    });
  }

  const heading = boxHeading();
  const error = errorLine('mesh');
  const gate = gateLine('mesh');
  const facts = h('div');
  const oneWords = h('span');
  const one = h('button', {
    class: 'btn primary sv-wide', onclick: () => attempt(() => refine([id], texturesOn('refine'))),
  }, icon('sparkles'), oneWords);
  const back = h('button', { class: 'btn ghost sv-wide', hidden: true, onclick: () => attempt(backToOriginal) },
    icon('reset'), RESET);
  const bare = h('p', { class: 'hint', hidden: true }, NO_TEXTURE);
  // (the side the next refinement reads: asked of the slots, which know from the hub whether there is a Back picture)
  const nextSide = (p) => refineSide(p, pictures.shows('back'));
  const pictures = createExamplesBox(id, {
    sides: REFINE_SIDES, ...PICTURES, next: (p) => (cannotRefine(p) ? null : nextSide(p)), onShown: () => render(),
  });
  const textureFrom = segmented([{ value: 'front', label: 'Front', title: SIDES.front },
    { value: 'all', label: 'All sides', title: SIDES.all }], 'front', (picked) => {
    queueSettings(id, 'mesh', { refine_all_round: picked === 'all' });
    render();
  });
  const textureField = rowField('Texture from', textureFrom, SIDES.paler);
  const [, paler] = textureField.children;
  const hi3d = hi3dDownloadNote(() => render());
  const el = h('div', { class: 'sv sv-refine' }, h('div', { class: 'sv-media' }, pane.el),
    h('div', { class: 'sv-side' },
      h('div', { class: 'sv-side-scroll' }, heading, pictures.el, textureField, poweredByHi3d(), bare, hi3d, facts),
      h('div', { class: 'sv-foot' }, error, gate, back, one)));

  /** The prop's model is again the one kept from before its refinement; the viewport loads that file anew. */
  async function backToOriginal() {
    const now = cur();
    if (changing || !now.mesh?.unrefined || !(await confirmDialog({
      title: 'Reset to the original mesh?', ok: RESET,
      message: 'Every refined model goes (Refined 1, 2, …), with what the brushes did to them. Refining it again takes '
        + 'several minutes.',
    }))) return;
    changing = true;
    try {
      await sculpt.flush();       // (no save of the refined shape is under way when the file changes)
      const prop = await api('POST', `${propApi(projectId(), id)}/mesh/unrefine?glb=${encodeURIComponent(now.mesh.glb)}`);
      sculpt.forget();
      bump('mesh', id);
      replaceProp(prop);
      toast(`${prop.name} has its original 3D model again.`, 'success');
    } finally {
      changing = false;
      render();
    }
  }

  return {
    key: id, el, go,
    update(p) {
      const made = p.mesh || {};
      const cannot = cannotRefine(p);
      const working = !!jobFor('mesh', p.id);
      renderMedia(p);
      heading.set(p, status(p).message, thumbUrl(p, 'mesh')
        || (p.images?.chosen ? thumbUrl(p, 'images') || boxFile(p, p.images.chosen, 'images') : null));
      error.sync(p);
      gate.sync();
      busy.sync(p, made.glb ? HELD : '');
      go.sync();
      bare.hidden = !!cannot || refineTextured(p);
      pictures.el.hidden = !made.glb || tileable(p);
      if (!pictures.el.hidden) pictures.update(p);
      const allRound = made.settings?.refine_all_round === true;
      textureField.hidden = !!cannot || !made.imported || !refineTextured(p) || !store.status?.multiview?.available;
      textureFrom.set(allRound ? 'all' : 'front');
      for (const button of textureFrom.buttons) button.disabled = working;      // (the job reads the choice as it starts on the prop)
      paler.hidden = !allRound;
      hi3d.sync(unsupported() ? null : hi3dNote(store.status, 'Models cannot be refined without it.'));
      one.hidden = unsupported();
      one.disabled = !!cannot || working || !gateOpen(toolGate('mesh'));
      oneWords.textContent = working ? 'Refining…' : made.refined ? 'Refine it once more' : 'Refine this model';
      one.title = cannot || working ? ''
        : `Hi3D refines this model at the ${refinePasses(p)[0]} grid, by its ${SIDE_NAME[nextSide(p)]} picture.`;
      const held = modelHeld(p.id);
      back.hidden = !made.unrefined || working;
      back.disabled = changing || held;
      back.title = held ? WORKED_ON : 'The prop gets the 3D model it had before it was refined; the refined one goes.';
      facts.replaceChildren(made.refined ? statsBlock([
        ['Refined at', passesWords(made.refined.passes) || String(meshGrid(p))],
        ['Read by', refinedSides(p).map((side) => SIDE_NAME[side]).join(' → ') || null],
        ['Made in', made.stats?.seconds ? `${Math.round(made.stats.seconds / 60)} min` : null],
      ], [made.stats?.warning]) : '');
    },
    destroy() {
      pictures.destroy();
      sculpt.destroy();
      pane.destroy();
    },
  };
}

function buildEmpty() {
  const el = h('div', { class: 'sv sv-refine sv-single' },
    h('div', { class: 'sv-stagebox' }, emptyState('cube', 'Nothing to refine yet', 'Make some 3D models in the 3D stage first.'),
      donateCorner()));
  return { key: 'empty', el, update() {}, destroy() {} };
}

function render() {
  if (!host) return;
  const { box: prop } = focusBox(ctx, 'mesh', {
    needsWork: (b) => refineChosen(b) && !cannotRefine(b) && !b.mesh.refined, previousId: shownId,
  });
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
    hover: 'Goes on to 3D-Refine, where Hi3D goes over the 3D models you choose once more, for cleaner, crisper '
      + 'shapes. Nothing starts by itself there: props you do not choose stay as they are.',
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

  /**
   * "Skip | 1024 | 1536" on the tile of every prop with a 3D model: left out, or chosen and refined at that grid - 1024
   * only where its model may take it (rules.js refineChoices: one made at 1536 shows none). None while a 3D job of
   * the prop waits or runs: the job reads the pick as it starts on the prop, and the tile's bar says how far it is.
   */
  tileChoice: (prop) => (canChoose(prop) ? {
    options: [SKIP, ...refineChoices(prop).map(([grid]) => String(grid))].map((value) => ({
      value, label: value === SKIP ? 'Skip' : value, title: CHOICE_DO[value],
    })),
    value: refineChosen(prop) ? String(refinePasses(prop)[0]) : SKIP,
    title: CHOICE_TITLE,
  } : null),

  /** A click on one of them: the prop left out, or chosen at that grid (saved like any setting). */
  chooseTile(id, value) {
    const prop = getProp(id);
    if (!prop || !canChoose(prop)) return;
    queueSettings(id, 'mesh', value === SKIP ? { refine_chosen: false } : { refine_chosen: true, refine_passes: [Number(value)] });
    render();
    if (value !== SKIP) ring(view?.go?.button);     // what the pick is for: the button that refines the chosen props
  },

  /** The prop the workbench shows. */
  shownId: () => shownId,

  /** Nothing is held back here but a model that is being made: refining is the artist's choice, prop by prop. */
  ctaEnabled: () => (stageJob('mesh') ? { enabled: false, blocked: true, hint: 'The 3D models are being made. Wait until they are done.' }
    : { enabled: true }),
};
