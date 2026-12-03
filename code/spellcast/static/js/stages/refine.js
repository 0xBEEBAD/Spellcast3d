// "3D-Refine All": a second pass over the 3D models the artist chooses. Hi3D takes a model that exists and carves it
// finer by the prop's picture - cleaner surfaces, crisper edges -, then the model's texture is made again on the new
// shape. It is the 3D stage's work with one parameter more (a 3D job with `refine`; adapters/pixal3d.py),
// so its jobs, their progress and their errors are the 3D stage's. The panel's Front slot (omniexamples.js, the
// picture Omni-Texture's Front slot holds too) shows the picture Hi3D reads the shape by: the prop's own, or one the
// artist gives in its place. The artist's own imported model has no picture: it is refined only once one is given,
// and its texture is painted from a drawing of it that the 3D generator makes.
// Nothing is refined by arriving here: the artist ticks the box beside a prop's tile (mesh.settings.refine_chosen), and
// "3D-Refine the chosen" in the viewport's lower-left corner refines the ticked props' models - with "Textures: OFF"
// to its right, their shapes alone (plain grey maps: quicker, for props Omni-Texture paints anyway). The workbench shows
// the prop's model: "Original | Refined" in the viewport's upper-right corner goes between the model as it was (kept
// beside the refined one) and the refined one; the Smooth and Sharpen brushes of the 3D stage (sculptbar.js) work on
// the prop's model - never on the kept original. "Back to the original" gives the prop the model as it was.
// The passes are the prop's own (mesh.settings.refine_passes; rules.js refinePasses), picked on its tile in the props
// column while it is chosen (tileChoice): one pass at the 1024 or the 1536 grid, or two, the second at 1536 - only those
// its model may take (rules.js refineChoices). A model starts at its own grid.

import { api, propApi } from '../api.js';
import { h, plural } from '../dom.js';
import { icon } from '../icons.js';
import { boxesOf, bump, getProp, jobFor, projectId, store } from '../store.js';
import { queueSettings, replaceProp, startJob } from '../actions.js';
import { segmented, spinner } from '../controls.js';
import { attempt, confirmDialog, toast } from '../ui.js';
import { ring } from '../shell/anim.js';
import {
  afterMove, boxFile, boxHeading, busyLayer, donateCorner, emptyState, errorLine, fadeIn, focusBox, gateLine, gateOpen,
  jobState, liveDeps, stageJob, statsBlock, texturesBox, texturesOn, thumbUrl, toolGate,
} from './common.js';
import { hi3dDownloadNote, hi3dHere, hi3dNote, poweredByHi3d } from './hi3d.js';
import { DEFAULT_VIEW, modelPane, rememberWireframe, wireframeOn } from './preview.js';
import { frontGiven, meshFresh, meshGrid, refineChoices, refinePasses, refineTextured, tileable } from './rules.js';
import { createExamplesBox } from './omniexamples.js';
import { createSculptBar } from './sculptbar.js';

const ABOUT = 'Hi3D goes over a 3D model once more by its picture: cleaner surfaces, crisper edges and small parts. '
  + 'The texture is made again on the new shape. It takes several minutes a prop, and the model as it was is kept: '
  + '“Back to the original” brings it back.';
/** "1024 → 1536": passes in words. */
const passesWords = (passes) => (Array.isArray(passes) ? passes.join(' → ') : '');
// The passes on a prop's tile: "1K+1.5K" for [1024, 1536], what each is for on its button.
const GRID_SHORT = { 1024: '1K', 1536: '1.5K' };
const PASSES_DO = {
  1024: 'One pass at the 1024 grid: the quickest.',
  1536: 'One pass at the 1536 grid: finer, two to four times as long as one at 1024.',
  '1024,1536': 'Two passes, at 1024 then at 1536: longer, and they may reshape small parts.',
  '1536,1536': 'Two passes at 1536: the finest and the longest; they may reshape small parts.',
};
const PASSES_TITLE = 'The passes Hi3D runs over this 3D model (the texture is made once, after the last)';
const TICK = 'Tick the box beside a prop on the left to choose it, then press “3D-Refine the chosen”.';
const NO_TEXTURE = 'This model has no texture, and a refinement gives it none: its shape alone is refined.';
// Under the about text for the artist's own imported model.
const OWN = 'Your own model was made from no picture: Hi3D refines its shape by the Front picture you give below, and '
  + 'a texture is painted from a drawing of the model seen from the front. Refined, it keeps its size and place.';
