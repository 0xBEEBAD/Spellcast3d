// Sculpting a model's shape: the Smooth and Sharpen brushes of the 3D stage (sculpt3d.js puts them on the viewer).
// No three.js and no page here: a model is its position, normal and index arrays, changed in place.
//
// The render vertices are welded by position first (a GLB repeats a vertex on every UV seam), so a seam never opens:
// the brushes move the welded vertices, and sync() writes each to all its copies. A dab takes every vertex inside the
// brush's sphere, whatever it is joined to: a generated model is often a shell with an inner wall just under its
// surface, and a surface moved alone would sink through it. Each vertex is still moved by its own neighbours only.
//
// Smooth is the surface's own diffusion: every vertex of the dab goes towards the mean of its neighbours, the
// further the stronger the brush, and a dab is put together so that what bulges keeps its size while the creases on
// it go (smooth). Nothing holds a vertex to a line: held to its normal, neighbours cross at creases and triangles
// fold over, and what little a vertex slides over the surface instead (a fraction of an edge) the texture does not
// show. How far a dab smooths follows the brush's size, on a dense and on a light mesh alike.
// Sharpen (sharpen.js) finds the two faces that meet under the pointer, fits each as a surface that may curve along
// the edge, and moves only the rounded strip between them onto those surfaces: a crisp edge whose line stays the
// clean curve it was, flat or curved faces left as they are, nothing where there is no edge.
//
// The pointer finds the surface with a tree of boxes over the triangles (RayTree), kept exact after every dab.

import { sharpenDab } from './sharpen.js';

