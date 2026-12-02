// The 3D stage's Smooth and Sharpen brushes (static/js/sculpt.js) on shapes with a known answer (sculpt_shapes.mjs):
// what a dab takes, what each brush does to facets, domes, rounded and sharp edges, a model's inner wall and its UV
// seams, the ray under the pointer, undo; and the saving of a sculpted shape (stages/sculptbar.js createShapeSaver).
//   node --test code/tests/web/sculpt.test.mjs
// (code/tests/test_web.py runs every code/tests/web/*.test.mjs when Node.js is installed)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dome, offBy, random, roof, roundedRoof, sheet, strokeAlong, zigzag } from './sculpt_shapes.mjs';

const { SculptMesh } = await import(new URL('../../spellcast/static/js/sculpt.js', import.meta.url));

const flat = () => 0;
const meshOf = (shape) => new SculptMesh(shape.position, shape.index);

/** Every triangle with three vertices of its own, as a GLB cut along every edge would have them. */
function unshared({ position, index }) {
  const apart = new Float32Array(index.length * 3);
  for (let k = 0; k < index.length; k++) apart.set(position.subarray(index[k] * 3, index[k] * 3 + 3), k * 3);
  return { position: apart, index: null, normal: new Float32Array(apart.length) };
}

/** Two sheets as one model: `a`, and `b` turned to face the other way (an inner wall). */
function twoWalls(a, b) {
  const position = new Float32Array(a.position.length + b.position.length);
  position.set(a.position);
  position.set(b.position, a.position.length);
  const index = new Uint32Array(a.index.length + b.index.length);
  index.set(a.index);
  const inner = a.position.length / 3;
  for (let k = 0; k < b.index.length; k += 3) {
    index.set([b.index[k] + inner, b.index[k + 2] + inner, b.index[k + 1] + inner], a.index.length + k);
  }
  return { position, index, inner };
}

/** The nearest front a ray meets, testing every triangle: what the ray tree must agree with. */
function slowCast(m, o, d) {
  const { P, tri } = m;
  let best = Infinity;
  for (let f = 0; f < m.triangles; f++) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (!(det > 1e-20)) continue;
    const s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]];
    const u = s[0] * p[0] + s[1] * p[1] + s[2] * p[2];
    if (u < 0 || u > det) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = d[0] * q[0] + d[1] * q[1] + d[2] * q[2];
    if (v < 0 || u + v > det) continue;
    const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
    if (t > 0 && t < best) best = t;
  }
  return best;
}

test('a dab takes every vertex inside its sphere, the middle ones the most', () => {
  const m = meshOf(sheet({ height: flat, cells: 20, jitter: 0 }));
  const size = m.region([0, 0, 0], 0.35);
  let inside = 0;
  for (let u = 0; u < m.count; u++) if (Math.hypot(m.P[u * 3], m.P[u * 3 + 1], m.P[u * 3 + 2]) < 0.35) inside++;
  assert.equal(size, inside);
  assert.ok(size > 30);
  for (let i = 0; i < size; i++) {
    const u = m.ids[i] * 3;
    const share = (1 - (m.P[u] ** 2 + m.P[u + 1] ** 2) / 0.35 ** 2) ** 2;
    assert.ok(Math.abs(m.weight[i] - share) < 1e-6);
  }
  assert.equal(m.region([5, 5, 5], 0.35), 0);
});

test('the ray under the pointer meets the front of the surface, and only its front', () => {
  const m = meshOf(sheet({ height: dome(1.5) }));
  const hit = m.raycast([0.2, -0.3, 4], [0, 0, -2]);
  assert.ok(hit);
  assert.ok(Math.abs(hit.point[2] - dome(1.5)(0.2, -0.3)) < 2e-3);
  assert.ok(Math.abs(hit.distance - (4 - hit.point[2]) / 2) < 1e-9);       // in the direction's own lengths
  assert.equal(m.raycast([0.2, -0.3, -4], [0, 0, 1]), null);                // from behind
  assert.equal(m.raycast([3, 3, 4], [0, 0, -1]), null);                     // beside the model
});