// The Front slot (omniexamples.js, the picture Omni-Texture's Front slot holds too).
const FRONT = {
  title: 'Hi3D refines the shape by this front picture:',
  hint: 'The prop’s own picture, or one you give here: click or drag-drop an image. Omni-Texture’s Front picture is '
    + 'the same one.',
  note: 'Add the Front picture: your own model is refined by it.',
};
// Over a prop that has its 3D model while models are being refined: the card is the job's (as in 3D).
const HELD = 'Its 3D model shows once all are made';

/**
 * Why this prop's 3D model cannot be refined ('' when it can): none yet, a tileable texture, one made from another
 * picture than the prop has now (Hi3D carves a model by its picture: 3D makes it again first), or the artist's own
 * without a Front picture to be refined by (the panel's slot).
 */
export function cannotRefine(prop) {
  if (tileable(prop)) return 'A tileable texture: it has no 3D model';
  if (!prop.mesh?.glb) return 'No 3D model yet: it is made in 3D first';
  if (!meshFresh(prop, liveDeps())) return 'Made from an older picture: make it again in 3D first';
  if (prop.mesh.imported && !frontGiven(prop)) return 'Your own model needs a Front picture to be refined by';
  return '';
}

/** The artist ticked the prop for 3D-Refine. */
export const refineChosen = (prop) => prop?.mesh?.settings?.refine_chosen === true;

/**
 * The props "3D-Refine the chosen" works on: every chosen model that can be refined, was not yet, and is in no 3D
 * job. again: those refined already instead (they are refined once more).
 */
export const refineBatch = (boxes, { again = false } = {}) => boxes.filter((p) => refineChosen(p) && !cannotRefine(p)
  && !!p.mesh.refined === again && !jobFor('mesh', p.id));

