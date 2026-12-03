// The Smooth and Sharpen brushes on the model in the 3D viewer (stages/sculptbar.js is their toolbar; sculpt.js moves
// the vertices). Loaded when a brush is first taken up.
//
// A press on the model begins a stroke: the surface under the pointer is found with the model's ray tree, and dabs
// are laid along the pointer's path, a share of the brush's radius apart, each a sphere round the point under the
// pointer whose radius is the brush's size at that depth. The camera holds still for a stroke. What a stroke moved
// goes to the graphics card after each pointer event (the changed stretch of the position and normal arrays only),
// and into the model's undo list when it ends.
//
// A model is sculpted in its own arrays: every view of it (lit, clay, wireframe, another stage's pane) shows the
// same shape at once, and a session's shape() is what is saved into its file.

import { lineOfSight } from './paint3d.js';
import { SculptMesh } from './sculpt.js';
import { undoStamp } from './undo.js';

const SPACING = 0.25;        // dabs along a stroke: this share of the brush's radius apart (on the screen)
const KEPT = 40;             // strokes a model can take back, ...
const KEPT_BYTES = 96e6;     // ... as far as their before-and-after places fit in this (28 bytes a moved vertex)
const EVENT_MS = 24;         // a pointer event lays dabs this long; what is left of its path is skipped

/** The one mesh of a model the brushes can move ({mesh}), or why not ({why}). */
export function sculptable(views) {
  const meshes = views?.meshes || [];
  if (!meshes.length) return { why: 'No model is shown.' };
  if (meshes.length > 1) return { why: 'This model is made of several parts; the brushes work on a model in one piece.' };
  const { mesh } = meshes[0];
  const position = mesh.geometry?.attributes?.position;
  const normal = mesh.geometry?.attributes?.normal;
  const plain = (a) => a?.isBufferAttribute && !a.isInterleavedBufferAttribute && a.array instanceof Float32Array && a.itemSize === 3;
  if (!plain(position) || (normal && !plain(normal))) {
    return { why: 'This model keeps its vertices in a way the brushes cannot move.' };
  }
  return { mesh };
}

/** One model's sculpting: its vertices (SculptMesh over the geometry's own arrays), its strokes to take back. */
class Session {
  constructor(mesh) {
    this.mesh = mesh;
    const g = mesh.geometry;
    this.position = g.attributes.position;
    this.normal = g.attributes.normal || null;
    this.sculpt = new SculptMesh(this.position.array, g.index?.array || null, this.normal?.array || null);
    this.undone = [];        // strokes: {ids, before, after, stamp}
    this.redone = [];
    this.version = 0;        // grows with every change of the shape; `saved`: the one its file holds
    this.saved = 0;
    this.dead = false;       // the file went back to the shape it was made with: this one is never saved again
  }

  /** What moved since the last call goes to the graphics card; the model's bounds follow when `whole`. */
  upload(whole = false) {
    const range = this.sculpt.sync();
    if (range) {
      for (const attribute of [this.position, this.normal]) {
        if (!attribute) continue;
        for (const [first, last] of range.ranges) attribute.addUpdateRange(first * 3, (last - first + 1) * 3);
        attribute.needsUpdate = true;
      }
    }
    if (whole) {
      this.mesh.geometry.computeBoundingBox();
      this.mesh.geometry.computeBoundingSphere();
    }
    return !!range;
  }

  /** The newest stroke's stamp (undo.js), or 0. */
  newest() {
    return this.undone.at(-1)?.stamp || 0;
  }

  record(step) {
    this.undone.push({ ...step, stamp: undoStamp() });
    const bytes = (list) => list.reduce((n, s) => n + s.ids.byteLength + s.before.byteLength + s.after.byteLength, 0);
    while (this.undone.length > 1 && (this.undone.length > KEPT || bytes(this.undone) > KEPT_BYTES)) this.undone.shift();
    this.redone.length = 0;
    this.version++;
  }

  /** Takes the newest stroke back ('undo') or brings the last one taken back again ('redo') -> whether it did. */
  step(which) {
    const [from, to, places] = which === 'undo' ? [this.undone, this.redone, 'before'] : [this.redone, this.undone, 'after'];
    const step = from.pop();
    if (!step) return false;
    this.sculpt.restore(step, places);
    to.push(which === 'undo' ? step : { ...step, stamp: undoStamp() });
    this.upload(true);
    this.version++;
    return true;
  }

  /** The shape as its file takes it: {vertices, data: the positions, then the normals (Float32, a copy)}. */
  shape() {
    const vertices = this.position.count;
    const data = new Float32Array(vertices * 6);
    data.set(this.position.array.subarray(0, vertices * 3));
    if (this.normal) data.set(this.normal.array.subarray(0, vertices * 3), vertices * 3);
    return { vertices, data };
  }
}

/**
 * The brushes on `viewer`. ui: {tool() -> 'smooth' | 'sharpen' | null, size() (the brush's diameter, CSS pixels),
 * strength() (0..1), busy() (no stroke may begin), strokeStart(), strokeEnd(), changed()}.
 */
