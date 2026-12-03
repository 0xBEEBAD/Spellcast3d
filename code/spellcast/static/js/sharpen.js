// One dab of the Sharpen brush (sculpt.js lays it on a SculptMesh): a soft edge between two faces is made crisp, and
// the edge's LINE stays the clean curve it was - also along a curved edge, and however often it is gone over.
//
// What a dab does:
//   1  The surface under the pointer: the triangle the centre lies on, and every triangle joined to it through the
//      dab's vertices. (A model's inner wall is another piece: it is left alone.)
//   2  The edge's direction: where two faces meet, all their normals lie in one plane, and the direction they do
//      not turn in is the edge's - the last axis of the normals' second moments. Its sizes are the first test: a
//      flat does not bend at all, a dome or a corner bends both ways.
//   3  The two sides: across the edge each normal is one angle; the two highest peaks of those angles are the
//      faces, and they must stand out of what lies between them (a rod's angles are spread evenly).
//   4  Each side as a surface that is straight across the edge and may curve along it, fitted to its triangles'
//      middles and slopes. A plane will not do: fitted to a curved face it is the face's chord, and the line where
//      two planes meet is straight - a dab that lays an arc on them bends it, and the next dab reads the bent arc.
//   5  The crease is where the two surfaces meet: a smooth curve by construction.
//   6  Only the rounded strip round the crease moves, onto its side's surface; the faces beside it are what the
//      fit reads and stay as they are, so the next dab reads the same faces and nothing feeds back. A vertex of an
//      edge that crosses the crease slides onto the crease (less than half an edge), so that the crease runs
//      through vertices.
// Gone over again, the strip lies on both surfaces, the fit finds the same surfaces, and nothing moves.

const BEND = [0.004, 0.010];     // the normals' middle moment (of a sum of 1): no edge below the first, a full one above the second (two faces 7 and 11.5 degrees apart)
const BOTH_WAYS = [0.45, 0.25];  // the last moment over the middle one: no edge above the first (a dome, a corner), a full one below the second
const BETWEEN = [0.5, 0.25];     // what lies between the two sides' angles, against the sides' own peaks: no edge above the first, a full one below the second
const HOLDS = [0.015, 0.04];     // the weaker side's fitting triangles, as a share of the surface under the brush: none below, full above
const UNDER = [0.75, 0.5];       // the crease's distance from the brush's middle, in radii: none beyond the first, full within the second
const KINK = [6, 10];            // degrees between the two sides at the crease: none below, full above
const STRIP = [1.25, 3, 0.5];    // the strip's half-width: at least this many edges, this many times the rounded triangles' mean distance from the crease, at most this share of the radius
const CURVE_HOLD = [0.0002, 0.25];   // a side's curvature is held back by this share of the fit's weight, plus this much over the number of triangles
const FIRST_FIT = [0.06, 2.5, 6];    // the first fit reads triangles within this share of the sides' angle of their side's peak (at least, at most: degrees)
const FITS_WELL = [0.1, 0.05, 0.12];     // the next fits those that fit this well: this share of tan(half the angle) (at least, at most), as a slope
const UNREAD = [0.5, 1];         // ... and none nearer the crease than the first of these, in strip half-widths (in full from the second): the strip that moves is not read
const FITS = 3;                  // fits
const OTHER_FACE = [0.3, 0.05];  // a triangle is of the two sides while its angle is no further outside theirs than this share of it, plus this (radians); a vertex with any other triangle stays
const ALONG = 1;                 // a vertex further along the edge than both sides' fitting triangles reach, by more than this many edges, stays (the end of an edge)
const ONTO_CREASE = 0.5;         // a vertex slides onto the crease when it is nearer to it than this share of the crossing edge's reach across
const PULL = [0.25, 1];          // how much of the way one dab takes a vertex at the brush's middle (least strength, most)
const STEP = [0.35, 0.84];       // ... never further in one dab than this share of an edge, ...
const STROKE = [1, 3];           // ... nor in one stroke than this many edges
const THERE = 0.03;              // a vertex this near its place is there: in edges, at a right angle (less at a shallower one)

