// The 3D stage's Smooth and Sharpen brushes (static/js/sculpt.js) on shapes with a known answer (sculpt_shapes.mjs):
// what a dab takes, what each brush does to facets, domes, rounded and sharp edges, a model's inner wall and its UV
// seams, the ray under the pointer, undo; and the saving of a sculpted shape (stages/sculptbar.js createShapeSaver).
//   node --test code/tests/web/sculpt.test.mjs
// (code/tests/test_web.py runs every code/tests/web/*.test.mjs when Node.js is installed)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creaseLine, wander } from './sculpt_crease.mjs';
import {
  arcStations, curvedEdge, dome, offBy, random, rippleOn, rod, roof, roundedRoof, sheet, strokeAlong, strokeOnArc, zigzag,
} from './sculpt_shapes.mjs';

const { SculptMesh } = await import(new URL('../../spellcast/static/js/sculpt.js', import.meta.url));
const { sharpenDab } = await import(new URL('../../spellcast/static/js/sharpen.js', import.meta.url));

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

/** Every box of the mesh's ray tree as fitting it anew from the vertices gives it. */
function boxesAnew(m) {
  const tree = m.tree;
  const kept = tree.box.slice();
  for (let leaf = 0; leaf < tree.leaves; leaf++) tree.fitLeaf(leaf);
  for (let node = tree.leaves - 2; node >= 0; node--) tree.fitNode(node);
  const anew = tree.box.slice();
  tree.box.set(kept);
  return anew;
}

const facets = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.02)(x);
const inMiddle = (x, y) => Math.hypot(x, y) < 0.2;

test('Smooth rounds facets off and keeps the dome they lie on', () => {
  const m = meshOf(sheet({ height: facets }));
  const start = m.P.slice();
  const before = rippleOn(m, dome(1.5), inMiddle);
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.4, strength: 0, times: 3 });
  const after = rippleOn(m, dome(1.5), inMiddle);
  assert.ok(after.ripple < before.ripple * 0.6, `the facets: ${before.ripple} -> ${after.ripple}`);
  // the dome under the brush is 0.053 high: its level stays within a tenth of that
  assert.ok(Math.abs(after.level - before.level) < 5e-3, `the dome's level moved by ${after.level - before.level}`);
  // outside the brush nothing moved
  for (let u = 0; u < m.count; u++) {
    if (Math.abs(start[u * 3 + 1]) < 0.45 && Math.abs(start[u * 3]) < 0.75) continue;
    assert.deepEqual(m.P.subarray(u * 3, u * 3 + 3), start.subarray(u * 3, u * 3 + 3));
  }
});

test('Smooth on a plain dome leaves it where it is (smoothing alone would sink it)', () => {
  const m = meshOf(sheet({ height: dome(1.45) }));
  const moved = strokeAlong(m, 'smooth', { from: [-0.2, 0], to: [0.2, 0], on: dome(1.45), radius: 0.3, strength: 0, times: 4 });
  assert.ok(moved > 1000);
  assert.ok(offBy(m, dome(1.45), inMiddle).worst < 4e-3);       // (the dome is 0.031 high under the brush)
});

test('a stronger Smooth does more, and the least strength is no small thing', () => {
  const after = (strength) => {
    const m = meshOf(sheet({ height: facets }));
    const start = m.P.slice();
    strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.4, strength });
    let moved = 0;
    for (let k = 0; k < start.length; k++) moved += Math.abs(m.P[k] - start[k]);
    return [rippleOn(m, dome(1.5), inMiddle).ripple, moved];
  };
  const [least, leastMoved] = after(0);
  const [half, halfMoved] = after(0.5);
  const [, mostMoved] = after(1);
  const untouched = rippleOn(meshOf(sheet({ height: facets })), dome(1.5), inMiddle).ripple;
  assert.ok(least < untouched * 0.8, `one stroke at the least strength: ${untouched} -> ${least}`);
  assert.ok(half < least * 0.9, `${half} < ${least}`);
  assert.ok(leastMoved * 1.1 < halfMoved && halfMoved * 1.1 < mostMoved, `${leastMoved} < ${halfMoved} < ${mostMoved}`);
});