export function createSculptor(viewer, ui) {
  const canvas = viewer.renderer.domElement;
  let stroke = null;      // {id, session, tool, last: {x, y} (client px), toLocal: world -> the mesh's own space}
  let why = '';

  function session(make = true) {
    const pivot = viewer.current;
    if (!pivot) {
      why = 'No model is shown.';
      return null;
    }
    if (pivot.userData.sculpt) return pivot.userData.sculpt;
    const found = sculptable(pivot.userData.views);
    why = found.why || '';
    if (!found.mesh || !make) return null;
    pivot.userData.sculpt = new Session(found.mesh);
    return pivot.userData.sculpt;
  }

  /** The surface under a client point, in the mesh's own space, and the brush's radius there: {point, radius} or null. */
  function under(s, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const ndc = (x, y) => [((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1];
    const ray = (x, y) => {
      const { origin, direction } = lineOfSight(viewer.camera, ...ndc(x, y));
      return [origin.applyMatrix4(stroke.toLocal), direction.transformDirection(stroke.toLocal)];
    };
    const [o, d] = ray(clientX, clientY);
    const hit = s.sculpt.raycast([o.x, o.y, o.z], [d.x, d.y, d.z]);
    if (!hit) return null;
    // The brush's edge at the surface's depth: the line of sight half a brush to the side, as far along (both
    // directions are one unit long in the mesh's space).
    const [o2, d2] = ray(clientX + ui.size() / 2, clientY);
    const t = hit.distance;
    const [x, y, z] = hit.point;
    return { point: hit.point, radius: Math.hypot(o2.x + d2.x * t - x, o2.y + d2.y * t - y, o2.z + d2.z * t - z) };
  }

  function dab(clientX, clientY) {
    const at = under(stroke.session, clientX, clientY);
    if (!at || !(at.radius > 0)) return;
    stroke.session.sculpt[stroke.tool](at.point, at.radius, ui.strength());
  }

  /** Dabs from the stroke's last point to (clientX, clientY), SPACING of the brush's radius apart. */
  function dabsTo(clientX, clientY) {
    const step = Math.max(1, (ui.size() / 2) * SPACING);
    const { x, y } = stroke.last;
    const far = Math.hypot(clientX - x, clientY - y);
    const count = Math.floor(far / step);
    for (let i = 1; i <= count; i++) dab(x + ((clientX - x) * i * step) / far, y + ((clientY - y) * i * step) / far);
    if (count) stroke.last = { x: x + ((clientX - x) * count * step) / far, y: y + ((clientY - y) * count * step) / far };
  }

  function begin(e) {
    const s = session();
    if (!s) return false;
    // The camera holds still for the stroke: what is left of an orbit's glide goes.
    viewer.controls._sphericalDelta?.set(0, 0, 0);
    viewer.controls._panOffset?.set(0, 0, 0);
    viewer.controls.update();
    viewer.camera.updateMatrixWorld();
    s.mesh.updateWorldMatrix(true, false);
    const toLocal = s.mesh.matrixWorld.clone().invert();
    stroke = { id: e.pointerId, session: s, tool: ui.tool(), last: { x: e.clientX, y: e.clientY }, toLocal };
    ui.strokeStart();
    s.sculpt.beginStroke();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    dab(e.clientX, e.clientY);
    if (s.upload()) viewer.redraw();
    return true;
  }

  function move(e) {
    if (!stroke || e.pointerId !== stroke.id) return;
    // The button is up and no "pointerup" said so (let go outside the window, or with another button held).
    if (e.buttons !== undefined && !(e.buttons & 1)) {
      finish(e);
      return;
    }
    const events = e.getCoalescedEvents?.() || [];
    const began = performance.now();
    for (const one of events.length ? events : [e]) {
      // A large brush on a dense model cannot lay every dab of a fast flick in time: the stroke goes on from
      // where the pointer is, rather than fall behind it.
      if (performance.now() - began > EVENT_MS) {
        stroke.last = { x: e.clientX, y: e.clientY };
        dab(e.clientX, e.clientY);
        break;
      }
      dabsTo(one.clientX, one.clientY);
    }
    if (stroke.session.upload()) viewer.redraw();
  }

  function finish(e) {
    if (!stroke || (e && e.pointerId !== stroke.id)) return;
    const done = stroke;
    stroke = null;
    const step = done.session.sculpt.endStroke();
    done.session.upload(true);
    viewer.redraw();
    ui.strokeEnd();
    if (!step) return;
    done.session.record(step);
    ui.changed();
  }

  // Wheel zoom would move the camera under a stroke.
  const onWheel = (e) => {
    if (!stroke) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('lostpointercapture', finish);
  document.addEventListener('wheel', onWheel, { capture: true, passive: false });

  viewer.paintHook = {
    /** A press on the viewer: true when a brush takes it (the viewer's navigation then never sees it). */
    down(e) {
      if (stroke) return true;
      // Alt, Ctrl and Shift + drag, and the other buttons, move the camera as everywhere in the viewer.
      if (!ui.tool() || ui.busy() || e.pointerType === 'touch' || e.button !== 0) return false;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
      return begin(e);
    },
  };

  return {
    /** Why the model on screen cannot be sculpted ('' when it can). */
    get why() { session(false); return why; },
    session: (make = true) => session(make),
    sculpting: () => !!stroke,
    cancel: () => finish(null),
    detach() {
      finish(null);
      if (viewer.paintHook) viewer.paintHook = null;
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', finish);
      canvas.removeEventListener('pointercancel', finish);
      canvas.removeEventListener('lostpointercapture', finish);
      document.removeEventListener('wheel', onWheel, { capture: true });
    },
  };
}
