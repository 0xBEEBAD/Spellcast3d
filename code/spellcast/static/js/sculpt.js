// Sculpting a model's shape: the Smooth and Sharpen brushes of the 3D stage (sculpt3d.js puts them on the viewer).
// No three.js and no page here: a model is its position, normal and index arrays, changed in place.
//
// The render vertices are welded by position first (a GLB repeats a vertex on every UV seam), so a seam never opens:
// the brushes move the welded vertices, and sync() writes each to all its copies. A dab takes every vertex inside the
// brush's sphere, whatever it is joined to: a generated model is often a shell with an inner wall just under its
// surface, and a surface moved alone would sink through it. Each vertex is still moved by its own neighbours only.
//
// Smooth is the surface's own diffusion. A vertex moves along one line only - its normal, evened out with the
// surface as the dab goes - so it never slides over the surface (the texture stays where it is) and neighbours do
// not fold over each other at a crease; and a dab is put together so that what bulges keeps its size while the
// creases on it go. How long it runs follows the brush's size in edges, so a brush smooths creases of its own scale
// on a dense and on a light mesh alike.
// Sharpen finds the sides of the edge under the brush - the directions its normals gather round - and lays each
// side flat on its own plane: flat sides, a crisp edge between them, no raised lip along it. Where the normals do
// not gather (a dome, a flat) it finds no edge and moves nothing.
//
// The pointer finds the surface with a tree of boxes over the triangles (RayTree), kept exact after every dab.

const LEAF = 8;                 // triangles per leaf of the ray tree
const SMOOTH_STEP = 0.6;        // of the way to the neighbours' mean, per pass
const SMOOTH_REACH = 0.2;       // at full strength a dab smooths over this share of the brush's radius ...
const SMOOTH_PASSES = 64;       // ... in at most this many passes (and as many again: see smooth), ...
const SMOOTH_WORK = 80_000;     // ... and at most this many vertices times passes (a few milliseconds)
const SIDES = 6;                // the most sides a dab tells apart (a corner's three, and their inner walls)
const SIDE_APART = 0.2;         // two sides' normals differ by at least this (the length of their difference: 11 degrees)
const SIDE_SHARE = 0.3;         // ... and a side holds at least this much of what the largest holds
const SIDE_OWN = 0.12;          // a triangle whose normal is this far from its side's counts little for it
const SIDE_PULL = 0.5;          // how much of the way to its planes a dab takes a vertex at full strength, ...
const SIDE_STEP = 0.35;         // ... and never further than this share of an edge: triangles must not turn over
const SIDE_FLAT = 0.35;         // how much of the way a vertex goes whose triangles lay in their side already
const SIDE_ROUNDS = 4;          // times the sides are gathered anew, ...
const SIDE_STRICTER = 0.7;      // ... each time with this much of the last time's SIDE_OWN
const SIDE_FULL = 1;            // a triangle counts in full once its corners' shares of the brush add up to 1 / this
const SIDE_TIGHT = 0.07;        // the share of a dab half-way between two sides: an edge at its fullest below this, ...
const SIDE_LOOSE = 0.14;        // ... none above this (normals spread evenly, as on a dome, come to 0.17 or more)

const grown = (array, length) => (array.length >= length ? array : new array.constructor(Math.max(length, array.length * 2)));