test('gone over again and again, Smooth never raises a horn: a rod stays a rod', () => {
  const tube = rod({ radius: 0.06 });
  const m = meshOf(tube);
  for (let scrub = 0; scrub < 20; scrub++) {
    for (let y = -0.3; y <= 0.3; y += 0.025) m.smooth([0.06, y, 0], 0.1, 1);
  }
  let furthest = 0;
  for (let u = 0; u < m.count; u++) furthest = Math.max(furthest, Math.hypot(m.P[u * 3], m.P[u * 3 + 2]));
  assert.ok(furthest < 0.06 * 1.06, `a vertex ended ${furthest / 0.06} radii from the rod's axis`);
  // what a dab worked with is left empty for the next (outside a dab its neighbours count as still)
  for (const terms of [m.termA, m.termB, m.termC]) assert.ok(terms.every((v) => v === 0));
});

test('a Smooth dab only evens out: the edges under it never get longer', () => {
  const bumpy = (x, y) => dome(1.5)(x, y) + zigzag(0.25, 0.04)(x) + zigzag(0.13, 0.02)(y);
  const m = meshOf(sheet({ height: bumpy }));
  const rnd = random(4);
  const edges = (ids) => {
    let sum = 0;
    for (const u of ids) {
      for (let k = m.near.start[u]; k < m.near.start[u + 1]; k++) {
        const w = m.near.list[k] * 3;
        sum += (m.P[w] - m.P[u * 3]) ** 2 + (m.P[w + 1] - m.P[u * 3 + 1]) ** 2 + (m.P[w + 2] - m.P[u * 3 + 2]) ** 2;
      }
    }
    return sum;
  };
  for (let dab = 0; dab < 60; dab++) {
    const [x, y] = [rnd() * 1.2 - 0.6, rnd() * 1.2 - 0.6];
    const at = [x, y, bumpy(x, y)];
    const radius = 0.15 + rnd() * 0.3;
    const ids = Array.from(m.ids.subarray(0, m.region(at, radius)));
    const before = edges(ids);
    m.smooth(at, radius, rnd());
    assert.ok(edges(ids) <= before * (1 + 1e-6), `dab ${dab}: ${before} -> ${edges(ids)}`);
  }
});

test('the series a Smooth dab is worked out with is the function it stands for, cut to the work allowed', () => {
  const m = meshOf(sheet({ height: flat, cells: 4 }));
  for (const time of [0.5, 9, 60, 400]) {
    const { terms, c } = m.series(time, 1e9);
    let worst = 0;
    let peak = 0;
    for (let step = 0; step <= 2; step += 0.004) {
      let a = 1, b = 1 - step, sum = c[0] + c[1] * b;
      for (let j = 2; j <= terms; j++) {
        [a, b] = [b, 2 * (1 - step) * b - a];
        sum += c[j] * b;
      }
      const want = step ? (1 - Math.exp(-time * step)) ** 4 / step : 0;
      worst = Math.max(worst, Math.abs(sum - want));
      peak = Math.max(peak, want);
    }
    assert.ok(worst < peak * 0.04, `time ${time}: ${terms} terms, off by ${worst} of ${peak}`);
    assert.ok(terms < 5 * Math.sqrt(time) + 14);                 // a reach of n edges costs about n steps
  }
  assert.ok(m.series(400, 20).terms <= 20);
  assert.ok(m.series(400, 1e9).terms > 60);
});

test('the ray tree is exact after every dab and every undo', () => {
  const m = meshOf(sheet({ height: facets }));
  m.beginStroke();
  strokeAlong(m, 'smooth', { from: [-0.5, 0], to: [0.5, 0], on: facets, radius: 0.4 });
  assert.deepEqual(m.tree.box, boxesAnew(m));
  strokeAlong(m, 'sharpen', { from: [0, -0.5], to: [0, 0.5], on: facets, radius: 0.3 });
  assert.deepEqual(m.tree.box, boxesAnew(m));
  const step = m.endStroke();
  m.restore(step, 'before');
  assert.deepEqual(m.tree.box, boxesAnew(m));
});