/**
 * Asks the 3D generator to refine these props' models, each in its own passes (a 3D job with the parameter
 * `refine`). textured false: their shapes alone, no texture made on them (the job's "textured": false: "Textures: OFF").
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
  return { state: 'idle', message: refineChosen(prop) ? 'Chosen: waits for “3D-Refine the chosen”' : 'Not chosen: stays as it was made' };
}

// ---- "3D-Refine the chosen" and "Textures: ON | OFF", in the viewport's lower-left corner (as the 3D stage's) ----

/**
 * The button that starts the job for the chosen props (refineBatch), and to its right whether their texture is made
 * again on the new shapes (common.texturesBox; OFF: their shapes alone, about a fifth quicker). "… again" once every
 * chosen prop is refined (asked first: they are refined once more). Hidden where this computer makes no 3D models.
 * (What the brushes did last is in the model's file before any job reads it: actions.js startJob.)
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
    if (starting) return;
    const textured = texturesOn('refine');
    let ids = refineBatch(boxesOf()).map((p) => p.id);
    if (!ids.length) {
      ids = refineBatch(boxesOf(), { again: true }).map((p) => p.id);
      if (!ids.length || !(await confirmDialog({
        title: `Refine ${plural(ids.length, 'prop')} once more${textured ? '' : ', without textures'}?`, ok: 'Refine them again',
        message: 'Every chosen prop is refined already. Hi3D then goes over the refined models once more; the '
          + 'models as they were first made stay kept.',
      }))) return;
    }
    starting = true;
    sync();
    await attempt(() => refine(ids, textured));
    starting = false;
    sync();
  }

  function sync() {
    el.hidden = unsupported();
    if (el.hidden) return;
    const todo = refineBatch(boxesOf());
    const again = todo.length ? [] : refineBatch(boxesOf(), { again: true });
    const busy = starting || (!todo.length && !!stageJob('mesh'));
    const n = todo.length || again.length;
    btn.disabled = busy || !n || !gateOpen(toolGate('mesh'));
    textures.sync();
    btn.classList.toggle('working', busy);
    words.textContent = busy ? 'Refining…' : todo.length || !again.length ? '3D-Refine the chosen' : '3D-Refine the chosen again';
    count.textContent = n && !busy ? String(n) : '';
    count.hidden = !count.textContent;
    const shown = busy ? 'working' : 'sparkles';
    if (glyph.dataset.icon !== shown) {
      glyph.dataset.icon = shown;
      glyph.replaceChildren(busy ? spinner() : icon('sparkles'));
    }
    btn.title = busy ? 'The 3D models are being made. The props’ tiles say how far each one is.'
      : n ? `Hi3D refines the 3D model of ${plural(n, 'chosen prop')}, one after the other, each in its own passes${
        texturesOn('refine') ? '.' : ': their shapes alone, with plain grey maps in place of a texture (Textures: OFF).'}`
        : boxesOf().some(refineChosen) ? 'The chosen props need a 3D model first: make them in 3D.'
          : 'Choose props first: tick the boxes beside them on the left.';
  }
  el.sync = sync;
  el.button = btn;
  return el;
}

// ---- one prop -------------------------------------------------------------------------------------------------

function buildProp(prop) {
  const id = prop.id;
  const cur = () => getProp(id) || prop;
  // The refined model shows first; the model as it was a click away (kept while this prop is on screen).
  let side = 'refined';
  const sides = segmented([
    { value: 'original', label: 'Original', title: 'The 3D model as it was before Hi3D refined it' },
    { value: 'refined', label: 'Refined', title: '' },      // (says why it cannot be picked: renderMedia)
  ], side, (v) => {
    side = v;
    renderMedia(cur());
  });
  const pane = modelPane({ tools: [sides], onView: (mode) => { lastView = mode; } });
  pane.maps.offerWireframe(wireframeOn('refine', false), (on) => rememberWireframe('refine', on));
  const busy = busyLayer('mesh');
  let changing = false;       // "Back to the original" is on its way: no stroke begins, nothing is asked twice
  const sculpt = createSculptBar({
    busy: () => changing || ['mesh', 'omnitexture', 'retopo', 'projection'].some((stage) => !!jobFor(stage, id)),
  });
  const go = goButtons();
  pane.stage.append(busy, go, sculpt.el);

  let shown = null;
  let framed = false;         // after the first model, the switch keeps the camera: the artist compares up close
  let passesShown = null;     // the refinement the switch last stood for
  function renderMedia(p) {
    const made = p.mesh || {};
    const refined = !!made.refined && !!made.unrefined;
    const passes = refined ? made.refined.passes : 0;
    if (passes !== passesShown) {       // refined (once more), or back to its original: the prop's model shows
      passesShown = passes;
      side = 'refined';
    }
    const original = refined && side === 'original';
    const [, mine] = sides.buttons;
    sides.hidden = !made.glb || (!refined && !!cannotRefine(p));      // (nothing to compare)
    sides.set(refined ? side : 'original');
    mine.disabled = !refined;
    mine.title = refined ? 'The model as Hi3D refined it: the prop’s 3D model now' : `Not refined yet. ${TICK}`;
    const chosen = refineChosen(p);
    pane.badges(
      cannotRefine(p) || unsupported() || jobFor('mesh', p.id) ? null
        : !chosen ? h('span', { class: 'chip', title: TICK }, icon('info'),
          refined ? 'Not chosen: stays as it is' : 'Not chosen: stays as it was made')
          : !refined ? h('span', { class: 'chip ot-chosen' }, icon('sparkles'), 'Chosen: waits for “3D-Refine the chosen”') : null);
    const file = original ? made.unrefined : made.glb;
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
      // The brushes change the prop's model, never the original kept beside a refined one.
      if (shown !== key || original || !pane.viewer) return;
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
  const back = h('button', {
    class: 'btn ghost sv-wide', hidden: true, title: 'The prop gets the 3D model it had before it was refined; the refined one goes.',
    onclick: () => attempt(backToOriginal),
  }, icon('reset'), 'Back to the original');
  const bare = h('p', { class: 'hint', hidden: true }, NO_TEXTURE);
  const own = h('p', { class: 'hint', hidden: true }, OWN);
  const front = createExamplesBox(id, { busy: () => !!jobFor('mesh', id), sides: ['front'], ...FRONT });
  const hi3d = hi3dDownloadNote(() => render());
  const el = h('div', { class: 'sv sv-refine' }, h('div', { class: 'sv-media' }, pane.el),
    h('div', { class: 'sv-side' },
      h('div', { class: 'sv-side-scroll' }, heading, h('p', { class: 'hint' }, ABOUT), own, front.el, poweredByHi3d(),
        bare, hi3d, facts),
      h('div', { class: 'sv-foot' }, error, gate, back, one)));

  /** The prop's model is again the one kept from before its refinement; the viewport loads that file anew. */
  async function backToOriginal() {
    const now = cur();
    if (changing || !now.mesh?.unrefined || !(await confirmDialog({
      title: 'Go back to the original 3D model?', ok: 'Back to the original',
      message: 'The refined model goes, with what the brushes did to it. Refining it again takes several minutes.',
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
      own.hidden = !made.imported;
      front.el.hidden = !made.glb || tileable(p);
      if (!front.el.hidden) front.update(p);
      hi3d.sync(unsupported() ? null : hi3dNote(store.status, 'Models cannot be refined without it.'));
      one.hidden = unsupported();
      one.disabled = !!cannot || working || !gateOpen(toolGate('mesh'));
      oneWords.textContent = working ? 'Refining…' : made.refined ? 'Refine it once more' : 'Refine this model';
      back.hidden = !made.unrefined || working;
      back.disabled = changing;
      facts.replaceChildren(made.refined ? statsBlock([
        ['Refined at', passesWords(made.refined.passes) || String(meshGrid(p))],
        ['Made in', made.stats?.seconds ? `${Math.round(made.stats.seconds / 60)} min` : null],
      ], [made.stats?.warning]) : '');
    },
    destroy() {
      front.destroy();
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

  /** The box beside a prop's tile, ticked while it is chosen for 3D-Refine; none for a model that cannot be refined. */
  tileCheck: (prop) => (!prop.draft && !unsupported() && !cannotRefine(prop) ? {
    on: refineChosen(prop),
    title: refineChosen(prop) ? 'Chosen for 3D-Refine: click to leave it out' : 'Choose it for 3D-Refine',
  } : null),

  /**
   * The prop's passes on its tile while it is chosen, those its model may take (rules.js refineChoices: one made at 1536
   * shows no 1K), the ones it runs on.
   */
  tileChoice: (prop) => (!prop.draft && !unsupported() && !cannotRefine(prop) && refineChosen(prop) ? {
    options: refineChoices(prop).map((grids) => ({
      value: grids.join(), label: grids.map((grid) => GRID_SHORT[grid]).join('+'), title: PASSES_DO[grids.join()],
    })),
    value: refinePasses(prop).join(),
    title: PASSES_TITLE,
  } : null),

  /** A click on one of them: the prop's passes from now on (saved like any setting). */
  chooseTile(id, value) {
    const prop = getProp(id);
    if (!prop || prop.draft || cannotRefine(prop)) return;
    queueSettings(id, 'mesh', { refine_passes: value.split(',').map(Number) });
    render();
  },

  /** A click on that box chooses the prop or leaves it out (saved like any setting). */
  checkTile(id) {
    const prop = getProp(id);
    if (!prop || prop.draft || cannotRefine(prop)) return;
    const chosen = !refineChosen(prop);
    queueSettings(id, 'mesh', { refine_chosen: chosen });
    render();
    if (chosen) ring(view?.go?.button);     // what the tick is for: the button that refines the chosen props
  },

  /** The prop the workbench shows. */
  shownId: () => shownId,

  /** Nothing is held back here but a model that is being made: refining is the artist's choice, prop by prop. */
  ctaEnabled: () => (stageJob('mesh') ? { enabled: false, blocked: true, hint: 'The 3D models are being made. Wait until they are done.' }
    : { enabled: true }),
};