// A triangle of the dab, as numbers: its normal (3), its middle - across the edge, along it, outward, in radii (3) -,
// its slopes across and along (2), then:
const AREA = 8;
const COUNTS = 9;                // how much it counts: its area, less only near the brush's rim
const ANGLE = 10;                // its normal's angle across the edge
const SIDE = 11;                 // 0 / 1; -1: not of the surface under the pointer
const FITTED = 12;               // how much the last fit read it
const EACH = 13;
const BINS = 90;                 // the angles' histogram, over half a turn

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a || 1e-30)));
  return t * t * (3 - 2 * t);
};
const roomFor = (array, length) => (array.length >= length ? array : new array.constructor(Math.max(length, array.length * 2)));

/** The axes of a symmetric 3 x 3 matrix [xx, xy, xz, yy, yz, zz]: their sizes into `sizes` (largest first), the axes into `axes` (rows). */
function axesOf(a, sizes, axes, A, V) {
  A.set([a[0], a[1], a[2], a[1], a[3], a[4], a[2], a[4], a[5]]);
  V.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  for (let sweep = 0; sweep < 12; sweep++) {
    if (Math.abs(A[1]) + Math.abs(A[2]) + Math.abs(A[5]) < 1e-14) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        const apq = A[p * 3 + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (A[q * 3 + q] - A[p * 3 + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = A[k * 3 + p], akq = A[k * 3 + q];
          A[k * 3 + p] = c * akp - s * akq; A[k * 3 + q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = A[p * 3 + k], aqk = A[q * 3 + k];
          A[p * 3 + k] = c * apk - s * aqk; A[q * 3 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[k * 3 + p], vkq = V[k * 3 + q];
          V[k * 3 + p] = c * vkp - s * vkq; V[k * 3 + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => A[j * 4] - A[i * 4]);
  for (let k = 0; k < 3; k++) {
    sizes[k] = A[order[k] * 4];
    axes[k * 3] = V[order[k]]; axes[k * 3 + 1] = V[3 + order[k]]; axes[k * 3 + 2] = V[6 + order[k]];
  }
}

/** Solves M x = y (n x n, row by row, changed in place) -> x in y; false when it has no one answer. */
function solve(M, y, n) {
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[pivot * n + c])) pivot = r;
    if (!(Math.abs(M[pivot * n + c]) > 1e-14)) return false;
    if (pivot !== c) {
      for (let k = 0; k < n; k++) [M[c * n + k], M[pivot * n + k]] = [M[pivot * n + k], M[c * n + k]];
      [y[c], y[pivot]] = [y[pivot], y[c]];
    }
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / M[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
      y[r] -= f * y[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let v = y[r];
    for (let k = r + 1; k < n; k++) v -= M[r * n + k] * y[k];
    y[r] = v / M[r * n + r];
  }
  return true;
}

/** What a mesh keeps for its dabs (made with the first). */
function scratch(m) {
  return {
    inDab: new Uint32Array(m.count),               // the dab that last held a vertex (region() marks more than it takes)
    share: new Float32Array(m.count),              // ... and its share of the brush then
    place: new Int32Array(m.count),                // ... and its place among the surface's vertices
    slot: new Int32Array(m.triangles).fill(-1),    // triangle -> its place among the dab's (-1: none)
    own: new Uint32Array(2048),                    // the dab's triangles
    T: new Float64Array(EACH * 2048),              // ... as numbers (EACH each)
    queue: new Uint32Array(2048),                  // the vertices of the surface under the pointer
    V: new Float64Array(4 * 1024),                 // ... across, along, outward (radii), and across from the crease (NaN: it stays)
    peaks: new Float64Array(BINS + 8),
    evened: new Float64Array(BINS),
    surface: [new Float64Array(6), new Float64Array(6)],     // the two sides: height = a + b s + c t + d t t + e s t + f s t t
    apart: new Float64Array(6),                    // ... and their difference
    M: new Float64Array(36), y: new Float64Array(6), basis: new Float64Array(6), bs: new Float64Array(6), bt: new Float64Array(6),
    moments: new Float64Array(6), sizes: new Float64Array(3), axes: new Float64Array(9), A: new Float64Array(9), R: new Float64Array(9),
  };
}

const height = (c, s, t) => c[0] + c[1] * s + c[2] * t + c[3] * t * t + c[4] * s * t + c[5] * s * t * t;

/**
 * One dab of Sharpen on the mesh `m` (sculpt.js SculptMesh) in the sphere (centre, radius): -> how many vertices it
 * moved (0 where it finds no edge between two faces under the pointer). strength 0..1: PULL.
 */
export function sharpenDab(m, centre, radius, strength) {
  const size = m.region(centre, radius);
  if (size < 6) return 0;
  const kept = m.sharp || (m.sharp = scratch(m));
  const { P, tri, ids, weight, faces, near, listed } = m;
  const { inDab, share, place, slot } = kept;
  const dab = ++m.stamp;
  for (let i = 0; i < size; i++) {
    share[ids[i]] = weight[i];
    inDab[ids[i]] = dab;
  }
  const seen = m.faceSeen;
  const mark = ++m.stamp;
  let count = 0;
  for (let i = 0; i < size; i++) {
    for (let k = faces.start[ids[i]]; k < faces.start[ids[i] + 1]; k++) {
      const f = faces.list[k];
      if (seen[f] === mark) continue;
      seen[f] = mark;
      if (count === kept.own.length) {
        const more = new Uint32Array(count * 2);
        more.set(kept.own);
        kept.own = more;
      }
      slot[f] = count;
      kept.own[count++] = f;
    }
  }
  const own = kept.own;
  const done = (moved) => {
    for (let j = 0; j < count; j++) slot[own[j]] = -1;
    return moved;
  };
  const T = kept.T = roomFor(kept.T, count * EACH);
  const [cx, cy, cz] = centre;
  // The triangles: normal, middle, area, how much each counts; and the one the centre lies on.
  let seed = -1;
  let seedFar = Infinity;
  for (let j = 0; j < count; j++) {
    const f = own[j] * 3;
    const a = tri[f] * 3, b = tri[f + 1] * 3, c = tri[f + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const length = Math.hypot(nx, ny, nz);
    nx /= length || 1; ny /= length || 1; nz /= length || 1;
    let brush = 0;
    for (let k = 0; k < 3; k++) if (inDab[tri[f + k]] === dab) brush += share[tri[f + k]];
    const t = j * EACH;
    T[t] = nx; T[t + 1] = ny; T[t + 2] = nz;
    T[t + 3] = (P[a] + P[b] + P[c]) / 3; T[t + 4] = (P[a + 1] + P[b + 1] + P[c + 1]) / 3; T[t + 5] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
    T[t + AREA] = length;
    T[t + COUNTS] = length * Math.min(1, brush);
    T[t + SIDE] = -1;
    T[t + FITTED] = 0;
    if (!(length > 0)) continue;
    // How far the centre is from this triangle: off its plane, and outside its outline.
    const px = cx - P[a], py = cy - P[a + 1], pz = cz - P[a + 2];
    const d11 = e1x * e1x + e1y * e1y + e1z * e1z, d12 = e1x * e2x + e1y * e2y + e1z * e2z, d22 = e2x * e2x + e2y * e2y + e2z * e2z;
    const r1 = px * e1x + py * e1y + pz * e1z, r2 = px * e2x + py * e2y + pz * e2z;
    const det = d11 * d22 - d12 * d12 || 1e-300;
    const u = (r1 * d22 - r2 * d12) / det, v = (r2 * d11 - r1 * d12) / det;
    const far = Math.abs(px * nx + py * ny + pz * nz) + Math.max(0, -u, -v, u + v - 1) * Math.sqrt(Math.max(d11, d22));
    if (far < seedFar) {
      seedFar = far;
      seed = j;
    }
  }
  if (seed < 0) return done(0);
  // The surface under the pointer: every triangle joined to that one through the dab's vertices.
  const queue = kept.queue = roomFor(kept.queue, size + 3);
  const reached = ++m.stamp;
  let head = 0;
  let tail = 0;
  let surfaceTriangles = 1;
  T[seed * EACH + SIDE] = 0;
  for (let k = 0; k < 3; k++) {
    const u = tri[own[seed] * 3 + k];
    if (inDab[u] === dab && listed[u] !== reached) {
      listed[u] = reached;
      queue[tail++] = u;
    }
  }
  while (head < tail) {
    const u = queue[head++];
    for (let k = faces.start[u]; k < faces.start[u + 1]; k++) {
      const j = slot[faces.list[k]];
      if (T[j * EACH + SIDE] === 0 || !(T[j * EACH + AREA] > 0)) continue;
      T[j * EACH + SIDE] = 0;
      surfaceTriangles++;
      const f = faces.list[k] * 3;
      for (let c = 0; c < 3; c++) {
        const w = tri[f + c];
        if (inDab[w] === dab && listed[w] !== reached) {
          listed[w] = reached;
          queue[tail++] = w;
        }
      }
    }
  }
  const vertices = tail;                          // queue[0 .. vertices]: the dab's vertices on that surface
  if (surfaceTriangles < 8) return done(0);
  // Its outward direction, and the normals' second moments.
  let mx = 0, my = 0, mz = 0;
  let total = 0;
  const S = kept.moments.fill(0);
  for (let j = 0; j < count; j++) {
    const t = j * EACH;
    if (T[t + SIDE] !== 0) continue;
    const w = T[t + COUNTS];
    mx += T[t] * w; my += T[t + 1] * w; mz += T[t + 2] * w;
    S[0] += w * T[t] * T[t]; S[1] += w * T[t] * T[t + 1]; S[2] += w * T[t] * T[t + 2];
    S[3] += w * T[t + 1] * T[t + 1]; S[4] += w * T[t + 1] * T[t + 2]; S[5] += w * T[t + 2] * T[t + 2];
    total += w;
  }
  if (!(total > 0)) return done(0);
  for (let k = 0; k < 6; k++) S[k] /= total;
  const { sizes, axes } = kept;
  axesOf(S, sizes, axes, kept.A, kept.R);
  const bends = smoothstep(BEND[0], BEND[1], sizes[1]);
  const oneWay = 1 - smoothstep(BOTH_WAYS[1], BOTH_WAYS[0], sizes[2] / (sizes[1] || 1e-30));
  if (!(bends > 0) || !(oneWay > 0)) return done(0);
  // The frame: e along the edge, n outward, b across.
  const ex = axes[6], ey = axes[7], ez = axes[8];
  const ml = Math.hypot(mx, my, mz) || 1;
  mx /= ml; my /= ml; mz /= ml;
  let bx = ey * mz - ez * my, by = ez * mx - ex * mz, bz = ex * my - ey * mx;
  const bl = Math.hypot(bx, by, bz);
  if (!(bl > 1e-6)) return done(0);
  bx /= bl; by /= bl; bz /= bl;
  const nx = by * ez - bz * ey, ny = bz * ex - bx * ez, nz = bx * ey - by * ex;
  // Every triangle in that frame: its middle in radii, its slopes, its angle across the edge.
  for (let j = 0; j < count; j++) {
    const t = j * EACH;
    if (T[t + SIDE] !== 0) continue;
    const dn = T[t] * nx + T[t + 1] * ny + T[t + 2] * nz;
    const db = T[t] * bx + T[t + 1] * by + T[t + 2] * bz;
    const de = T[t] * ex + T[t + 1] * ey + T[t + 2] * ez;
    const x = T[t + 3] - cx, y = T[t + 4] - cy, z = T[t + 5] - cz;
    T[t + 3] = (x * bx + y * by + z * bz) / radius;
    T[t + 4] = (x * ex + y * ey + z * ez) / radius;
    T[t + 5] = (x * nx + y * ny + z * nz) / radius;
    if (!(dn > 0.1)) {                            // (seen edge on or from behind: no part of the edge)
      T[t + SIDE] = -1;
      continue;
    }
    T[t + 6] = -db / dn;
    T[t + 7] = -de / dn;
    T[t + ANGLE] = Math.atan2(db, dn);
  }
  // The two sides: the two highest peaks among the angles (the faces; the rounded strip between them is spread
  // thin), each then centred by a narrow window.
  const BIN = Math.PI / BINS;
  const peaks = kept.peaks.fill(0);
  for (let j = 0; j < count; j++) {
    const t = j * EACH;
    if (T[t + SIDE] < 0) continue;
    peaks[Math.min(BINS - 1, Math.max(0, Math.floor((T[t + ANGLE] + Math.PI / 2) / BIN))) + 4] += T[t + COUNTS];
  }
  const evened = kept.evened;
  let first = 0;
  for (let k = 0; k < BINS; k++) {
    evened[k] = peaks[k + 2] + 2 * peaks[k + 3] + 3 * peaks[k + 4] + 2 * peaks[k + 5] + peaks[k + 6];
    if (evened[k] > evened[first]) first = k;
  }
  const gap = Math.max(3, Math.round((KINK[0] * Math.PI) / 180 / BIN));
  let second = -1;
  for (let k = 0; k < BINS; k++) {
    if (Math.abs(k - first) < gap) continue;
    const peak = evened[k] >= evened[Math.max(0, k - 1)] && evened[k] >= evened[Math.min(BINS - 1, k + 1)];     // (not the first one's slope)
    if (peak && (second < 0 || evened[k] > evened[second])) second = k;
  }
  if (second < 0 || !(evened[second] > 0)) return done(0);
  const low = Math.min(first, second), high = Math.max(first, second);
  let side0 = (low + 0.5) * BIN - Math.PI / 2, side1 = (high + 0.5) * BIN - Math.PI / 2;
  for (const window of [0.07, 0.05, 0.05]) {
    let a0 = 0, w0 = 0, a1 = 0, w1 = 0;
    for (let j = 0; j < count; j++) {
      const t = j * EACH;
      if (T[t + SIDE] < 0) continue;
      let w = T[t + COUNTS] * Math.exp(-((T[t + ANGLE] - side0) ** 2) / (2 * window * window));
      a0 += T[t + ANGLE] * w; w0 += w;
      w = T[t + COUNTS] * Math.exp(-((T[t + ANGLE] - side1) ** 2) / (2 * window * window));
      a1 += T[t + ANGLE] * w; w1 += w;
    }
    if (w0 > 0) side0 = a0 / w0;
    if (w1 > 0) side1 = a1 / w1;
  }
  const apart = side1 - side0;
  if (!(apart > (KINK[0] * Math.PI) / 180)) return done(0);
  let valley = 0, bins = 0, least = Infinity;
  for (let k = low + 1; k < high; k++) {
    least = Math.min(least, evened[k]);
    if (k >= low + 3 && k <= high - 3) {
      valley += evened[k];
      bins++;
    }
  }
  const between = (bins >= 2 ? valley / bins : Number.isFinite(least) ? least : 0) / Math.min(evened[first], evened[second]);
  const distinct = 1 - smoothstep(BETWEEN[1], BETWEEN[0], between);
  if (!(distinct > 0)) return done(0);
  const split = (side0 + side1) / 2;
  for (let j = 0; j < count; j++) {
    const t = j * EACH;
    if (T[t + SIDE] >= 0) T[t + SIDE] = T[t + ANGLE] < split ? 0 : 1;
  }
  // Each side as a surface, fitted to middles and slopes; from the second fit on by how well each triangle fits
  // (the rounded strip does not), and without the strip that moves.
  const { surface, M, y, basis, bs, bt } = kept;
  const edge = m.edgeLength();
  const lambda = edge / radius;                   // a slope off by 1 counts as a height off by an edge
  const tolerance = Math.min(FITS_WELL[2], Math.max(FITS_WELL[1], FITS_WELL[0] * Math.tan(apart / 2)));
  const window = Math.min((FIRST_FIT[2] * Math.PI) / 180, Math.max((FIRST_FIT[1] * Math.PI) / 180, FIRST_FIT[0] * apart));
  const d = kept.apart;
  /** Where the two surfaces meet, across the edge, at `t` along it (NaN where they run side by side). */
  const crease = (t) => {
    const c1 = d[1] + d[4] * t + d[5] * t * t;
    return Math.abs(c1) > 0.3 * Math.abs(d[1]) ? -(d[0] + d[2] * t + d[3] * t * t) / c1 : NaN;
  };
  let B = 0;                                      // the strip's half-width, in radii
  let fitted0 = 0, fitted1 = 0;
  for (let round = 0; round < FITS; round++) {
    for (let k = 0; k < 2; k++) {
      M.fill(0);
      y.fill(0);
      const c = surface[k];
      const peak = k ? side1 : side0;
      let weightSum = 0, read = 0, plain = 0;
      for (let j = 0; j < count; j++) {
        const t = j * EACH;
        if (T[t + SIDE] !== k) continue;
        const s = T[t + 3], tt = T[t + 4], h = T[t + 5], hs = T[t + 6], ht = T[t + 7];
        let w;
        if (round === 0) w = T[t + COUNTS] * Math.exp(-((T[t + ANGLE] - peak) ** 2) / (2 * window * window));
        else {
          const fs = c[1] + c[4] * tt + c[5] * tt * tt, ft = c[2] + 2 * c[3] * tt + c[4] * s + 2 * c[5] * s * tt;
          const off2 = ((h - height(c, s, tt)) / lambda) ** 2 + (hs - fs) ** 2 + (ht - ft) ** 2;
          // The strip that moves is not read (else each dab reads what the last left half-way, always inside
          // the faces, and the sides sink dab by dab).
          w = T[t + COUNTS] * Math.exp(-off2 / (2 * tolerance * tolerance)) * smoothstep(UNREAD[0] * B, UNREAD[1] * B, Math.abs(s - crease(tt)));
        }
        plain += w;
        T[t + FITTED] = w > 0 ? w : 0;
        if (!(w > 0)) continue;
        weightSum += w;
        if (w > 0.3 * T[t + COUNTS]) read++;
        basis[0] = 1; basis[1] = s; basis[2] = tt; basis[3] = tt * tt; basis[4] = s * tt; basis[5] = s * tt * tt;
        bs[0] = 0; bs[1] = 1; bs[2] = 0; bs[3] = 0; bs[4] = tt; bs[5] = tt * tt;
        bt[0] = 0; bt[1] = 0; bt[2] = 1; bt[3] = 2 * tt; bt[4] = s; bt[5] = 2 * s * tt;
        const wl = w * lambda * lambda;
        for (let r = 0; r < 6; r++) {
          for (let q = r; q < 6; q++) M[r * 6 + q] += w * basis[r] * basis[q] + wl * (bs[r] * bs[q] + bt[r] * bt[q]);
          y[r] += w * basis[r] * h + wl * (bs[r] * hs + bt[r] * ht);
        }
      }
      if (!(weightSum > 0) || read < 3) return done(0);
      for (let r = 0; r < 6; r++) for (let q = 0; q < r; q++) M[r * 6 + q] = M[q * 6 + r];
      for (let r = 3; r < 6; r++) M[r * 7] += (CURVE_HOLD[0] + CURVE_HOLD[1] / read) * weightSum;
      if (k) fitted1 = plain;
      else fitted0 = plain;
      if (!solve(M, y, 6)) return done(0);
      c.set(y);
    }
    for (let q = 0; q < 6; q++) d[q] = surface[0][q] - surface[1][q];
    if (!(Math.abs(d[1]) > 1e-4)) return done(0);
    // The strip's half-width: how far from the crease the triangles lie whose angles are not their side's.
    let sum = 0, by2 = 0;
    for (let j = 0; j < count; j++) {
      const t = j * EACH;
      const k = T[t + SIDE];
      if (k < 0) continue;
      const way = (T[t + ANGLE] - side0) / apart;
      if (way < -0.25 || way > 1.25) continue;
      const off = Math.min(1, Math.abs(T[t + ANGLE] - (k ? side1 : side0)) / (0.25 * apart));
      const far = Math.abs(T[t + 3] - crease(T[t + 4]));
      if (!(far < 0.75)) continue;
      sum += T[t + COUNTS] * off * far;
      by2 += T[t + COUNTS] * off;
    }
    B = Math.min(STRIP[2], Math.max(STRIP[0] * lambda, by2 > 0 ? (STRIP[1] * sum) / by2 : 0));
  }
  const creaseHere = crease(0);
  if (!Number.isFinite(creaseHere)) return done(0);
  const under = 1 - smoothstep(UNDER[1], UNDER[0], Math.abs(creaseHere));
  if (!(under > 0)) return done(0);
  const kink = Math.abs(Math.atan(surface[0][1]) - Math.atan(surface[1][1]));
  const sharp = smoothstep((KINK[0] * Math.PI) / 180, (KINK[1] * Math.PI) / 180, kink);
  if (!(sharp > 0)) return done(0);
  // Which side lies where, how far along the edge each side's fitting triangles reach, and that both hold a share.
  let s0 = 0, w0 = 0, s1 = 0, w1 = 0, all = 0;
  let from0 = Infinity, to0 = -Infinity, from1 = Infinity, to1 = -Infinity;
  for (let j = 0; j < count; j++) {
    const t = j * EACH;
    if (T[t + SIDE] < 0) continue;
    all += T[t + COUNTS];
    const fits = T[t + FITTED] > 0.3 * T[t + COUNTS];
    if (T[t + SIDE] === 0) {
      s0 += T[t + 3] * T[t + FITTED]; w0 += T[t + FITTED];
      if (fits) { from0 = Math.min(from0, T[t + 4]); to0 = Math.max(to0, T[t + 4]); }
    } else {
      s1 += T[t + 3] * T[t + FITTED]; w1 += T[t + FITTED];
      if (fits) { from1 = Math.min(from1, T[t + 4]); to1 = Math.max(to1, T[t + 4]); }
    }
  }
  if (!(w0 > 0) || !(w1 > 0) || !(Math.abs(s0 / w0 - s1 / w1) > 0.1)) return done(0);
  const lowSide = s0 / w0 < s1 / w1 ? 0 : 1;      // the side on the -s side of the crease
  const alongFrom = Math.max(from0, from1) - ALONG * lambda, alongTo = Math.min(to0, to1) + ALONG * lambda;
  const both = smoothstep(HOLDS[0], HOLDS[1], Math.min(fitted0, fitted1) / (all || 1));
  if (!(both > 0)) return done(0);
  m.remember();
  // The move. A vertex is the edge's when every triangle at it is of the two sides (or of the strip between them).
  const firm = Math.min(1, Math.max(0, strength));
  const pull = (PULL[0] + (PULL[1] - PULL[0]) * firm) * bends * oneWay * distinct * both * under * sharp;
  const limit = (STEP[0] + (STEP[1] - STEP[0]) * firm) * edge;
  const most = (STROKE[0] + (STROKE[1] - STROKE[0]) * firm) * edge;
  const began = m.strokeOld;                      // (null outside a stroke)
  const strokeAt = m.strokeAt;
  const there = THERE * edge * Math.min(1, Math.tan(kink / 2));
  const V = kept.V = roomFor(kept.V, vertices * 4);
  const slack = OTHER_FACE[0] * apart + OTHER_FACE[1];
  for (let i = 0; i < vertices; i++) {
    const u = queue[i];
    let ours = true;
    for (let k = faces.start[u]; ours && k < faces.start[u + 1]; k++) {
      const t = slot[faces.list[k]] * EACH;
      if (T[t + AREA] > 0) ours = T[t + SIDE] >= 0 && T[t + ANGLE] > side0 - slack && T[t + ANGLE] < side1 + slack;
    }
    const x = P[u * 3] - cx, yv = P[u * 3 + 1] - cy, z = P[u * 3 + 2] - cz;
    const s = (x * bx + yv * by + z * bz) / radius, t = (x * ex + yv * ey + z * ez) / radius;
    V[i * 4] = s; V[i * 4 + 1] = t; V[i * 4 + 2] = (x * nx + yv * ny + z * nz) / radius;
    V[i * 4 + 3] = ours && t >= alongFrom && t <= alongTo ? s - crease(t) : NaN;
    place[u] = i;
  }
  const next = m.next = roomFor(m.next, vertices * 3);
  let moved = 0;
  for (let i = 0; i < vertices; i++) {
    const u = queue[i];
    next[i * 3] = P[u * 3]; next[i * 3 + 1] = P[u * 3 + 1]; next[i * 3 + 2] = P[u * 3 + 2];
    const across = V[i * 4 + 3];
    if (!Number.isFinite(across)) continue;
    const far = Math.abs(across) / (B || 1e-30);
    const strip = far <= 1 ? 1 : far >= 2 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * (far - 1));
    // (the brush's share squared: a vertex follows the dabs it is in the middle of, whose surfaces fit it best)
    const reach = share[u] * share[u] * pull * strip;
    if (!(reach > 0)) continue;
    let s = V[i * 4];
    const t = V[i * 4 + 1];
    // Onto the crease, when this vertex is the nearer end of an edge that crosses it.
    let onto = false;
    for (let k = near.start[u]; !onto && k < near.start[u + 1]; k++) {
      const w = near.list[k];
      if (listed[w] !== reached) continue;
      const other = V[place[w] * 4 + 3];
      onto = Number.isFinite(other) && other * across < 0 && Math.abs(across) <= ONTO_CREASE * (Math.abs(across) + Math.abs(other));
    }
    let target;
    if (onto) {
      s -= across;
      target = (height(surface[0], s, t) + height(surface[1], s, t)) / 2;
    } else target = height(surface[across < 0 ? lowSide : 1 - lowSide], s, t);
    let ms = (s - V[i * 4]) * radius, mh = (target - V[i * 4 + 2]) * radius;
    // What is within `there` of its place stays, and the rest goes that much less far: gone over again and again,
    // a finished edge is not moved at all.
    const whole = Math.hypot(ms, mh);
    if (!(whole > there)) continue;
    ms *= (1 - there / whole) * reach;
    mh *= (1 - there / whole) * reach;
    let x = bx * ms + nx * mh, yv = by * ms + ny * mh, z = bz * ms + nz * mh;
    const length = Math.hypot(x, yv, z);
    if (length > limit) {
      x *= limit / length; yv *= limit / length; z *= limit / length;
    }
    x += P[u * 3]; yv += P[u * 3 + 1]; z += P[u * 3 + 2];
    if (began) {
      const at = strokeAt[u] * 3;
      const gone = Math.hypot(x - began[at], yv - began[at + 1], z - began[at + 2]);
      if (gone > most) {
        x = began[at] + ((x - began[at]) * most) / gone;
        yv = began[at + 1] + ((yv - began[at + 1]) * most) / gone;
        z = began[at + 2] + ((z - began[at + 2]) * most) / gone;
      }
    }
    next[i * 3] = x; next[i * 3 + 1] = yv; next[i * 3 + 2] = z;
    moved++;
  }
  if (!moved) return done(0);
  for (let i = 0; i < vertices; i++) {
    const u = queue[i] * 3;
    P[u] = next[i * 3]; P[u + 1] = next[i * 3 + 1]; P[u + 2] = next[i * 3 + 2];
  }
  done(0);
  m.touch(queue.subarray(0, vertices), vertices);
  return moved;
}