test('of surfaces one behind the other, the ray meets the nearest, from either end', () => {
  // three sheets facing up and, just under each, one facing down
  const layers = [0.3, 0.1, -0.2];
  let model = null;
  for (const z of layers) {
    const pair = twoWalls(sheet({ height: () => z }), sheet({ height: () => z - 0.01 }));
    if (!model) {
      model = pair;
      continue;
    }
    const position = new Float32Array(model.position.length + pair.position.length);
    position.set(model.position);
    position.set(pair.position, model.position.length);
    const index = new Uint32Array(model.index.length + pair.index.length);
    index.set(model.index);
    index.set(pair.index.map((v) => v + model.position.length / 3), model.index.length);
    model = { position, index };
  }
  const m = new SculptMesh(model.position, model.index);
  for (const [x, y] of [[0.1, 0.2], [-0.6, 0.3], [0.45, -0.7], [0.02, -0.03]]) {
    assert.ok(Math.abs(m.raycast([x, y, 5], [0, 0, -1]).point[2] - 0.3) < 1e-6);        // from above: the top one's front
    assert.ok(Math.abs(m.raycast([x, y, -5], [0, 0, 1]).point[2] + 0.21) < 1e-6);       // from below: the lowest one's
  }
});

test('a dab of thousands of vertices holds them all', () => {
  const m = meshOf(sheet({ height: dome(1.5), cells: 72 }));
  const size = m.region([0, 0, 0], 0.9);
  let inside = 0;
  for (let u = 0; u < m.count; u++) if (Math.hypot(m.P[u * 3], m.P[u * 3 + 1], m.P[u * 3 + 2]) < 0.9) inside++;
  assert.ok(inside > 2500, `${inside}`);
  assert.equal(size, inside);
  assert.equal(new Set(m.ids.subarray(0, size)).size, size);
  assert.equal(m.smooth([0, 0, 0], 0.9, 0.5), inside);
});

test('after a dab every vertex has the normal its triangles give it, its neighbours too', () => {
  const s = sheet({ height: facets });
  const m = meshOf(s);
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.3 });
  m.sync();
  const anew = new SculptMesh(s.position.slice(), s.index);
  for (let k = 0; k < m.N.length; k++) assert.ok(Math.abs(m.N[k] - anew.N[k]) < 1e-5);
});

test('sync() names every render vertex that changed, in a few runs', () => {
  const cut = unshared(sheet({ height: facets, cells: 96 }));
  const m = new SculptMesh(cut.position, cut.index, cut.normal);
  const was = cut.position.slice();
  m.smooth([0.1, 0.3, facets(0.1, 0.3)], 0.15, 0.5);          // one dab: a short stretch of many rows of triangles
  const { first, last, ranges } = m.sync();
  assert.ok(ranges.length > 1 && ranges.length <= 24, `${ranges.length} runs`);
  let changed = 0;
  for (let v = 0; v < was.length / 3; v++) {
    if (was[v * 3] === cut.position[v * 3] && was[v * 3 + 1] === cut.position[v * 3 + 1] && was[v * 3 + 2] === cut.position[v * 3 + 2]) continue;
    changed++;
    assert.ok(v >= first && v <= last);
    assert.ok(ranges.some(([from, to]) => v >= from && v <= to), `vertex ${v} is in no run`);
  }
  assert.ok(changed > 300, `${changed}`);
  for (const [from, to] of ranges) {
    assert.ok(from >= first && to <= last && from <= to);
    assert.ok(from === first || from % 256 === 0);               // whole blocks, but for the two ends
    assert.ok(to === last || (to + 1) % 256 === 0);
  }
  // far fewer vertices are sent than the one run from the first to the last would send
  assert.ok(ranges.reduce((n, [from, to]) => n + to - from + 1, 0) < (last - first + 1) * 0.8);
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

test('a stroke is taken back and brought back exactly, one stroke at a time', () => {
  const s = sheet({ height: facets });
  const start = s.position.slice();
  const m = meshOf(s);
  m.beginStroke();
  assert.equal(m.endStroke(), null);                            // a stroke that met nothing
  m.beginStroke();
  assert.ok(m.region([0, 0, facets(0, 0)], 0.3) > 0);
  m.remember();
  assert.equal(m.endStroke(), null);                            // ... and one that held vertices and left them be (Sharpen on a finished edge)
  m.beginStroke();
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.3 });
  const first = m.endStroke();
  m.sync();
  const afterFirst = s.position.slice();
  m.beginStroke();
  strokeAlong(m, 'sharpen', { from: [0, -0.3], to: [0, 0.3], on: facets, radius: 0.3 });
  strokeAlong(m, 'smooth', { from: [0.1, -0.3], to: [0.1, 0.3], on: facets, radius: 0.2 });
  const second = m.endStroke();
  m.sync();
  const done = s.position.slice();
  assert.ok(first.ids.length > 300 && first.before.length === first.ids.length * 3 && second.ids.length > 100);
  assert.notDeepEqual(done, afterFirst);
  m.restore(second, 'before');                                  // the second stroke alone
  m.sync();
  assert.deepEqual(s.position, afterFirst);
  m.restore(first, 'before');
  m.sync();
  assert.deepEqual(s.position, start);
  m.restore(first, 'after');
  m.restore(second, 'after');
  m.sync();
  assert.deepEqual(s.position, done);
  assert.equal(m.raycast([0.1, 0.05, 3], [0, 0, -1]).distance, slowCast(m, [0.1, 0.05, 3], [0, 0, -1]));
});

