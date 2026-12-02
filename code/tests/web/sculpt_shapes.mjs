// Shapes with a known answer for the brushes' tests (sculpt.test.mjs): a sheet of triangles over a square, its
// vertices nudged about so no two triangles are alike, lifted to a height each test gives.

/** A repeatable random number source, 0..1. */
export function random(seed = 1) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/**
 * A sheet over x, y in -half..half with `cells` cells a side, z = height(x, y) -> {position, index, cell}.
 * jitter: how far a vertex is nudged in x and y, in cells (the rim's stay put).
 */
export function sheet({ cells = 48, half = 1, height, jitter = 0.3, seed = 1 }) {
  const rnd = random(seed);
  const n = cells + 1;
  const cell = (2 * half) / cells;
  const position = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const inner = i > 0 && j > 0 && i < cells && j < cells;
      const x = -half + (i + (inner ? (rnd() - 0.5) * 2 * jitter : 0)) * cell;
      const y = -half + (j + (inner ? (rnd() - 0.5) * 2 * jitter : 0)) * cell;
      position.set([x, y, height(x, y)], (j * n + i) * 3);
    }
  }
  const index = new Uint32Array(cells * cells * 6);
  let k = 0;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // Seen from +z the triangles turn anticlockwise (their fronts face up); the diagonal is either one.
      if (rnd() < 0.5) index.set([a, b, d, a, d, c], k);
      else index.set([a, b, c, b, d, c], k);
      k += 6;
    }
  }
  return { position, index, cell };
}

/** A roof along y: two flat sides falling away from x = 0 at `slope`, as sharp as a roof can be. */
export const roof = (slope) => (x) => -Math.abs(x) * slope;

/** The same roof with its ridge rounded off: an arc of radius `round` touching both sides. */
export function roundedRoof(slope, round) {
  const cos = 1 / Math.hypot(1, slope);
  const reach = round * slope * cos;            // where the arc meets the flat sides
  return (x) => (Math.abs(x) < reach ? Math.sqrt(round * round - x * x) - round / cos : -Math.abs(x) * slope);
}

/** A dome: the top of a sphere of radius `radius`, its highest point at z = 0. */
export const dome = (radius) => (x, y) => Math.sqrt(radius * radius - x * x - y * y) - radius;

/** Facets: a zigzag of flat strips `width` wide across x, `depth` from crease to crease. */
export const zigzag = (width, depth) => (x) => Math.abs(((x / width) % 2 + 2) % 2 - 1) * depth;

/** Runs dabs of `tool` along the segment from `from` to `to` ([x, y]), each at the surface's height `on(x, y)`. */
export function strokeAlong(mesh, tool, { from, to, on, radius, strength = 1, spacing = 0.25, times = 1 }) {
  const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (radius * spacing)));
  let moved = 0;
  for (let round = 0; round < times; round++) {
    for (let s = 0; s <= steps; s++) {
      const x = from[0] + ((to[0] - from[0]) * s) / steps;
      const y = from[1] + ((to[1] - from[1]) * s) / steps;
      moved += mesh[tool]([x, y, on(x, y)], radius, strength);
    }
  }
  return moved;
}

/** Over the welded vertices `keep(x, y)` picks: the mean and the largest |z - want(x, y)|, and the mean of z - want. */
export function offBy(mesh, want, keep = () => true) {
  const { P } = mesh;
  let sum = 0, worst = 0, signed = 0, n = 0;
  for (let u = 0; u < mesh.count; u++) {
    const x = P[u * 3], y = P[u * 3 + 1];
    if (!keep(x, y)) continue;
    const d = P[u * 3 + 2] - want(x, y);
    sum += Math.abs(d);
    signed += d;
    worst = Math.max(worst, Math.abs(d));
    n++;
  }
  return { mean: sum / (n || 1), worst, signed: signed / (n || 1), count: n };
}

/** Over the welded vertices `keep(x, y)` picks, of z - base(x, y): its mean (level) and how far it spreads round that (ripple). */
export function rippleOn(mesh, base, keep = () => true) {
  const { P } = mesh;
  let sum = 0, squares = 0, n = 0;
  for (let u = 0; u < mesh.count; u++) {
    if (!keep(P[u * 3], P[u * 3 + 1])) continue;
    const d = P[u * 3 + 2] - base(P[u * 3], P[u * 3 + 1]);
    sum += d;
    squares += d * d;
    n++;
  }
  const level = sum / (n || 1);
  return { level, ripple: Math.sqrt(Math.max(0, squares / (n || 1) - level * level)), count: n };
}

/**
 * A rod along y: a tube of `radius` from y = -half to half, `around` vertices round it and `along` rings, its
 * vertices nudged about on the tube -> {position, index, cell}. Its fronts face outward.
 */
export function rod({ radius = 0.06, half = 0.5, around = 24, along = 64, jitter = 0.3, seed = 1 }) {
  const rnd = random(seed);
  const position = new Float32Array(around * (along + 1) * 3);
  for (let j = 0; j <= along; j++) {
    for (let i = 0; i < around; i++) {
      const inner = j > 0 && j < along;
      const angle = ((i + (inner ? (rnd() - 0.5) * 2 * jitter : 0)) / around) * Math.PI * 2;
      const y = -half + ((j + (inner ? (rnd() - 0.5) * 2 * jitter : 0)) / along) * 2 * half;
      position.set([Math.cos(angle) * radius, y, Math.sin(angle) * radius], (j * around + i) * 3);
    }
  }
  const index = new Uint32Array(around * along * 6);
  let k = 0;
  for (let j = 0; j < along; j++) {
    for (let i = 0; i < around; i++) {
      const a = j * around + i, b = j * around + ((i + 1) % around), c = a + around, d = b + around;
      index.set([a, c, b, b, c, d], k);
      k += 6;
    }
  }
  return { position, index, cell: (2 * half) / along };
}