const LEAF = 8;                 // triangles per leaf of the ray tree
const BLOCK = 256;              // sync() tells which render vertices changed in runs of blocks this long, ...
const RANGES = 24;              // ... in at most this many runs (more: one run from the first to the last)
const SMOOTH_REACH = [0.3, 0.72]; // a dab smooths over this share of the brush's radius: at the least strength, at the most
const SMOOTH_KEEPS = 4;         // how sharply a dab tells what is narrower than that (it goes) from what is wider (it stays)
const SMOOTH_WORK = 1_000_000;  // ... as far as this many vertices times terms of its series allow (about 35 ms)
const SMOOTH_TERMS = 160;       // the most terms of the series, and where it is cut: at terms under ...
const SMOOTH_EXACT = 1e-3;      // ... this share of its largest
const SHARPEN_READS = [1, 0.6, 0.36];   // Sharpen reads the edge in these shares of the brush's radius, the first that holds one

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
    this.climb = new Uint32Array(256);                // the boxes fitted last, whose parents are next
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
    const { placeOf, leaves, refitted, above } = this;
    const round = ++this.round;
    let climb = this.climb;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const leaf = Math.floor(placeOf[triangles[i]] / LEAF);
      if (refitted[leaf] === round) continue;
      refitted[leaf] = round;
      this.fitLeaf(leaf);
      climb = this.climb = grownCopy(climb, n + 1, n);
      climb[n++] = leaves - 1 + leaf;
    }
    // The boxes above, a level at a time: each once, after everything under it.
    while (n && climb[0] > 0) {
      let parents = 0;
      for (let i = 0; i < n; i++) {
        const parent = (climb[i] - 1) >> 1;
        if (above[parent] === round) continue;
        above[parent] = round;
        this.fitNode(parent);
        climb[parents++] = parent;
      }
      n = parents;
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
    this.strokeAt = new Uint32Array(count);       // ... and where in strokeOld each of them is
    this.strokeStamp = 0;
    const all = new Uint32Array(count);
    for (let u = 0; u < count; u++) all[u] = u;
    this.renormal(all, count);
    this.tree = new RayTree(this.P, tri);
    this.hit = { t: 0 };
    // The file's own places and normals: a vertex whose surroundings are back where the file has them (a stroke
    // taken back) gets the file's normal again, not one worked out here.
    this.made = this.P.slice();
    this.madeNormal = normal ? normal.slice() : null;
    this.blocks = new Uint8Array(Math.ceil(position.length / 3 / BLOCK) + 1);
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
      this.strokeAt[u] = this.strokeCount;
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
   * Writes what moved since the last call into the model's own arrays -> {first, last, ranges}: the render
   * vertices to send to the graphics card (inclusive; ranges: the same as a few runs [first, last], for a card that
   * takes them), or null when nothing moved.
   */
  sync() {
    const { P, N, made, madeNormal, position, normal, moved, blocks } = this;
    const { start, list } = this.copies;
    const near = this.near;
    if (!this.movedCount) return null;
    let first = Infinity;
    let last = -1;
    for (let i = 0; i < this.movedCount; i++) {
      const id = moved[i];
      const u = id * 3;
      // As the file has it, with every neighbour as the file has it: the file's own normals.
      let asMade = !!madeNormal && P[u] === made[u] && P[u + 1] === made[u + 1] && P[u + 2] === made[u + 2];
      for (let k = near.start[id]; asMade && k < near.start[id + 1]; k++) {
        const w = near.list[k] * 3;
        asMade = P[w] === made[w] && P[w + 1] === made[w + 1] && P[w + 2] === made[w + 2];
      }
      for (let k = start[id]; k < start[id + 1]; k++) {
        const v = list[k] * 3;
        position[v] = P[u];
        position[v + 1] = P[u + 1];
        position[v + 2] = P[u + 2];
        if (normal) {
          normal[v] = asMade ? madeNormal[v] : N[u];
          normal[v + 1] = asMade ? madeNormal[v + 1] : N[u + 1];
          normal[v + 2] = asMade ? madeNormal[v + 2] : N[u + 2];
        }
        blocks[Math.floor(list[k] / BLOCK)] = 1;
        if (list[k] < first) first = list[k];
        if (list[k] > last) last = list[k];
      }
    }
    this.movedCount = 0;
    const ranges = [];
    const end = position.length / 3 - 1;
    for (let b = Math.floor(first / BLOCK), to = Math.floor(last / BLOCK); b <= to; b++) {
      if (!blocks[b]) continue;
      const from = b;
      while (b <= to && blocks[b]) blocks[b++] = 0;
      ranges.push([Math.max(first, from * BLOCK), Math.min(last, end, b * BLOCK - 1)]);
    }
    return { first, last, ranges: ranges.length > RANGES ? [[first, last]] : ranges };
  }

  /** The mean edge length around the dab's vertices. */
  edgeLength() {
    const { P, ids, size } = this;
    const { start, list } = this.near;
    let sum = 0;
    let edges = 0;
    for (let i = 0; i < size; i++) {
      const u = ids[i];
      for (let k = start[u]; k < start[u + 1]; k++) {
        const w = list[k] * 3;
        sum += Math.hypot(P[w] - P[u * 3], P[w + 1] - P[u * 3 + 1], P[w + 2] - P[u * 3 + 2]);
      }
      edges += start[u + 1] - start[u];
    }
    return edges ? sum / edges : 0;
  }

  /**
   * One dab of the Smooth brush: -> how many vertices it moved. strength 0..1: how far over the surface it evens
   * things out, from SMOOTH_REACH[0] of the brush's radius to SMOOTH_REACH[1].
   *
   * Smoothing for a time t takes every vertex towards its neighbours' mean, again and again; it also shrinks
   * whatever bulges, a pauldron as much as a crease on it. So a dab keeps of every ripple 1 - (1 - e)^SMOOTH_KEEPS,
   * with e what smoothing for t leaves of it: of a crease, which goes at once, nothing; of a bulge wider than the
   * reach, which a little smoothing moves in step with its length, nearly all. That is one fixed function of the
   * "towards the neighbours' mean" step, and it is worked out as a short series in that step (Chebyshev's) instead
   * of pass by pass: a reach of n edges costs about n steps, not n squared. Because the step is the same for every
   * vertex and never looks at the shape, a dab only ever takes ripples away, however often a place is gone over.
   */
  smooth(centre, radius, strength) {
    const size = this.region(centre, radius);
    const edge = this.edgeLength();
    if (!size || !(edge > 0)) return 0;
    const share = SMOOTH_REACH[0] * (SMOOTH_REACH[1] / SMOOTH_REACH[0]) ** Math.min(1, Math.max(0, strength));
    // t, in whole steps to the neighbours' mean: a step spreads a vertex over about an edge / sqrt(2). (In
    // sixteenths of a doubling: a stroke's dabs then share one series.)
    const time = 2 ** (Math.round(Math.log2(2 * ((share * radius) / edge) ** 2) * 16) / 16);
    const { terms, c } = this.series(time, Math.floor(2 ** (Math.floor(Math.log2(SMOOTH_WORK / size) * 4) / 4)));
    this.remember();
    const { P, ids, weight } = this;
    const { start, list } = this.near;
    const all = this.count * 3;
    // The series' three running terms, for every vertex of the model: zero outside the dab, and left zero.
    let a = this.termA || (this.termA = new Float32Array(all));
    let b = this.termB || (this.termB = new Float32Array(all));
    let next = this.termC || (this.termC = new Float32Array(all));
    const sum = this.next = grown(this.next, size * 3);
    // What one step would move each vertex by (its neighbours outside the dab stay where they are) ...
    for (let i = 0; i < size; i++) {
      const u = ids[i] * 3;
      const from = start[ids[i]], to = start[ids[i] + 1];
      let x = 0, y = 0, z = 0;
      for (let k = from; k < to; k++) {
        const w = list[k] * 3;
        x += P[w]; y += P[w + 1]; z += P[w + 2];
      }
      const n = to - from;
      const by = n ? weight[i] : 0;
      a[u] = (P[u] - x / n || 0) * by; a[u + 1] = (P[u + 1] - y / n || 0) * by; a[u + 2] = (P[u + 2] - z / n || 0) * by;
      sum[i * 3] = c[0] * a[u]; sum[i * 3 + 1] = c[0] * a[u + 1]; sum[i * 3 + 2] = c[0] * a[u + 2];
    }
    // ... and the series in the step itself, taken of that: term j is twice the step of term j - 1, less term j - 2.
    for (let j = 1; j <= terms; j++) {
      const twice = j === 1 ? 1 : 2;
      for (let i = 0; i < size; i++) {
        const u = ids[i] * 3;
        const from = start[ids[i]], to = start[ids[i] + 1];
        let x = 0, y = 0, z = 0;
        for (let k = from; k < to; k++) {
          const w = list[k] * 3;
          x += a[w]; y += a[w + 1]; z += a[w + 2];
        }
        const n = to - from || 1;
        const by = weight[i];
        const tx = (a[u] - (a[u] - x / n) * by) * twice - (j === 1 ? 0 : b[u]);
        const ty = (a[u + 1] - (a[u + 1] - y / n) * by) * twice - (j === 1 ? 0 : b[u + 1]);
        const tz = (a[u + 2] - (a[u + 2] - z / n) * by) * twice - (j === 1 ? 0 : b[u + 2]);
        next[u] = tx; next[u + 1] = ty; next[u + 2] = tz;
        sum[i * 3] += c[j] * tx; sum[i * 3 + 1] += c[j] * ty; sum[i * 3 + 2] += c[j] * tz;
      }
      [b, a, next] = [a, next, b];
    }
    for (let i = 0; i < size; i++) {
      const u = ids[i] * 3;
      P[u] -= sum[i * 3]; P[u + 1] -= sum[i * 3 + 1]; P[u + 2] -= sum[i * 3 + 2];
      a[u] = a[u + 1] = a[u + 2] = b[u] = b[u + 1] = b[u + 2] = next[u] = next[u + 1] = next[u + 2] = 0;
    }
    this.touch(ids, size);
    return size;
  }

  /**
   * The series of smooth(), for a smoothing time `time` (in steps) cut down until it has at most `most` terms:
   * {terms, c: its coefficients c[0 .. terms]}. With "step" a number L between 0 and 2 (how strongly a ripple is
   * pulled flat by one step), a dab moves the ripple by (1 - exp(-time * L))^SMOOTH_KEEPS / L of what one step
   * would: that function, as Chebyshev polynomials in 1 - L.
   */
  series(time, most) {
    const kept = this.seriesKept || (this.seriesKept = { time: -1, most: -1, terms: 0, c: new Float64Array(SMOOTH_TERMS + 1) });
    if (kept.time === time && kept.most === most) return kept;
    kept.time = time;
    kept.most = most;
    const value = new Float64Array(SMOOTH_TERMS + 1);
    for (let t = time; ; ) {
      const points = Math.min(SMOOTH_TERMS, Math.ceil(4 * Math.sqrt(t)) + 12);
      for (let m = 0; m < points; m++) {
        const step = 1 - Math.cos((Math.PI * (m + 0.5)) / points);
        value[m] = step > 1e-12 ? (-Math.expm1(-t * step)) ** SMOOTH_KEEPS / step : 0;
      }
      let largest = 0;
      for (let j = 0; j < points; j++) {
        let x = 0;
        for (let m = 0; m < points; m++) x += value[m] * Math.cos((Math.PI * j * (m + 0.5)) / points);
        kept.c[j] = (x * (j ? 2 : 1)) / points;
        largest = Math.max(largest, Math.abs(kept.c[j]));
      }
      let terms = points - 1;
      while (terms > 0 && Math.abs(kept.c[terms]) < SMOOTH_EXACT * largest) terms--;
      kept.terms = terms;
      if (terms <= Math.max(1, most)) return kept;
      t *= Math.min(0.8, (Math.max(1, most) / terms) ** 2);      // too long for this dab: a shorter time
    }
  }

  /**
   * One dab of the Sharpen brush (sharpen.js): -> how many vertices it moved (none where it finds no edge between
   * two faces). strength 0..1: how much of the way a dab takes the rounded strip. The edge is read in the brush's
   * whole sphere first. A large brush often holds more than one edge - a corner, a step, a second edge - and no
   * clean pair of faces; it is then read in a smaller sphere round the pointer: the brush sharpens the edge it is
   * on. What a brush takes for a face goes by its size: a face beside the edge narrower than about four tenths of
   * the radius is rounding to it, and the two faces round it close over it (a smaller brush keeps it).
   */
  sharpen(centre, radius, strength) {
    for (const share of SHARPEN_READS) {
      const moved = sharpenDab(this, centre, radius * share, strength);
      if (moved) return moved;
    }
    return 0;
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