test('Sharpen alone is taken back too', () => {
  const rounded = roundedRoof(1, 0.1);
  const s = sheet({ height: rounded });
  const start = s.position.slice();
  const m = meshOf(s);
  m.beginStroke();
  strokeAlong(m, 'sharpen', { from: [0, -0.5], to: [0, 0.5], on: rounded, radius: 0.35 });
  const step = m.endStroke();
  m.sync();
  assert.notDeepEqual(s.position, start);
  m.restore(step, 'before');
  m.sync();
  assert.deepEqual(s.position, start);
});

test('a stroke taken back gives the file its own normals again', () => {
  const s = sheet({ height: facets });
  // the file's normals are its own business: here, each a little off what the triangles give
  const mine = new SculptMesh(s.position.slice(), s.index).N;
  const normal = mine.map((v, k) => v + (k % 3 === 0 ? 0.01 : 0));
  const file = normal.slice();
  const m = new SculptMesh(s.position, s.index, normal);
  m.beginStroke();
  strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.3 });
  const step = m.endStroke();
  m.sync();
  assert.notDeepEqual(normal, file);
  m.restore(step, 'before');
  m.sync();
  assert.deepEqual(normal, file);
});

test('Sharpen keeps a step a step: it sharpens the edge it goes along, and the two levels stay where they are', () => {
  const step = (x) => -0.06 / (1 + Math.exp(-x / 0.02));
  const riser = (x) => -0.03 - 0.75 * x;                         // the plane the riser's middle lies in
  const edges = [(x) => Math.min(0, riser(x)), (x) => Math.max(-0.06, riser(x))];      // the upper edge and the lower, sharp
  const strip = (from, to) => (x, y) => x > from && x < to && Math.abs(y) < 0.4;
  const rounding = (m) => [offBy(m, edges[0], strip(-0.12, -0.01)).mean, offBy(m, edges[1], strip(0.01, 0.12)).mean];
  const before = rounding(meshOf(sheet({ height: step })));
  for (const [at, under, other] of [[-0.06, 0, 1], [0.06, 1, 0]]) {
    const m = meshOf(sheet({ height: step }));
    assert.ok(strokeAlong(m, 'sharpen', { from: [at, -0.6], to: [at, 0.6], on: step, radius: 0.3, times: 4 }) > 0);
    assert.ok(offBy(m, () => 0, strip(-0.3, -0.15)).mean < 1e-4);
    assert.ok(offBy(m, () => -0.06, strip(0.15, 0.3)).mean < 1e-4);
    const after = rounding(m);
    assert.ok(after[under] < before[under] * 0.5, `the edge under the brush keeps ${(after[under] / before[under]).toFixed(2)} of its rounding`);
    assert.ok(Math.abs(after[other] / before[other] - 1) < 0.1, 'the other edge is as it was');
  }
});

// ---- Sharpen along an edge whose line is a curve (lengths in cells of a sheet 64 a side) ------------------------

const CELLS = 64;
const CELL = 2 / CELLS;
const ARC = { R: 1, left: 1, right: 1, round: 0.1 };            // a roof whose ridge is an arc of radius 32 cells
const RIM = { R: 0.8, left: 0, right: 2, round: 0.08 };         // a flat cap meeting a steep wall along an arc
const STRAIGHT = { R: Infinity, left: 1, right: 1, round: 0.1 };

