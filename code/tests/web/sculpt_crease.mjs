// Where the edge between two faces runs, as numbers, for the brushes' tests (sculpt.test.mjs): at stations along an
// edge, rays read the surface's profile across it; the crease is where a step fits the profile's slope best, then
// the middle of the turning there. From the creases of all stations: how far the line is from where it should be
// (off), how much it wobbles once a smooth curve is taken out (wobble), and how wide the rounded strip is (width).
import { random } from './sculpt_shapes.mjs';

/** h(s) at s = -w .. w every ds: Float64Array (NaN where the ray meets nothing). */
export function profile(m, station, w, ds) {
  const { p, n, b } = station;
  const count = Math.round((2 * w) / ds) + 1;
  const out = new Float64Array(count);
  const H = Math.max(3 * w, 1e-3);
  const d = [-n[0], -n[1], -n[2]];
  for (let i = 0; i < count; i++) {
    const s = -w + i * ds;
    const o = [p[0] + b[0] * s + n[0] * H, p[1] + b[1] * s + n[1] * H, p[2] + b[2] * s + n[2] * H];
    const hit = m.raycast(o, d);
    out[i] = hit ? H - hit.distance : NaN;
  }
  return out;
}

const median = (list) => { const a = Float64Array.from(list).sort(); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : NaN; };

/** The crease in a profile -> {s, hc, width, lump, angle, mL, mR, ok}. core: half-width of the "rounding" zone. */
export function kink(h, w, ds, core) {
  const n = h.length - 1;
  const slope = new Float64Array(n);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    slope[i] = (h[i + 1] - h[i]) / ds;
    if (!Number.isFinite(slope[i])) { slope[i] = NaN; bad++; }
  }
  if (bad > n * 0.2) return { ok: false };
  const at = (i) => -w + (i + 0.5) * ds;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(slope[i])) continue;
    if (at(i) < -w / 2) left.push(slope[i]);
    if (at(i) > w / 2) right.push(slope[i]);
  }
  const mL = median(left), mR = median(right);
  if (!Number.isFinite(mL) || !Number.isFinite(mR)) return { ok: false };
  // The least-squares step: cost(c) = sum_{i < c} (slope - mL)^2 + sum_{i >= c} (slope - mR)^2.
  let cost = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(slope[i])) cost += (slope[i] - mR) ** 2;
  let best = cost, cut = 0;
  for (let c = 1; c <= n; c++) {
    const v = slope[c - 1];
    if (Number.isFinite(v)) cost += (v - mL) ** 2 - (v - mR) ** 2;
    if (cost < best - 1e-18) { best = cost; cut = c; }
  }
  // The step's place is robust; the crease itself is the middle of the turning round it (a chamfer: its middle).
  const rough = -w + cut * ds;
  const sign = Math.sign(mR - mL) || 1;
  let turnSum = 0, turnAt = 0;
  for (let i = 1; i < n; i++) {
    const here = -w + i * ds;
    if (Math.abs(here - rough) > core || !Number.isFinite(slope[i]) || !Number.isFinite(slope[i - 1])) continue;
    const turn = Math.max(0, (slope[i] - slope[i - 1]) * sign);
    turnSum += turn; turnAt += turn * here;
  }
  const s = turnSum > 0 ? turnAt / turnSum : rough;
  let round = 0, lump = 0, lumps = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(slope[i])) continue;
    const want = at(i) < s ? mL : mR;
    if (Math.abs(at(i) - s) <= core) round += Math.abs(slope[i] - want) * ds;
    else { lump += (Math.atan(slope[i]) - Math.atan(want)) ** 2; lumps++; }
  }
  const j = Math.min(n, Math.max(0, Math.round((s + w) / ds)));
  const hc = Number.isFinite(h[j]) ? h[j] : NaN;
  return {
    ok: true, s, hc, mL, mR,
    width: (4 * round) / (Math.abs(mR - mL) || 1e-30),
    lump: (Math.sqrt(lump / (lumps || 1)) * 180) / Math.PI,
    angle: (Math.abs(Math.atan(mL) - Math.atan(mR)) * 180) / Math.PI,
  };
}