test('the ray tree follows the vertices the brushes move', () => {
  const shape = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.04)(x);
  const m = meshOf(sheet({ height: shape }));
  strokeAlong(m, 'smooth', { from: [-0.5, 0], to: [0.5, 0], on: shape, radius: 0.4, times: 2 });
  strokeAlong(m, 'sharpen', { from: [0, -0.5], to: [0, 0.5], on: shape, radius: 0.3 });
  const rnd = random(9);
  let hits = 0;
  for (let i = 0; i < 300; i++) {
    const o = [rnd() * 2 - 1, rnd() * 2 - 1, 2 + rnd()];
    const d = [rnd() * 0.6 - 0.3 - o[0] * 0.5, rnd() * 0.6 - 0.3 - o[1] * 0.5, -1];
    const want = slowCast(m, o, d);
    const got = m.raycast(o, d);
    assert.equal(got ? got.distance : Infinity, want);
    if (got) hits++;
  }
  assert.ok(hits > 200);
});

test('Smooth rounds facets off and keeps the dome they lie on', () => {
  const shape = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.02)(x);
  const level = (x, y) => dome(1.5)(x, y) + 0.01;                // the dome through the facets' middle height
  const m = meshOf(sheet({ height: shape }));
  const start = m.P.slice();
  const middle = (x, y) => Math.hypot(x, y) < 0.2;
  const before = offBy(m, level, middle);
  assert.ok(before.mean > 4e-3);
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: shape, radius: 0.4, times: 3 });
  const after = offBy(m, level, middle);
  assert.ok(after.mean < before.mean * 0.5, `the facets: ${before.mean} -> ${after.mean}`);
  assert.ok(Math.abs(after.signed) < 2.5e-3, `the dome's level moved by ${after.signed}`);
  // outside the brush nothing moved
  for (let u = 0; u < m.count; u++) {
    if (Math.abs(start[u * 3 + 1]) < 0.45 && Math.abs(start[u * 3]) < 0.75) continue;
    assert.deepEqual(m.P.subarray(u * 3, u * 3 + 3), start.subarray(u * 3, u * 3 + 3));
  }
});

test('Smooth on a plain dome leaves it where it is (smoothing alone would sink it)', () => {
  const m = meshOf(sheet({ height: dome(1.45) }));
  const moved = strokeAlong(m, 'smooth', { from: [-0.2, 0], to: [0.2, 0], on: dome(1.45), radius: 0.3, times: 4 });
  assert.ok(moved > 1000);
  assert.ok(offBy(m, dome(1.45), (x, y) => Math.hypot(x, y) < 0.2).worst < 5e-3);
});

test('a weaker Smooth does less, and none at all does nothing', () => {
  const shape = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.02)(x);
  const level = (x, y) => dome(1.5)(x, y) + 0.01;
  const left = (strength) => {
    const m = meshOf(sheet({ height: shape }));
    const moved = strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: shape, radius: 0.4, strength, times: 2 });
    return [offBy(m, level, (x, y) => Math.hypot(x, y) < 0.2).mean, moved];
  };
  const [strong] = left(1);
  const [weak] = left(0.2);
  const [none, moved] = left(0);
  assert.ok(strong < weak && weak < none, `${strong} < ${weak} < ${none}`);
  assert.equal(moved, 0);
});

test('a model\'s inner wall moves with its surface: the surface never sinks through it', () => {
  const outer = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.03)(x);
  const gap = 0.004;
  const walls = twoWalls(sheet({ height: outer, seed: 2 }), sheet({ height: (x, y) => outer(x, y) - gap, seed: 2 }));
  const start = walls.position.slice();
  const m = new SculptMesh(walls.position, walls.index);
  strokeAlong(m, 'smooth', { from: [-0.4, 0], to: [0.4, 0], on: outer, radius: 0.35, times: 3 });
  m.sync();
  let least = Infinity;
  let moved = 0;
  for (let v = 0; v < walls.inner; v++) {                       // the two sheets have the same vertices, in order
    least = Math.min(least, walls.position[v * 3 + 2] - walls.position[(v + walls.inner) * 3 + 2]);
    if (Math.abs(walls.position[v * 3 + 2] - start[v * 3 + 2]) > gap) moved++;
  }
  assert.ok(moved > 50, `${moved} vertices of the surface moved further than the wall lies under it`);
  assert.ok(least > gap * 0.5, `the walls came as close as ${least}`);
});