/** Strokes of Sharpen along the edge of `shape` (curvedEdge), the hand wandering 0.15 radii off its line -> the mesh. */
function strokedAlong(shape, { radius, strength = 1, passes, mesh = null, first = 0 }) {
  const m = mesh || meshOf(sheet({ height: curvedEdge(shape).height, cells: CELLS }));
  for (let pass = first; pass < first + passes; pass++) {
    const wave = wander(100 + pass, radius * 4);
    strokeOnArc(m, 'sharpen', { R: shape.R, from: -0.7, to: 0.7, radius, strength, hand: (x) => wave(x) * 0.15 * radius, reverse: pass % 2 === 1 });
  }
  return m;
}
const creaseOf = (m, shape) => creaseLine(m, arcStations(shape.R, -0.45, 0.45, CELL / 2), { w: 7 * CELL, ds: CELL / 8, core: 3 * CELL, edge: CELL });
function facesOff(m, shape, radius) {
  const e = curvedEdge(shape);
  const beside = (x, y) => Math.abs(e.distance(x, y)) > 2 * CELL && Math.abs(e.distance(x, y)) < radius && Math.abs(y) < 0.45;
  return offBy(m, e.sharp, beside).mean / CELL;
}

for (const [name, shape] of [['a roof whose ridge is an arc', ARC], ['the rim of a cap', RIM]]) {
  test(`Sharpen along ${name}: the edge's line stays a clean curve, however often it is gone over`, () => {
    for (const passes of [1, 3, 10]) {
      const c = creaseOf(strokedAlong(shape, { radius: 0.32, passes }), shape);
      // (planes fitted dab by dab: after 10 passes the line wobbled by 1.7-2.4 cells and lay 4.7 from its place)
      assert.ok(c.wobble.rms < 0.12, `${passes} passes: the line wobbles by ${c.wobble.rms.toFixed(2)} cells`);
      assert.ok(c.wobble.worst < 0.5, `${passes} passes: the line is ${c.wobble.worst.toFixed(2)} cells off a clean curve at its worst`);
      assert.ok(c.off.rms < 0.25, `${passes} passes: the line is ${c.off.rms.toFixed(2)} cells from where the two faces meet`);
    }
  });

  test(`Sharpen along ${name}: the edge gets crisp and the faces beside it stay where they are`, () => {
    const before = creaseOf(strokedAlong(shape, { radius: 0.32, passes: 0 }), shape).width;
    const m = strokedAlong(shape, { radius: 0.32, passes: 10 });
    const after = creaseOf(m, shape).width;
    assert.ok(after < before * 0.35, `the rounded strip was ${before.toFixed(2)} cells wide, now ${after.toFixed(2)}`);
    assert.ok(facesOff(m, shape, 0.32) < 0.05, `the faces moved ${facesOff(m, shape, 0.32).toFixed(3)} cells off`);
  });
}

test('gone over again and again, an edge Sharpen has finished is left alone', () => {
  for (const shape of [STRAIGHT, { ...ARC, R: 4 }, ARC]) {
    const m = strokedAlong(shape, { radius: 0.32, passes: 10 });
    const P = m.P.slice();
    strokedAlong(shape, { radius: 0.32, passes: 10, mesh: m, first: 10 });
    let far = 0;
    for (let u = 0; u < m.count; u++) {
      if (Math.abs(P[u * 3 + 1]) > 0.45) continue;               // (the two ends of the strokes are never finished)
      far = Math.max(far, Math.hypot(m.P[u * 3] - P[u * 3], m.P[u * 3 + 1] - P[u * 3 + 1], m.P[u * 3 + 2] - P[u * 3 + 2]));
    }
    assert.ok(far / CELL < 0.4, `R ${shape.R}: ten more passes moved a vertex ${(far / CELL).toFixed(2)} cells`);
  }
});

test('a Sharpen dab does the same whatever was dabbed elsewhere before it', () => {
  const shape = roundedRoof(1, 0.1);
  const run = (first) => {
    const m = meshOf(sheet({ height: shape }));
    if (first) assert.equal(m.sharpen([0.5, 0, shape(0.5, 0)], 0.3, 1), 0);       // on the flat side: no edge, nothing moves
    assert.ok(m.sharpen([0.03, 0, shape(0.03, 0)], 0.35, 1) > 0);
    return m.P;
  };
  assert.deepEqual(run(true), run(false));
});