/** values[i] at places x[i], less the least-squares polynomial of `degree` in x -> the residuals. */
export function detrend(x, values, degree = 3) {
  const n = x.length;
  const k = Math.min(degree, Math.max(0, n - 2)) + 1;
  const lo = Math.min(...x), hi = Math.max(...x);
  const t = x.map((v) => ((v - lo) / (hi - lo || 1)) * 2 - 1);
  const A = Array.from({ length: k }, () => new Float64Array(k + 1));
  for (let i = 0; i < n; i++) {
    const pw = [1];
    for (let j = 1; j < k; j++) pw.push(pw[j - 1] * t[i]);
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) A[r][c] += pw[r] * pw[c];
      A[r][k] += pw[r] * values[i];
    }
  }
  for (let c = 0; c < k; c++) {             // Gauss with pivoting
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < k; r++) {
      if (r === c || !A[c][c]) continue;
      const f = A[r][c] / A[c][c];
      for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
    }
  }
  const coef = A.map((row, i) => (row[i] ? row[k] / row[i] : 0));
  return values.map((v, i) => { let y = 0, pw = 1; for (let j = 0; j < k; j++) { y += coef[j] * pw; pw *= t[i]; } return v - y; });
}

export const rms = (list) => Math.sqrt(list.reduce((a, v) => a + v * v, 0) / (list.length || 1));
export const worst = (list) => list.reduce((a, v) => Math.max(a, Math.abs(v)), 0);

/**
 * The crease line over stations [{p, t, n, b, x (its place along the edge)}], window w, in units of `edge`.
 * -> {n, off: {rms, worst} (s against the stations' own line), wobble: {rms, worst} (s less a cubic),
 *     height: {rms, worst} (hc less a cubic), width (mean bevel width), lump (mean, degrees), along (degrees),
 *     angle (mean, degrees), s: [...], hc: [...], x: [...]}  - lengths in edges.
 */
export function creaseLine(m, stations, { w, ds, core, edge }) {
  const x = [], s = [], hc = [], width = [], lump = [], mL = [], mR = [], angle = [];
  let missed = 0;
  for (const st of stations) {
    const k = kink(profile(m, st, w, ds), w, ds, core);
    if (!k.ok || !Number.isFinite(k.hc)) { missed++; continue; }
    x.push(st.x); s.push(k.s / edge); hc.push(k.hc / edge); width.push(k.width / edge); lump.push(k.lump);
    mL.push((Math.atan(k.mL) * 180) / Math.PI); mR.push((Math.atan(k.mR) * 180) / Math.PI); angle.push(k.angle);
  }
  const mean = (l) => l.reduce((a, v) => a + v, 0) / (l.length || 1);
  const sw = detrend(x, s), hw = detrend(x, hc);
  const aL = detrend(x, mL), aR = detrend(x, mR);
  return {
    n: x.length, missed,
    off: { rms: rms(s), worst: worst(s) },
    wobble: { rms: rms(sw), worst: worst(sw) },
    height: { rms: rms(hw), worst: worst(hw) },
    width: mean(width), lump: mean(lump), along: Math.sqrt((rms(aL) ** 2 + rms(aR) ** 2) / 2), angle: mean(angle),
    x, s, hc, sw, hw,
  };
}

/** A smooth random function of x with values about -1..1 and features about `length` long (a wandering hand). */
export function wander(seed, length) {
  const rnd = random(seed);
  const waves = Array.from({ length: 5 }, (_, i) => ({ k: ((0.6 + rnd() * 1.2) * 2 * Math.PI) / (length * (1 + i * 0.4)), ph: rnd() * 7, a: 1 / (1 + i) }));
  const norm = waves.reduce((a, v) => a + v.a, 0) * 0.6;
  return (x) => waves.reduce((a, v) => a + v.a * Math.sin(v.k * x + v.ph), 0) / norm;
}