test('Sharpen makes a rounded edge crisp and leaves its flat sides flat', () => {
  for (const [slope, round, times, share] of [[1, 0.1, 1, 0.4], [0.5, 0.2, 4, 0.25], [2, 0.08, 1, 0.5]]) {
    const rounded = roundedRoof(slope, round);
    const reach = (round * slope) / Math.hypot(1, slope);
    const m = meshOf(sheet({ height: rounded }));
    const ridge = (x, y) => Math.abs(x) < reach && Math.abs(y) < 0.5;
    const sides = (x, y) => Math.abs(x) > reach && Math.abs(x) < 0.35 && Math.abs(y) < 0.5;
    const before = offBy(m, roof(slope), ridge).mean;
    strokeAlong(m, 'sharpen', { from: [0, -0.7], to: [0, 0.7], on: rounded, radius: 0.35, times });
    const after = offBy(m, roof(slope), ridge).mean;
    assert.ok(after < before * share, `slope ${slope}: the ridge was ${before} off the sharp roof, now ${after}`);
    assert.ok(offBy(m, roof(slope), sides).mean < 1e-3);
  }
});

test('Sharpen finds no edge on a dome or a flat, and moves nothing there', () => {
  for (const height of [dome(1.5), dome(1.45), flat]) {
    const m = meshOf(sheet({ height }));
    assert.equal(strokeAlong(m, 'sharpen', { from: [0, -0.5], to: [0, 0.5], on: height, radius: 0.3, times: 3 }), 0);
    assert.equal(m.sync(), null);
  }
});

test('Sharpen keeps an edge that is sharp already on its two sides', () => {
  const m = meshOf(sheet({ height: roof(1) }));
  strokeAlong(m, 'sharpen', { from: [0, -0.5], to: [0, 0.5], on: roof(1), radius: 0.3, times: 3 });
  assert.ok(offBy(m, roof(1)).worst < 4e-3);
});

test('a vertex repeated on every seam stays one vertex: no seam opens', () => {
  const shape = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.02)(x);
  const whole = sheet({ height: shape, cells: 24 });
  const cut = unshared(whole);
  const start = whole.position.slice();
  const a = meshOf(whole);
  const b = new SculptMesh(cut.position, cut.index, cut.normal);
  assert.equal(b.count, a.count);                               // welded: as many vertices as the sheet has
  for (const m of [a, b]) strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: shape, radius: 0.4 });
  const range = b.sync();
  assert.ok(range && range.first >= 0 && range.last < cut.position.length / 3 && range.first < range.last);
  a.sync();
  // every copy is where the shared vertex of the uncut sheet went, with one normal for all its copies
  let moved = 0;
  for (let k = 0; k < whole.index.length; k++) {
    const v = whole.index[k] * 3;
    // (to a rounding: the two meshes add their neighbours up in another order)
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(cut.position[k * 3 + c] - whole.position[v + c]) < 1e-5);
    const first = b.copies.list[b.copies.start[b.uniqueOf[k]]] * 3;
    for (let c = 0; c < 3; c++) assert.equal(cut.position[k * 3 + c], cut.position[first + c]);
    if (whole.position[v + 2] === start[v + 2]) continue;
    moved++;
    const u = b.uniqueOf[k] * 3;
    for (let c = 0; c < 3; c++) assert.equal(cut.normal[k * 3 + c], b.N[u + c]);
    assert.ok(Math.abs(Math.hypot(cut.normal[k * 3], cut.normal[k * 3 + 1], cut.normal[k * 3 + 2]) - 1) < 1e-5);
  }
  assert.ok(moved > 500);
});