test('a brush that holds more than one edge sharpens the one under the pointer', () => {
  // a rounded ridge along y, and across it, 0.2 away, a wall: inside a brush of radius 0.5 the surface bends both ways
  const shape = (x, y) => roundedRoof(1, 0.1)(x) - 0.3 / (1 + Math.exp(-(y - 0.2) / 0.02));
  const at = [0, 0, shape(0, 0)];
  assert.equal(sharpenDab(meshOf(sheet({ height: shape, cells: CELLS })), at, 0.5, 1), 0);     // the whole brush: no clean pair of faces
  const m = meshOf(sheet({ height: shape, cells: CELLS }));
  const start = m.P.slice();
  assert.ok(m.sharpen(at, 0.5, 1) > 40);                         // read in a smaller sphere: the ridge under the pointer
  let ridge = 0;
  for (let u = 0; u < m.count; u++) {
    const moved = m.P[u * 3] !== start[u * 3] || m.P[u * 3 + 1] !== start[u * 3 + 1] || m.P[u * 3 + 2] !== start[u * 3 + 2];
    if (!moved) continue;
    assert.ok(Math.abs(start[u * 3]) < 0.22 && Math.hypot(start[u * 3], start[u * 3 + 1]) < 0.3, 'only the ridge inside the smaller sphere moves');
    ridge++;
  }
  assert.ok(ridge > 40);
});

test('Sharpen leaves a groove its depth and its banks their level, along the foot of a wall and along its top', () => {
  const groove = (x) => -0.08 / (1 + Math.exp((Math.abs(x) - 0.1) / 0.015));
  const drop = (x) => (x < 0.1 ? -0.08 : 0);                     // the wall, as steep as it can be
  const wall = (m) => offBy(m, drop, (x, y) => x > 0.06 && x < 0.14 && Math.abs(y) < 0.4).mean;
  const untouched = meshOf(sheet({ height: groove, cells: 96 }));
  const level = (m, want, keep) => offBy(m, want, (x, y) => keep(x) && Math.abs(y) < 0.4).mean;
  const banks = (m) => level(m, () => 0, (x) => Math.abs(x) > 0.2 && Math.abs(x) < 0.4);
  const floor = (m) => level(m, () => -0.08, (x) => Math.abs(x) < 0.04);
  for (const at of [0.06, 0.13]) {
    const m = meshOf(sheet({ height: groove, cells: 96 }));
    m.beginStroke();
    assert.ok(strokeAlong(m, 'sharpen', { from: [at, -0.6], to: [at, 0.6], on: groove, radius: 0.3, times: 8 }) > 0);
    m.endStroke();
    assert.ok(Math.abs(banks(m) - banks(untouched)) < 1e-5, 'the banks are where they were');
    assert.ok(Math.abs(floor(m) - floor(untouched)) < 2e-4, `the floor moved by ${floor(m) - floor(untouched)}`);
    assert.ok(wall(m) < wall(untouched) * 0.95, 'the wall is steeper');
  }
});

test('a face beside the edge that is half the brush\'s radius wide stays a face, however often the edge is gone over', () => {
  // A level band between two faces that fall away from its two edges at 30 degrees; strokes along its left edge.
  // (A band much narrower than that is rounding to the brush: the two faces close over it.)
  const cell = 2 / 96;
  const soft = (x, k) => k * Math.log(1 + Math.exp(x / k));      // max(0, x), rounded off
  for (const [width, radius] of [[4, 8], [3, 6]]) {
    const half = (width / 2) * cell;
    const band = (x) => -Math.tan(Math.PI / 6) * soft(Math.abs(x) - half, 0.25 * cell);
    const m = meshOf(sheet({ height: band, cells: 96 }));
    let moved = 0;
    for (let pass = 0; pass < 20; pass++) {
      const x = -half + ((pass * 7) % 5 - 2) * 0.15 * radius * cell;     // (the hand wanders)
      moved += strokeAlong(m, 'sharpen', { from: [x, -0.6], to: [x, 0.6], on: band, radius: radius * cell });
    }
    assert.ok(moved > 0);
    const middle = offBy(m, band, (x, y) => Math.abs(x) < half * 0.6 && Math.abs(y) < 0.4);
    assert.ok(middle.mean < 0.1 * cell && middle.worst < 0.3 * cell, `a band of ${width} cells under a brush of ${radius}: its middle is ${(middle.mean / cell).toFixed(2)} cells off`);
  }
});

