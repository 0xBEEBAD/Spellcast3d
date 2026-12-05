// "All Pivots": where each prop's finished model stands in its saved files. The workbench shows the model Export saves
// (common.finishedModel; the same viewer and navigation as 3D and Projection) with the Move / Rotate handles that put
// it there (placebar.js: W, E, Ctrl+Z). Nothing is saved here: the call to action, "Export all", goes on to Export,
// which saves every prop. The stage may be skipped (the header's "Skip"): a model then stands where it was made.

import { h } from '../dom.js';
import { getProp } from '../store.js';
import { savePlacement } from '../actions.js';
import {
  afterMove, boxFile, boxHeading, discordCorner, donateCorner, emptyState, fadeIn, finishedModel, focusBox, thumbUrl,
} from './common.js';
import { DEFAULT_VIEW, modelPane } from './preview.js';

const PLACING = 'A model is made centred on its middle. Move or turn it with the handles on the left of the view (W, E), '
  + 'or stand it on the floor with one press: the grid is the floor of the saved files, its centre their origin. '
  + 'Ctrl+Z takes a change back. Every file saved from then on holds the model there: “Export all” below saves them.';

let host = null;
let ctx = null;
let view = null;         // the prop view on screen: {key, el, update(prop), destroy()}
let shownId = null;      // the prop shown last, kept while nobody picks another
let lastView = DEFAULT_VIEW;   // the map view picked last, kept from prop to prop

function buildProp(prop) {
  const pane = modelPane({
    discord: true,
    onView: (mode) => { lastView = mode; },
    // Two lights shining down at it from above, holding still: the artist stands it on the floor here, and lights
    // that go round it would move its shadows under it.
    groundLights: true,
    // Where the prop stands in its saved files, the Move handles up from the start: this is the page for it.
    placing: {
      stage: 'pivots', id: prop.id, start: 'move', get: () => getProp(prop.id)?.placement || null,
      set: (placement) => savePlacement(prop.id, placement),
    },
  });
  const heading = boxHeading();
  const side = h('div', { class: 'sv-side' },
    h('div', { class: 'sv-side-scroll' }, heading, h('p', { class: 'hint sv-place-hint' }, PLACING)));
  const el = h('div', { class: 'sv sv-pivots' }, h('div', { class: 'sv-media' }, pane.el), side);

  let shown = null;
  const update = (p) => {
    heading.set(p, '', thumbUrl(p, 'projection') || thumbUrl(p, 'mesh')
      || (p.images?.chosen ? thumbUrl(p, 'images') || boxFile(p, p.images.chosen, 'images') : null));
    const model = finishedModel(p);
    const key = model ? model.url : 'none';
    if (key === shown) return;
    shown = key;
    if (!model) {
      pane.message(emptyState('cube', 'No 3D model yet', 'This prop becomes 3D in the 3D stage first.'));
      return;
    }
    pane.show(model.url, model.kind, { view: lastView, ...afterMove(ctx, model.snapshot) });
  };
  return { key: prop.id, el, update, destroy: () => pane.destroy() };
}

function buildEmpty() {
  const el = h('div', { class: 'sv sv-pivots sv-single' },
    h('div', { class: 'sv-stagebox' }, emptyState('cube', 'Nothing to place yet', 'Make some 3D models in the 3D stage first.'),
      donateCorner(), discordCorner()));
  return { key: 'empty', el, update() {}, destroy() {} };
}

function render() {
  if (!host) return;
  const { box: prop } = focusBox(ctx, 'pivots', { previousId: shownId });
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
  id: 'pivots',
  title: 'All Pivots',
  // The call to action that leads here queues nothing: placing is the artist's, prop by prop.
  enter: {
    label: 'All Pivots',
    hover: 'Goes on to All Pivots, where you stand each model on the floor, or move and turn it, as its saved files will '
      + 'have it. Nothing is saved there yet.',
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

  // No marks on the tiles here: nothing is made in this stage.
  status: () => null,

  /** The prop the workbench shows. */
  shownId: () => shownId,

  /** Nothing is held back here: every prop may be saved as it stands. */
  ctaEnabled: () => ({ enabled: true }),
};
