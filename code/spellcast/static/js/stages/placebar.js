// The Move / Rotate handles of a model pane, on the Retopo and All Pivots pages: where the prop stands in the files of
// the export folder. A model is made centred on its middle, so a character dropped into a game engine sinks half
// into the floor; here the artist moves and turns it over a grid that is the files' floor (its centre their origin),
// or stands it there with one press. The hub keeps the placement on the prop and every saved file holds it in its
// vertices (exports.py); the bake, the paintings and the other pages' views are of the model as it was made.
// W and E take up the Move and Rotate handles; Ctrl+Z / Ctrl+Y take a placement back and bring it back.

import { h, isTextField } from '../dom.js';
import { icon } from '../icons.js';
import { dialogOpen } from '../ui.js';
import { isNewest, undoList, undoStamp } from '../undo.js';
import { undoKey } from './strokes.js';

const GRID = 'The grid is the floor of the saved files, its centre their origin.';
const TOOLS = [
  { mode: 'move', icon: 'move', label: 'Move', key: 'w',
    title: `Move the model in its saved files (W): drag an arrow, or a square between two. ${GRID} Ctrl+Z: undo.` },
  { mode: 'turn', icon: 'turn', label: 'Rotate', key: 'e',
    title: `Turn the model in its saved files (E): drag a ring. ${GRID} Ctrl+Z: undo.` },
];
const FLOOR = 'Stand it on the floor: the origin of the saved files goes under the middle of the model, so it stands '
  + 'on the ground when dropped into a game engine.';
const BACK = 'Back as it was made: centred on its middle, not turned.';
const TINY = 1e-6;

// The handles the artist left up on each page, kept until the page closes (as the Wireframe toggle is).
const chosen = {};

// Each prop's placements on each page, to take back (Ctrl+Z) and bring back (Ctrl+Y) until the page closes:
// "<stage> <prop id>" -> {undone: [{before, after, stamp}], redone: [...]}.
const moves = new Map();
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A placement that moves and turns nothing is none: null. */
export function placementOrNone(placement) {
  if (!placement) return null;
  const { move, turn } = placement;
  const still = move.every((n) => Math.abs(n) < TINY) && turn.slice(0, 3).every((n) => Math.abs(n) < TINY);
  return still ? null : placement;
}

/**
 * The bar of a model pane: [Move] [Rotate] [On the floor] [Back]. stage: the page (its handles are remembered);
 * id: the prop; get(): its placement, or null; set(placement | null): the artist placed it; start: the handles up
 * when the page is first seen ('move' on All Pivots, none on Retopo, where the topology is what is looked at).
 * -> {el, bind(viewer) once a model shows in it, unbind()}.
 */
export function placeBar({ stage, id, get, set, start = null }) {
  let viewer = null;
  let stopList = null;
  const mode = () => (stage in chosen ? chosen[stage] : start);
  const key = `${stage} ${id}`;
  const history = () => moves.get(key) || moves.set(key, { undone: [], redone: [] }).get(key);
  const placed = (placement) => {
    if (!placement) return;
    const before = placementOrNone(get());
    const after = placementOrNone(placement);
    set(after);
    if (!same(before, after)) {
      const { undone, redone } = history();
      undone.push({ before, after, stamp: undoStamp() });
      redone.length = 0;
    }
    sync();
  };

  /**
   * Ctrl+Z: the newest placement on the page taken back; Ctrl+Y: the last one taken back brought back. A prop placed
   * elsewhere since (the other page) has a history that no longer fits it: it is let go.
   */
  function step(which) {
    const { undone, redone } = history();
    const [from, to, there, back] = which === 'undo' ? [undone, redone, 'after', 'before'] : [redone, undone, 'before', 'after'];
    const move = from.at(-1);
    if (!move || (which === 'undo' && !isNewest(move.stamp))) return false;
    if (!same(placementOrNone(get()), move[there])) {
      moves.delete(key);
      return false;
    }
    from.pop();
    to.push(which === 'undo' ? move : { ...move, stamp: undoStamp() });
    viewer.placeAt(move[back]);
    set(move[back]);
    sync();
    return true;
  }

  function onKey(e) {
    if (!viewer || e.repeat || dialogOpen() || isTextField()) return;
    const which = undoKey(e);
    const tool = !which && !e.ctrlKey && !e.metaKey && !e.altKey && TOOLS.find((t) => t.key === String(e.key).toLowerCase());
    if (tool) pick(tool.mode);
    if (!(tool || (which && step(which)))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  const tools = TOOLS.map((tool) => {
    const button = h('button', {
      type: 'button', class: 'icon-btn glass', title: tool.title, 'aria-label': tool.label, 'aria-pressed': 'false',
      onclick: () => pick(mode() === tool.mode ? null : tool.mode),
    }, icon(tool.icon));
    button.dataset.mode = tool.mode;
    return button;
  });
  const floor = h('button', {
    type: 'button', class: 'icon-btn glass', title: FLOOR, 'aria-label': 'Stand it on the floor',
    onclick: async () => {
      if (!viewer) return;
      if (!mode()) await pick('move');     // the floor it stands on shows with the handles
      placed(viewer?.placeOnFloor());
    },
  }, icon('floor'));
  const back = h('button', {
    type: 'button', class: 'icon-btn glass', title: BACK, 'aria-label': 'Back as it was made',
    onclick: () => placed(viewer?.placeBack()),
  }, icon('reset'));
  const el = h('div', { class: 'sv-place', role: 'toolbar', 'aria-label': 'Place the model in its saved files', hidden: true },
    tools, h('span', { class: 'sv-place-gap' }), floor, back);

  function sync() {
    for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.mode === mode()));
    back.disabled = !placementOrNone(get());
  }
  function pick(next) {
    chosen[stage] = next;
    sync();
    return viewer?.setGizmo(next, placed);
  }

  return {
    el,
    /** A model shows in `shown` (the pane's viewer): the bar is up, the handles as the artist left them. */
    bind(shown) {
      viewer = shown;
      el.hidden = false;
      sync();
      viewer.setGizmo(mode(), placed);
      if (stopList) return;
      stopList = undoList(() => history().undone.at(-1)?.stamp || 0);
      document.addEventListener('keydown', onKey, true);
    },
    unbind() {
      viewer = null;
      el.hidden = true;
      stopList?.();
      stopList = null;
      document.removeEventListener('keydown', onKey, true);
    },
  };
}