test('a stronger Sharpen closes a rounded edge further', () => {
  const left = (strength) => {
    const rounded = roundedRoof(1, 0.1);
    const m = meshOf(sheet({ height: rounded }));
    strokeAlong(m, 'sharpen', { from: [0, -0.7], to: [0, 0.7], on: rounded, radius: 0.35, strength });
    return offBy(m, roof(1), (x, y) => Math.abs(x) < 0.07 && Math.abs(y) < 0.5).mean;
  };
  assert.ok(left(1) < left(0) * 0.8, `${left(1)} < ${left(0)}`);
});

test('a model with a triangle that is none still sculpts', () => {
  const s = sheet({ height: facets, cells: 24 });
  const index = new Uint32Array(s.index.length + 6);
  index.set(s.index);
  index.set([5, 5, 9, 7, 7, 7], s.index.length);
  const m = new SculptMesh(s.position, index);
  assert.ok(strokeAlong(m, 'smooth', { from: [-0.3, 0], to: [0.3, 0], on: facets, radius: 0.4 }) > 100);
  strokeAlong(m, 'sharpen', { from: [0, -0.3], to: [0, 0.3], on: facets, radius: 0.3 });
  m.sync();
  assert.ok(s.position.every(Number.isFinite) && m.N.every(Number.isFinite));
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

test('a save refused for now - the prop at work, the hub away - is tried again by itself, and said once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const session = { version: 1, saved: 0, shape: () => ({ vertices: 3, data: new Float32Array(18) }) };
  const refusals = [new ApiError(423, 'This prop is being worked on'), new ApiError(0, 'the hub does not answer')];
  const said = [];
  let asked = 0;
  const saver = createShapeSaver({
    project: 'Demo', propId: 'p_1', glb: 'mesh/mesh.glb', session, say: (words) => said.push(words),
    put: async () => {
      asked++;
      if (refusals.length) throw refusals.shift();
      return null;
    },
  });
  const quiet = console.warn;
  console.warn = () => {};
  try {
    await saver.flush();
    assert.equal(sculptingNow(), true);                          // still to save: the page asks before it closes
    t.mock.timers.tick(2999);
    await settle();
    assert.equal(asked, 1);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(asked, 2);                                      // refused again: the next try waits twice as long
    t.mock.timers.tick(5999);
    await settle();
    assert.equal(asked, 2);
    t.mock.timers.tick(1);
    await settle();
  } finally {
    console.warn = quiet;
  }
  assert.equal(asked, 3);
  assert.deepEqual(said, ['This prop is being worked on']);
  assert.equal(session.saved, 1);
  assert.equal(sculptingNow(), false);
});

test('a job about to start has the shapes on their way saved first (pending.js)', async () => {
  const { pending } = await import(new URL('../../spellcast/static/js/pending.js', import.meta.url));
  const session = { version: 4, saved: 3, shape() { return { vertices: 3, data: new Float32Array(18), version: this.version }; } };
  const sent = [];
  const saver = createShapeSaver({
    project: 'Demo', propId: 'p_1', glb: 'mesh/mesh.glb', session,
    put: async (binding, shape) => { sent.push(shape.version); return null; },
  });
  saver.schedule();                                              // (it would wait 1.5 s)
  assert.equal(pending.size, 1);
  await pending.flushAll();
  assert.deepEqual(sent, [4]);
  assert.equal(pending.size, 0);
  // a shape whose file went back to the one it was made with is never saved again
  session.version = 5;
  session.dead = true;
  saver.schedule();
  await saver.flush();
  assert.deepEqual(sent, [4]);
});

test('each tool says how it is used: that Shift sizes a brush, and that Ctrl + move turns the light with any of them', () => {
  assert.match(HINTS.smooth[0], /^Smooth: .*facets/);
  assert.match(HINTS.sharpen[0], /^Sharpen: .*edge/);
  assert.equal(HINTS.smooth[1], HINTS.sharpen[1]);
  assert.match(HINTS.smooth[1], /^Shift \+ move sideways: brush size/);
  assert.match(HINTS.light[0], /^Light: drag .*light/);
  for (const words of Object.values(HINTS)) assert.match(words[1], /Ctrl \+ move/);
});