test('a stroke is taken back and brought back exactly', () => {
  const shape = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.02)(x);
  const s = sheet({ height: shape });
  const start = s.position.slice();
  const m = meshOf(s);
  m.beginStroke();
  assert.equal(m.endStroke(), null);                            // a stroke that met nothing
  m.beginStroke();
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: shape, radius: 0.3 });
  strokeAlong(m, 'sharpen', { from: [0, -0.3], to: [0, 0.3], on: shape, radius: 0.3 });
  const step = m.endStroke();
  m.sync();
  const done = s.position.slice();
  assert.ok(step.ids.length > 300 && step.before.length === step.ids.length * 3);
  assert.notDeepEqual(done, start);
  m.restore(step, 'before');
  m.sync();
  assert.deepEqual(s.position, start);
  m.restore(step, 'after');
  m.sync();
  assert.deepEqual(s.position, done);
  // the ray tree went back and forth with them
  assert.equal(m.raycast([0.1, 0.05, 3], [0, 0, -1]).distance, slowCast(m, [0.1, 0.05, 3], [0, 0, -1]));
});

// ---- saving (stages/sculptbar.js) -------------------------------------------------------------------------

globalThis.addEventListener ??= () => {};
globalThis.Node ??= class {};
globalThis.document ??= {
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, activeElement: null,
  createElement: () => ({ style: { setProperty() {} }, append() {}, setAttribute() {}, addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } }),
};
const { createShapeSaver, sculptingNow, HINTS } = await import(new URL('../../spellcast/static/js/stages/sculptbar.js', import.meta.url));
const { ApiError } = await import(new URL('../../spellcast/static/js/api.js', import.meta.url));

test('a shape is saved once it is quiet, the newest one, one save at a time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = { version: 0, saved: 0, shape() { return { vertices: 3, data: new Float32Array(18), version: this.version }; } };
  const sent = [];
  let release = null;
  const put = (binding, shape) => new Promise((resolve) => {
    sent.push([binding.glb, shape.version]);
    release = () => resolve(null);
  });
  const saver = createShapeSaver({ project: 'Demo', propId: 'p_1', glb: 'mesh/mesh.glb', session, put });
  let told = 0;
  saver.done = () => { told++; };
  saver.schedule();                                              // nothing changed: nothing waits
  assert.equal(sculptingNow(), false);
  session.version = 1;
  saver.schedule();
  session.version = 2;
  saver.schedule();
  assert.equal(sculptingNow(), true);
  t.mock.timers.tick(1499);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, [['mesh/mesh.glb', 2]]);
  session.version = 3;                                           // a stroke while the save is under way
  const flushed = saver.flush();
  assert.equal(sent.length, 1);                                  // ... waits for it
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent.at(-1), ['mesh/mesh.glb', 3]);
  release();
  await flushed;
  assert.equal(session.saved, 3);
  assert.equal(sculptingNow(), false);
  assert.equal(told, 1);
});

test('a model made again meanwhile is given up, said once', async () => {
  const session = { version: 1, saved: 0, shape: () => ({ vertices: 3, data: new Float32Array(18) }) };
  let asked = 0;
  const said = [];
  const saver = createShapeSaver({
    project: 'Demo', propId: 'p_1', glb: 'mesh/mesh.glb', session, say: (words) => said.push(words),
    put: async () => { asked++; throw new ApiError(409, 'made again'); },
  });
  const quiet = console.warn;
  console.warn = () => {};
  try {
    await saver.flush();
    session.version = 2;
    await saver.flush();
  } finally {
    console.warn = quiet;
  }
  assert.equal(asked, 1);
  assert.deepEqual(said, ['made again']);
  assert.equal(sculptingNow(), false);
});

test('each brush says how it is used', () => {
  assert.match(HINTS.smooth[0], /^Smooth: .*facets/);
  assert.match(HINTS.sharpen[0], /^Sharpen: .*edge/);
  assert.equal(HINTS.smooth[1], HINTS.sharpen[1]);
});