/** The render vertices welded by position: {uniqueOf (render -> welded), first (welded -> one of its copies), count}. */
function weld(position) {
  const total = position.length / 3;
  const bits = new Uint32Array(position.buffer, position.byteOffset, total * 3);
  let size = 16;
  while (size < total * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const uniqueOf = new Uint32Array(total);
  const first = new Uint32Array(total);
  let count = 0;
  for (let v = 0; v < total; v++) {
    const a = bits[v * 3];
    const b = bits[v * 3 + 1];
    const c = bits[v * 3 + 2];
    let slot = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & (size - 1);
    for (;;) {
      const u = table[slot];
      if (u < 0) {
        table[slot] = count;
        first[count] = v;
        uniqueOf[v] = count++;
        break;
      }
      const w = first[u] * 3;
      if (bits[w] === a && bits[w + 1] === b && bits[w + 2] === c) {
        uniqueOf[v] = u;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  return { uniqueOf, first: first.subarray(0, count), count };
}

/** Lists per item as two arrays: item i's are list[start[i] .. start[i + 1]]. `each(add)` is run twice. */
function lists(count, each) {
  const start = new Uint32Array(count + 1);
  each((item) => { start[item + 1]++; });
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const list = new Uint32Array(start[count]);
  const at = start.slice(0, count);
  each((item, value) => { list[at[item]++] = value; });
  return { start, list };
}

/**
 * A tree of boxes over the triangles, for the ray under the pointer. The triangles are laid along a space-filling
 * curve and cut into leaves of LEAF; the boxes above them are a full binary tree in one array (node n's children
 * are 2n + 1 and 2n + 2), so a moved triangle's boxes are found by arithmetic and refit() is a few hundred writes.
 */
class RayTree {
  constructor(P, tri) {
    this.P = P;
    this.tri = tri;
    const count = tri.length / 3;
    this.order = mortonOrder(P, tri, count);          // place along the curve -> triangle
    this.placeOf = new Uint32Array(count);            // triangle -> its place
    for (let i = 0; i < count; i++) this.placeOf[this.order[i]] = i;
    let leaves = 1;
    while (leaves * LEAF < count) leaves *= 2;
    this.leaves = leaves;
    this.box = new Float32Array((leaves * 2 - 1) * 6);
    this.stack = new Int32Array(128);
    this.round = 0;                                   // refit()'s call, and what it fitted anew in that call:
    this.refitted = new Uint32Array(leaves);          // the leaves ...
    this.above = new Uint32Array(leaves);             // ... and the boxes above them
    for (let leaf = 0; leaf < leaves; leaf++) this.fitLeaf(leaf);
    for (let node = leaves - 2; node >= 0; node--) this.fitNode(node);
  }

  fitLeaf(leaf) {
    const { P, tri, order, box } = this;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const end = Math.min(order.length, (leaf + 1) * LEAF);
    for (let i = leaf * LEAF; i < end; i++) {
      for (let k = order[i] * 3, last = k + 3; k < last; k++) {
        const v = tri[k] * 3;
        const x = P[v], y = P[v + 1], z = P[v + 2];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
    }
    const b = (this.leaves - 1 + leaf) * 6;
    box[b] = x0; box[b + 1] = y0; box[b + 2] = z0; box[b + 3] = x1; box[b + 4] = y1; box[b + 5] = z1;
  }

  fitNode(node) {
    const { box } = this;
    const b = node * 6, l = (node * 2 + 1) * 6, r = l + 6;
    for (let k = 0; k < 3; k++) {
      box[b + k] = Math.min(box[l + k], box[r + k]);
      box[b + 3 + k] = Math.max(box[l + 3 + k], box[r + 3 + k]);
    }
  }

  /** The boxes of the triangles `triangles[0 .. count]`, after their vertices moved. */
  refit(triangles, count) {
    const { placeOf, leaves, refitted } = this;
    const round = ++this.round;
    for (let i = 0; i < count; i++) {
      const leaf = Math.floor(placeOf[triangles[i]] / LEAF);
      if (refitted[leaf] === round) continue;
      refitted[leaf] = round;
      this.fitLeaf(leaf);
    }
    // The boxes above, level by level from the leaves' parents up: each once, after both its children.
    for (let node = leaves - 2; node >= 0; node--) {
      const left = node * 2 + 1;
      const below = left >= leaves - 1
        ? refitted[left - (leaves - 1)] === round || refitted[left + 1 - (leaves - 1)] === round
        : this.above[left] === round || this.above[left + 1] === round;
      if (!below) continue;
      this.above[node] = round;
      this.fitNode(node);
    }
  }

  /**
   * The nearest triangle a ray meets from its front (origin o, direction d, any length) -> its index, or -1;
   * `hit.t` is then how far along d it lies (in d's lengths).
   */
  cast(ox, oy, oz, dx, dy, dz, hit) {
    const { P, tri, order, box, leaves, stack } = this;
    const ix = 1 / (dx || 1e-30), iy = 1 / (dy || 1e-30), iz = 1 / (dz || 1e-30);    // (no 0 * Infinity below)
    let best = Infinity;
    let found = -1;
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const node = stack[--top];
      const b = node * 6;
      // The slab test; a box that holds nothing has its low corner above its high one and never passes.
      let t0 = (box[b] - ox) * ix, t1 = (box[b + 3] - ox) * ix;
      let near = Math.min(t0, t1), far = Math.max(t0, t1);
      t0 = (box[b + 1] - oy) * iy; t1 = (box[b + 4] - oy) * iy;
      near = Math.max(near, Math.min(t0, t1)); far = Math.min(far, Math.max(t0, t1));
      t0 = (box[b + 2] - oz) * iz; t1 = (box[b + 5] - oz) * iz;
      near = Math.max(near, Math.min(t0, t1)); far = Math.min(far, Math.max(t0, t1));
      if (!(far >= Math.max(near, 0)) || near >= best) continue;
      if (node < leaves - 1) {
        stack[top++] = node * 2 + 1;
        stack[top++] = node * 2 + 2;
        continue;
      }
      const leaf = node - (leaves - 1);
      const end = Math.min(order.length, (leaf + 1) * LEAF);
      for (let i = leaf * LEAF; i < end; i++) {
        const f = order[i];
        const a = tri[f * 3] * 3, bb = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
        const e1x = P[bb] - P[a], e1y = P[bb + 1] - P[a + 1], e1z = P[bb + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (!(det > 1e-20)) continue;                      // seen from behind, or edge on
        const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
        const u = sx * px + sy * py + sz * pz;
        if (u < 0 || u > det) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = dx * qx + dy * qy + dz * qz;
        if (v < 0 || u + v > det) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (t > 0 && t < best) {
          best = t;
          found = f;
        }
      }
    }
    if (found >= 0 && hit) hit.t = best;
    return found;
  }
}

/** The triangles in the order of their middles along a Z curve through the model's box. */
function mortonOrder(P, tri, count) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let v = 0; v < P.length; v += 3) {
    if (P[v] < x0) x0 = P[v];
    if (P[v] > x1) x1 = P[v];
    if (P[v + 1] < y0) y0 = P[v + 1];
    if (P[v + 1] > y1) y1 = P[v + 1];
    if (P[v + 2] < z0) z0 = P[v + 2];
    if (P[v + 2] > z1) z1 = P[v + 2];
  }
  const scale = 1023 / (3 * Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-30));
  const spread = (n) => {       // the 10 bits of n, two zero bits between each
    n = (n | (n << 16)) & 0x030000ff;
    n = (n | (n << 8)) & 0x0300f00f;
    n = (n | (n << 4)) & 0x030c30c3;
    return (n | (n << 2)) & 0x09249249;
  };
  const code = new Uint32Array(count);
  for (let f = 0; f < count; f++) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    const x = (P[a] + P[b] + P[c] - 3 * x0) * scale;
    const y = (P[a + 1] + P[b + 1] + P[c + 1] - 3 * y0) * scale;
    const z = (P[a + 2] + P[b + 2] + P[c + 2] - 3 * z0) * scale;
    code[f] = spread(x | 0) | (spread(y | 0) << 1) | (spread(z | 0) << 2);
  }
  let order = new Uint32Array(count);
  let other = new Uint32Array(count);
  for (let f = 0; f < count; f++) order[f] = f;
  const bucket = new Uint32Array(1024);
  for (let shift = 0; shift < 30; shift += 10) {          // a radix sort, ten bits a pass
    bucket.fill(0);
    for (let i = 0; i < count; i++) bucket[(code[order[i]] >>> shift) & 1023]++;
    for (let k = 0, sum = 0; k < 1024; k++) {
      const n = bucket[k];
      bucket[k] = sum;
      sum += n;
    }
    for (let i = 0; i < count; i++) other[bucket[(code[order[i]] >>> shift) & 1023]++] = order[i];
    [order, other] = [other, order];
  }
  return order;
}

export class SculptMesh {
  /**
   * position, normal: the model's own arrays (Float32, three per render vertex; normal may be null), changed in
   * place by sync(). index: its triangles (null: every three vertices are one).
   */
  constructor(position, index = null, normal = null) {
    this.position = position;
    this.normal = normal;
    const welded = weld(position);
    const count = welded.count;
    this.count = count;
    this.uniqueOf = welded.uniqueOf;
    this.P = new Float32Array(count * 3);
    for (let u = 0; u < count; u++) this.P.set(position.subarray(welded.first[u] * 3, welded.first[u] * 3 + 3), u * 3);
    this.copies = lists(count, (add) => {
      for (let v = 0; v < welded.uniqueOf.length; v++) add(welded.uniqueOf[v], v);
    });

    const corners = index ? index.length : position.length / 3;
    const tri = new Uint32Array(corners - (corners % 3));
    for (let k = 0; k < tri.length; k++) tri[k] = welded.uniqueOf[index ? index[k] : k];
    this.tri = tri;
    this.triangles = tri.length / 3;
    const real = (f) => tri[f * 3] !== tri[f * 3 + 1] && tri[f * 3 + 1] !== tri[f * 3 + 2] && tri[f * 3 + 2] !== tri[f * 3];
    this.faces = lists(count, (add) => {
      for (let f = 0; f < this.triangles; f++) {
        if (real(f)) for (let k = 0; k < 3; k++) add(tri[f * 3 + k], f);
      }
    });
    this.near = neighbours(count, tri, this.faces);

    this.N = new Float32Array(count * 3);
    this.fresh = new Uint32Array(count);          // the dab that last listed a vertex (region) ...
    this.listed = new Uint32Array(count);         // ... or asked for its normal anew (touch)
    this.faceSeen = new Uint32Array(this.triangles);
    this.stamp = 0;
    this.ids = new Uint32Array(1024);             // the dab's vertices ...
    this.weight = new Float32Array(1024);         // ... and how much of the brush each gets (0..1)
    this.size = 0;
    this.next = new Float32Array(3 * 1024);
    this.moved = new Uint32Array(1024);           // vertices whose copies sync() still has to write
    this.movedCount = 0;
    this.changedFaces = new Uint32Array(1024);
    this.strokeIds = null;                        // a stroke under way: the vertices it moved, as they were before
    this.strokeOld = null;
    this.strokeCount = 0;
    this.inStroke = new Uint32Array(count);
    this.sideMean = new Float32Array(SIDES * 3);  // sharpen's sides: their normals, and their sums (normal, place, weight)
    this.sideSum = new Float64Array(SIDES * 7);
    this.sidePart = new Float64Array(SIDES);      // ... and how much of a vertex's triangles lies on each
    this.strokeStamp = 0;
    const all = new Uint32Array(count);
    for (let u = 0; u < count; u++) all[u] = u;
    this.renormal(all, count);
    this.tree = new RayTree(this.P, tri);
    this.hit = { t: 0 };
  }

  /** Unit normals of the vertices ids[0 .. n], from their triangles as they are now (larger ones count more). */
  renormal(ids, n) {
    const { P, N, tri } = this;
    const { start, list } = this.faces;
    for (let i = 0; i < n; i++) {
      const u = ids[i];
      let nx = 0, ny = 0, nz = 0;
      for (let k = start[u]; k < start[u + 1]; k++) {
        const f = list[k] * 3;
        const a = tri[f] * 3, b = tri[f + 1] * 3, c = tri[f + 2] * 3;
        const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
        nx += e1y * e2z - e1z * e2y;
        ny += e1z * e2x - e1x * e2z;
        nz += e1x * e2y - e1y * e2x;
      }
      const length = Math.hypot(nx, ny, nz) || 1;
      N[u * 3] = nx / length;
      N[u * 3 + 1] = ny / length;
      N[u * 3 + 2] = nz / length;
    }
  }

  /**
   * Where a ray meets the model's front (origin, direction: any length) -> {triangle, point: [x, y, z], distance
   * (in the direction's lengths)}, or null.
   */
  raycast(origin, direction) {
    const [ox, oy, oz] = origin;
    const [dx, dy, dz] = direction;
    const triangle = this.tree.cast(ox, oy, oz, dx, dy, dz, this.hit);
    if (triangle < 0) return null;
    const t = this.hit.t;
    return { triangle, point: [ox + dx * t, oy + dy * t, oz + dz * t], distance: t };
  }

  /**
   * The dab's vertices: all inside the sphere (centre, radius), each with its share of the brush (1 at the centre,
   * 0 at the rim). -> how many (this.ids, this.weight).
   */
  region(centre, radius) {
    const { P, tri, fresh } = this;
    const { box, leaves, order, stack } = this.tree;
    const [cx, cy, cz] = centre;
    const r2 = radius * radius;
    const stamp = ++this.stamp;
    let size = 0;
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const node = stack[--top];
      const b = node * 6;
      // How far the box is from the centre (a box that holds nothing is infinitely far).
      const x = cx < box[b] ? box[b] - cx : cx > box[b + 3] ? cx - box[b + 3] : 0;
      const y = cy < box[b + 1] ? box[b + 1] - cy : cy > box[b + 4] ? cy - box[b + 4] : 0;
      const z = cz < box[b + 2] ? box[b + 2] - cz : cz > box[b + 5] ? cz - box[b + 5] : 0;
      if (!(x * x + y * y + z * z < r2)) continue;
      if (node < leaves - 1) {
        stack[top++] = node * 2 + 1;
        stack[top++] = node * 2 + 2;
        continue;
      }
      const leaf = node - (leaves - 1);
      for (let k = leaf * LEAF * 3, last = Math.min(order.length, (leaf + 1) * LEAF) * 3; k < last; k++) {
        const u = tri[order[Math.floor(k / 3)] * 3 + (k % 3)];
        if (fresh[u] === stamp) continue;
        fresh[u] = stamp;
        const d2 = (P[u * 3] - cx) ** 2 + (P[u * 3 + 1] - cy) ** 2 + (P[u * 3 + 2] - cz) ** 2;
        if (d2 >= r2) continue;
        this.ids = grownCopy(this.ids, size + 1, size);
        this.weight = grownCopy(this.weight, size + 1, size);
        const fall = 1 - d2 / r2;
        this.ids[size] = u;
        this.weight[size++] = fall * fall;
      }
    }
    this.size = size;
    return size;
  }

  /** Before a dab moves its vertices: a stroke under way keeps each as it was the first time. */
  remember() {
    if (!this.strokeIds) return;
    const { ids, size, P, inStroke, strokeStamp } = this;
    for (let i = 0; i < size; i++) {
      const u = ids[i];
      if (inStroke[u] === strokeStamp) continue;
      inStroke[u] = strokeStamp;
      if (this.strokeCount === this.strokeIds.length) {
        const more = new Uint32Array(this.strokeCount * 2);
        more.set(this.strokeIds);
        this.strokeIds = more;
        const old = new Float32Array(this.strokeCount * 6);
        old.set(this.strokeOld);
        this.strokeOld = old;
      }
      this.strokeIds[this.strokeCount] = u;
      this.strokeOld.set(P.subarray(u * 3, u * 3 + 3), this.strokeCount++ * 3);
    }
  }

  /**
   * After vertices ids[0 .. n] moved: their normals and their neighbours' are made anew, the ray tree follows, and
   * all of them wait for sync().
   */
  touch(ids, n) {
    const { listed, faceSeen } = this;
    const near = this.near;
    const faces = this.faces;
    const stamp = ++this.stamp;
    let count = this.movedCount;
    const queue = (u) => {
      if (listed[u] === stamp) return;
      listed[u] = stamp;
      this.moved = grownCopy(this.moved, count + 1, count);
      this.moved[count++] = u;
    };
    const from = count;
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const u = ids[i];
      queue(u);
      for (let k = near.start[u]; k < near.start[u + 1]; k++) queue(near.list[k]);
      for (let k = faces.start[u]; k < faces.start[u + 1]; k++) {
        const f = faces.list[k];
        if (faceSeen[f] === stamp) continue;
        faceSeen[f] = stamp;
        this.changedFaces = grownCopy(this.changedFaces, changed + 1, changed);
        this.changedFaces[changed++] = f;
      }
    }
    this.renormal(this.moved.subarray(from, count), count - from);
    this.movedCount = count;
    this.tree.refit(this.changedFaces, changed);
  }

  /**
   * Writes what moved since the last call into the model's own arrays -> {first, last}: the render vertices to
   * send to the graphics card (inclusive), or null when nothing moved. A vertex listed twice is written twice.
   */
  sync() {
    const { P, N, position, normal, moved } = this;
    const { start, list } = this.copies;
    if (!this.movedCount) return null;
    let first = Infinity;
    let last = -1;
    for (let i = 0; i < this.movedCount; i++) {
      const u = moved[i] * 3;
      for (let k = start[moved[i]]; k < start[moved[i] + 1]; k++) {
        const v = list[k];
        position[v * 3] = P[u];
        position[v * 3 + 1] = P[u + 1];
        position[v * 3 + 2] = P[u + 2];
        if (normal) {
          normal[v * 3] = N[u];
          normal[v * 3 + 1] = N[u + 1];
          normal[v * 3 + 2] = N[u + 2];
        }
        if (v < first) first = v;
        if (v > last) last = v;
      }
    }
    this.movedCount = 0;
    return { first, last };
  }

  /** The mean edge length around the dab's vertices, squared. */
  edgeSquared() {
    const { P, ids, size } = this;
    const { start, list } = this.near;
    let sum = 0;
    let edges = 0;
    for (let i = 0; i < size; i++) {
      const u = ids[i];
      for (let k = start[u]; k < start[u + 1]; k++) {
        const w = list[k] * 3;
        sum += (P[w] - P[u * 3]) ** 2 + (P[w + 1] - P[u * 3 + 1]) ** 2 + (P[w + 2] - P[u * 3 + 2]) ** 2;
      }
      edges += start[u + 1] - start[u];
    }
    return edges ? sum / edges : 0;
  }

  /**
   * One dab of the Smooth brush: -> how many vertices it moved.
   * strength 0..1: how far over the surface it evens things out (SMOOTH_REACH of the radius at 1).
   */
  smooth(centre, radius, strength) {
    const size = this.region(centre, radius);
    const edge2 = this.edgeSquared();
    if (size < 4 || !(edge2 > 0) || !(strength > 0)) return 0;
    const far = SMOOTH_REACH * radius * Math.sqrt(Math.min(1, strength));
    // A pass spreads a vertex over about edge * sqrt(SMOOTH_STEP / 2); passes add up as a random walk's steps.
    // ... but a dab's work stays bounded: a very large brush on a very dense mesh smooths less far each dab, and
    // the stroke stays under the pointer.
    const passes = Math.max(1, Math.min(SMOOTH_PASSES, Math.floor(SMOOTH_WORK / size),
      Math.round((2 * far * far) / (SMOOTH_STEP * edge2))));
    this.remember();
    const { P, N, ids, weight } = this;
    const { start, list } = this.near;
    // Each vertex moves along a line of its own, never over the surface: its normal at first, evened out with the
    // surface pass by pass. Neighbours' own normals cross at a crease, and vertices sent along them fold over each
    // other there; along the evened lines they move side by side.
    const D = this.along || (this.along = new Float32Array(this.count * 3));
    for (let i = 0; i < size; i++) {
      const u = ids[i];
      D[u * 3] = N[u * 3]; D[u * 3 + 1] = N[u * 3 + 1]; D[u * 3 + 2] = N[u * 3 + 2];
      for (let k = start[u]; k < start[u + 1]; k++) {
        const w = list[k] * 3;
        D[w] = N[w]; D[w + 1] = N[w + 1]; D[w + 2] = N[w + 2];
      }
    }
    const next = this.next = grown(this.next, size * 6);
    const once = this.once = grown(this.once || new Float32Array(3 * 1024), size * 3);
    // Smoothing alone also shrinks whatever bulges, a pauldron as much as a crease on it. So it is done twice as
    // long, and the vertices put at twice the first half's places less the second's: what a little smoothing
    // moves in step with its length (the bulge) stays, and what goes at once (the crease) is still gone.
    for (let pass = 0; pass < passes * 2; pass++) {
      if (pass === passes) {
        for (let i = 0; i < size; i++) {
          const u = ids[i] * 3;
          once[i * 3] = P[u]; once[i * 3 + 1] = P[u + 1]; once[i * 3 + 2] = P[u + 2];
        }
      }
      for (let i = 0; i < size; i++) {
        const u = ids[i] * 3;
        const from = start[ids[i]], to = start[ids[i] + 1];
        let x = 0, y = 0, z = 0, dx = 0, dy = 0, dz = 0;
        for (let k = from; k < to; k++) {
          const w = list[k] * 3;
          x += P[w]; y += P[w + 1]; z += P[w + 2];
          dx += D[w]; dy += D[w + 1]; dz += D[w + 2];
        }
        const n = to - from || 1;
        const step = SMOOTH_STEP * weight[i];
        const move = ((x / n - P[u]) * D[u] + (y / n - P[u + 1]) * D[u + 1] + (z / n - P[u + 2]) * D[u + 2]) * step;
        next[i * 6] = P[u] + D[u] * move;
        next[i * 6 + 1] = P[u + 1] + D[u + 1] * move;
        next[i * 6 + 2] = P[u + 2] + D[u + 2] * move;
        dx = D[u] + (dx / n - D[u]) * step;
        dy = D[u + 1] + (dy / n - D[u + 1]) * step;
        dz = D[u + 2] + (dz / n - D[u + 2]) * step;
        const length = Math.hypot(dx, dy, dz) || 1;
        next[i * 6 + 3] = dx / length; next[i * 6 + 4] = dy / length; next[i * 6 + 5] = dz / length;
      }
      for (let i = 0; i < size; i++) {
        const u = ids[i] * 3;
        P[u] = next[i * 6]; P[u + 1] = next[i * 6 + 1]; P[u + 2] = next[i * 6 + 2];
        D[u] = next[i * 6 + 3]; D[u + 1] = next[i * 6 + 4]; D[u + 2] = next[i * 6 + 5];
      }
    }
    for (let i = 0; i < size; i++) {
      const u = ids[i] * 3;
      P[u] = 2 * once[i * 3] - P[u]; P[u + 1] = 2 * once[i * 3 + 1] - P[u + 1]; P[u + 2] = 2 * once[i * 3 + 2] - P[u + 2];
    }
    this.touch(ids, size);
    return size;
  }

  /**
   * One dab of the Sharpen brush: -> how many vertices it moved (none where the brush finds no edge).
   * strength 0..1: how much of the way each side is laid flat.
   */
  sharpen(centre, radius, strength) {
    const size = this.region(centre, radius);
    if (size < 4 || !(strength > 0)) return 0;
    const { P, tri, ids, weight, fresh } = this;
    const faces = this.faces;
    const inDab = this.stamp;                       // region() marked the dab's vertices with it
    const share = this.shareOf || (this.shareOf = new Float32Array(this.count));
    for (let i = 0; i < size; i++) share[ids[i]] = weight[i];
    // The dab's triangles (every one at a vertex of it): normal, middle, and how much each counts - its area,
    // less only near the brush's rim: the sides of an edge lie around the brush's middle, not in it.
    const slot = this.slot || (this.slot = new Int32Array(this.triangles).fill(-1));
    const seen = this.faceSeen;
    const mark = ++this.stamp;
    let own = this.own || (this.own = new Uint32Array(2048));
    let count = 0;
    for (let i = 0; i < size; i++) {
      for (let k = faces.start[ids[i]]; k < faces.start[ids[i] + 1]; k++) {
        const f = faces.list[k];
        if (seen[f] === mark) continue;
        seen[f] = mark;
        own = this.own = grownCopy(own, count + 1, count);
        slot[f] = count;
        own[count++] = f;
      }
    }
    const fn = this.fn = grown(this.fn || new Float32Array(7 * 2048), count * 7);
    const side = this.side = grown(this.side || new Uint8Array(2048), count);
    const far = this.far = grown(this.far || new Float32Array(2048), count).fill(Infinity, 0, count);
    let seed = -1;
    for (let j = 0; j < count; j++) {
      const f = own[j] * 3;
      const a = tri[f] * 3, b = tri[f + 1] * 3, c = tri[f + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const length = Math.hypot(nx, ny, nz);
      let brush = 0;
      for (let k = 0; k < 3; k++) if (fresh[tri[f + k]] === inDab) brush += share[tri[f + k]];
      const o = j * 7;
      fn[o] = nx / (length || 1); fn[o + 1] = ny / (length || 1); fn[o + 2] = nz / (length || 1);
      fn[o + 3] = (P[a] + P[b] + P[c]) / 3; fn[o + 4] = (P[a + 1] + P[b + 1] + P[c + 1]) / 3; fn[o + 5] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
      fn[o + 6] = length * Math.min(1, brush * SIDE_FULL);
      if (seed < 0 || fn[o + 6] > fn[seed * 7 + 6]) seed = j;
    }
    const done = (moved) => {
      for (let j = 0; j < count; j++) slot[own[j]] = -1;
      return moved;
    };
    // The sides: the normals gathered round a few of them that lie far apart (the first: the largest triangle
    // near the middle).
    const mean = this.sideMean;
    const sum = this.sideSum;
    let sides = 0;
    while (seed >= 0 && sides < SIDES) {
      const o = seed * 7;
      mean[sides * 3] = fn[o]; mean[sides * 3 + 1] = fn[o + 1]; mean[sides * 3 + 2] = fn[o + 2];
      sides++;
      seed = -1;
      let most = SIDE_APART * SIDE_APART;
      for (let j = 0; j < count; j++) {
        const d = (fn[j * 7] - fn[o]) ** 2 + (fn[j * 7 + 1] - fn[o + 1]) ** 2 + (fn[j * 7 + 2] - fn[o + 2]) ** 2;
        if (d < far[j]) far[j] = d;
        if (far[j] > most && fn[j * 7 + 6] > 0) {
          most = far[j];
          seed = j;
        }
      }
    }
    if (sides < 2) return done(0);
    const part = this.sidePart;
    let between = 0;
    let total = 0;
    const gather = () => {
     for (let round = 0, own = SIDE_OWN; round < SIDE_ROUNDS; round++, own *= SIDE_STRICTER) {
      sum.fill(0);
      part.fill(0);
      between = total = 0;
      for (let j = 0; j < count; j++) {
        const o = j * 7;
        let best = 0;
        let least = Infinity;
        let other = 0;
        let more = Infinity;
        for (let k = 0; k < sides; k++) {
          const d = (fn[o] - mean[k * 3]) ** 2 + (fn[o + 1] - mean[k * 3 + 1]) ** 2 + (fn[o + 2] - mean[k * 3 + 2]) ** 2;
          if (d < least) {
            other = best;
            more = least;
            least = d;
            best = k;
          } else if (d < more) {
            more = d;
            other = k;
          }
        }
        side[j] = best;
        far[j] = least;
        // How far along the way from its side's normal to the next side's the triangle's own lies (0.5: half-way).
        const ax = mean[other * 3] - mean[best * 3], ay = mean[other * 3 + 1] - mean[best * 3 + 1], az = mean[other * 3 + 2] - mean[best * 3 + 2];
        const way = ((fn[o] - mean[best * 3]) * ax + (fn[o + 1] - mean[best * 3 + 1]) * ay + (fn[o + 2] - mean[best * 3 + 2]) * az)
          / (ax * ax + ay * ay + az * az || 1);
        if (way > 1 / 3) between += fn[o + 6];
        // A triangle counts for its side the less the further its normal is from the side's, and more strictly
        // each time round: the rounded part between two sides neither tilts their planes nor moves them.
        const w = fn[o + 6] * Math.exp(-least / (2 * own * own));
        const b = best * 7;
        sum[b] += fn[o] * w; sum[b + 1] += fn[o + 1] * w; sum[b + 2] += fn[o + 2] * w;
        sum[b + 3] += fn[o + 3] * w; sum[b + 4] += fn[o + 4] * w; sum[b + 5] += fn[o + 5] * w;
        sum[b + 6] += w;
        part[best] += fn[o + 6];
        total += fn[o + 6];
      }
      for (let k = 0; k < sides; k++) {
        const b = k * 7;
        const length = Math.hypot(sum[b], sum[b + 1], sum[b + 2]);
        if (!(length > 0)) continue;
        mean[k * 3] = sum[b] / length; mean[k * 3 + 1] = sum[b + 1] / length; mean[k * 3 + 2] = sum[b + 2] / length;
      }
     }
    };
    gather();
    // A side that holds little beside the largest is no side: the rounded strip between two, which is what goes.
    // Its triangles join the sides that stay.
    let largest = 0;
    for (let k = 0; k < sides; k++) largest = Math.max(largest, part[k]);
    let kept = 0;
    for (let k = 0; k < sides; k++) {
      if (part[k] < SIDE_SHARE * largest) continue;
      mean[kept * 3] = mean[k * 3]; mean[kept * 3 + 1] = mean[k * 3 + 1]; mean[kept * 3 + 2] = mean[k * 3 + 2];
      kept++;
    }
    if (kept < sides) {
      sides = kept;
      if (sides < 2) return done(0);
      gather();
    }
    // An edge has sides that keep to themselves: little of it lies half-way between two of them (the rounded
    // strip alone). On a dome the normals spread evenly from one "side" to the next, and it is left as it is.
    const loose = between / (total || 1);
    const edge = Math.min(1, Math.max(0, (SIDE_LOOSE - loose) / (SIDE_LOOSE - SIDE_TIGHT)));
    if (!(edge > 0)) return done(0);
    this.remember();
    // Each vertex goes onto the plane of every side it has triangles on (a vertex of the edge: onto both). All
    // the way where the surface was rounded, part of it on a side that was nearly flat already.
    const pull = SIDE_PULL * Math.min(1, strength) * edge;
    const limit = SIDE_STEP * Math.sqrt(this.edgeSquared());
    for (let i = 0; i < size; i++) {
      const u = ids[i];
      const v = u * 3;
      part.fill(0);
      let area = 0;
      let rounded = 0;
      for (let k = faces.start[u]; k < faces.start[u + 1]; k++) {
        const j = slot[faces.list[k]];
        const w = fn[j * 7 + 6] + 1e-30;
        part[side[j]] += w;
        area += w;
        rounded = Math.max(rounded, far[j]);
      }
      let sidesHere = 0;
      for (let k = 0; k < sides; k++) if (part[k] > 0.25 * area) sidesHere++;
      const bent = sidesHere > 1 ? 1 : Math.min(1, Math.sqrt(rounded) / SIDE_OWN);
      const reach = weight[i] * pull * (SIDE_FLAT + (1 - SIDE_FLAT) * bent);
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < sides; k++) {
        if (!(part[k] > 0.25 * area) || !(sum[k * 7 + 6] > 0)) continue;
        const b = k * 7;
        const out = (P[v] - sum[b + 3] / sum[b + 6]) * mean[k * 3] + (P[v + 1] - sum[b + 4] / sum[b + 6]) * mean[k * 3 + 1]
          + (P[v + 2] - sum[b + 5] / sum[b + 6]) * mean[k * 3 + 2];
        x -= mean[k * 3] * out; y -= mean[k * 3 + 1] * out; z -= mean[k * 3 + 2] * out;
      }
      const length = Math.hypot(x, y, z) * reach;
      const by = length > limit ? limit / (length / reach) : reach;
      P[v] += x * by; P[v + 1] += y * by; P[v + 2] += z * by;
    }
    done(0);
    this.touch(ids, size);
    return size;
  }

  /** A stroke begins: its dabs' vertices are kept as they were, for endStroke's step. */
  beginStroke() {
    this.strokeIds = new Uint32Array(1024);
    this.strokeOld = new Float32Array(3 * 1024);
    this.strokeCount = 0;
    this.strokeStamp++;
  }

  /**
   * The stroke's undo step: {ids, before, after} (the vertices it moved, and their places), or null when it moved
   * none. restore(step, 'before' | 'after') puts either back.
   */
  endStroke() {
    const n = this.strokeCount;
    const ids = this.strokeIds?.slice(0, n);
    const before = this.strokeOld?.slice(0, n * 3);
    this.strokeIds = this.strokeOld = null;
    this.strokeCount = 0;
    if (!n) return null;
    const after = new Float32Array(n * 3);
    let same = true;
    for (let i = 0; i < n; i++) {
      after.set(this.P.subarray(ids[i] * 3, ids[i] * 3 + 3), i * 3);
      same &&= after[i * 3] === before[i * 3] && after[i * 3 + 1] === before[i * 3 + 1] && after[i * 3 + 2] === before[i * 3 + 2];
    }
    return same ? null : { ids, before, after };
  }

  restore(step, which) {
    const places = step[which];
    for (let i = 0; i < step.ids.length; i++) this.P.set(places.subarray(i * 3, i * 3 + 3), step.ids[i] * 3);
    this.touch(step.ids, step.ids.length);
  }
}

/** `array` with room for `length` items, its first `kept` carried over. */
function grownCopy(array, length, kept) {
  if (array.length >= length) return array;
  const more = new array.constructor(Math.max(length, array.length * 2));
  more.set(array.subarray(0, kept));
  return more;
}

/** Each welded vertex's neighbours along the triangles' edges, once each. */
function neighbours(count, tri, faces) {
  const seen = new Uint32Array(count);
  const pass = (add) => {
    seen.fill(0);
    for (let u = 0; u < count; u++) {
      for (let k = faces.start[u]; k < faces.start[u + 1]; k++) {
        const f = faces.list[k] * 3;
        for (let c = 0; c < 3; c++) {
          const w = tri[f + c];
          if (w === u || seen[w] === u + 1) continue;
          seen[w] = u + 1;
          add(u, w);
        }
      }
    }
  };
  return lists(count, pass);
}
