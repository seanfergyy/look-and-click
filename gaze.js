// Gaze maths. No DOM and no camera in here, so it can be tested with Node.

const avg = (a, b) => (a + b) / 2;

// MediaPipe face-mesh indices: eye corners, lids and iris centre.
const EYES = [
  { a: 33, b: 133, top: 159, bottom: 145, iris: 468 },
  { a: 362, b: 263, top: 386, bottom: 374, iris: 473 },
];

// Smallest spread each feature is scaled by. If your head is still during
// calibration its features barely vary; without a floor, tiny later movements
// would be blown up into huge cursor jumps.
export const FLOORS = [0.01, 0.01, 0.01, 0.01, 0.03, 0.05, 0.05, 0.08, 0.08, 0.05, 0.05, 0.03];

/** One detection -> { x: feature vector, blink: 0..1 }, or null with no face. */
export function extractFeatures(result, width, height) {
  const lm = result.faceLandmarks?.[0];
  if (!lm || lm.length < 478) return null;
  const pt = (i) => [lm[i].x * width, lm[i].y * height];

  const eyes = EYES.map((e) => {
    const [ax, ay] = pt(e.a), [bx, by] = pt(e.b), [ix, iy] = pt(e.iris);
    const w = Math.hypot(bx - ax, by - ay) || 1;
    const ux = (bx - ax) / w, uy = (by - ay) / w;
    const dx = ix - (ax + bx) / 2, dy = iy - (ay + by) / 2;
    const [tx, ty] = pt(e.top), [lx, ly] = pt(e.bottom);
    return {
      along: (dx * ux + dy * uy) / w,
      across: (-dx * uy + dy * ux) / w,
      open: Math.hypot(tx - lx, ty - ly) / w,
      w,
    };
  });

  const b = {};
  for (const c of result.faceBlendshapes?.[0]?.categories ?? []) b[c.categoryName] = c.score;
  const s = (name) => b[name] ?? 0;
  const m = result.facialTransformationMatrixes?.[0]?.data;

  return {
    x: [
      eyes[0].along, eyes[1].along, eyes[0].across, eyes[1].across,
      avg(eyes[0].open, eyes[1].open),
      avg(s('eyeLookOutLeft') - s('eyeLookInLeft'), s('eyeLookInRight') - s('eyeLookOutRight')),
      avg(s('eyeLookDownLeft') - s('eyeLookUpLeft'), s('eyeLookDownRight') - s('eyeLookUpRight')),
      m ? Math.atan2(m[8], m[10]) : 0,
      m ? Math.asin(Math.max(-1, Math.min(1, m[9]))) : 0,
      lm[168].x, lm[168].y,
      avg(eyes[0].w, eyes[1].w) / width,
    ],
    blink: avg(s('eyeBlinkLeft'), s('eyeBlinkRight')),
  };
}

export function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  return n ? (n % 2 ? v[n >> 1] : (v[n / 2 - 1] + v[n / 2]) / 2) : NaN;
}

/** Drop the frames furthest from the typical frame (late saccades, glances away). */
export function trimOutliers(rows, keep = 0.7) {
  if (rows.length < 4) return rows;
  const mid = rows[0].map((_, j) => median(rows.map((r) => r[j])));
  return rows
    .map((r) => ({ r, d: r.reduce((sum, v, j) => sum + ((v - mid[j]) / (FLOORS[j] ?? 1)) ** 2, 0) }))
    .sort((p, q) => p.d - q.d)
    .slice(0, Math.ceil(rows.length * keep))
    .map((p) => p.r);
}

function solve(A, B) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < M[r].length; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row.slice(n).map((v) => v / row[i]));
}

// Curvature terms: eye angle to screen position is not quite a straight line,
// and it changes as the head turns.
function expand(z, curved) {
  if (!curved) return z;
  const h = (z[0] + z[1]) / 2, v = (z[2] + z[3]) / 2;
  return [...z, h * h, v * v, h * v, h * (z[7] ?? 0), v * (z[8] ?? 0)];
}

/** Ridge regression from features to screen points. samples: [{ x, y: [px, py], w? }] */
export function trainModel(samples, { lambda = 0.01, curved = false } = {}) {
  const d = samples[0].x.length;
  const w = samples.map((q) => q.w ?? 1);
  const total = w.reduce((s, v) => s + v, 0);
  const mean = (f) => samples.reduce((s, q, i) => s + w[i] * f(q), 0) / total;
  const mu = Array.from({ length: d }, (_, j) => mean((q) => q.x[j]));
  const scale = mu.map((m, j) => Math.max(Math.sqrt(mean((q) => (q.x[j] - m) ** 2)), FLOORS[j] ?? 1e-6));
  // Limit how far outside the calibrated range any one feature can pull.
  const encode = (x) => expand(x.map((v, j) => Math.max(-4, Math.min(4, (v - mu[j]) / scale[j]))), curved);

  const Z = samples.map((q) => encode(q.x)), k = Z[0].length;
  const zMean = Array.from({ length: k }, (_, j) => Z.reduce((s, z, i) => s + w[i] * z[j], 0) / total);
  const centre = [0, 1].map((c) => mean((q) => q.y[c]));
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  const B = Array.from({ length: k }, () => [0, 0]);
  Z.forEach((z, r) => {
    const c = z.map((v, j) => v - zMean[j]);
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) A[i][j] += w[r] * c[i] * c[j];
      for (const a of [0, 1]) B[i][a] += w[r] * c[i] * (samples[r].y[a] - centre[a]);
    }
  });
  for (let i = 0; i < k; i++) A[i][i] += lambda * total;
  const W = solve(A, B);
  return {
    offset: [0, 0],
    predict(x) {
      const z = encode(x);
      return [0, 1].map((a) => centre[a] + this.offset[a] + z.reduce((s, v, j) => s + (v - zMean[j]) * W[j][a], 0));
    },
  };
}

/**
 * Try several model settings and keep the one that best predicts dots it was
 * not shown. Samples without a `group` always train and are never scored.
 */
export function chooseSettings(samples) {
  const groups = [...new Set(samples.map((q) => q.group).filter((g) => g !== undefined))];
  let best = null;
  for (const curved of [false, true]) for (const lambda of [0.001, 0.003, 0.01, 0.03, 0.1]) {
    const errors = groups.map((g) => {
      const model = trainModel(samples.filter((q) => q.group !== g), { lambda, curved });
      const held = samples.filter((q) => q.group === g);
      const guess = held.map((q) => model.predict(q.x));
      return Math.hypot(...[0, 1].map((a) => median(guess.map((p) => p[a])) - held[0].y[a]));
    });
    const score = errors.reduce((s, e) => s + e, 0) / errors.length;
    if (!best || score < best.score) best = { lambda, curved, score };
  }
  return best;
}

/**
 * Corrections learned from clicks the hand had to fix. Each applies most
 * strongly near where it happened and a little everywhere, which covers drift.
 */
export class Lessons {
  constructor() { this.items = []; }
  add(guess, truth) {
    const old = this.items.map((i) => ({ ...i, w: i.w * 0.92 })); // newer clicks count more
    this.items = [...old, { at: guess, off: [truth[0] - guess[0], truth[1] - guess[1]], w: 1 }].slice(-40);
  }
  apply(p) {
    let total = 0.5, dx = 0, dy = 0; // the 0.5 keeps a single click from being trusted fully
    for (const { at, off, w } of this.items) {
      const k = w * (0.12 + Math.exp(-((p[0] - at[0]) ** 2 + (p[1] - at[1]) ** 2) / (2 * 220 ** 2)));
      total += k; dx += k * off[0]; dy += k * off[1];
    }
    return [p[0] + dx / total, p[1] + dy / total];
  }
}

/** One Euro filter: steady while you fixate, quick when your eyes jump. */
export class OneEuro {
  constructor(minCutoff = 0.8, beta = 0.006, dCutoff = 1) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.reset();
  }
  reset() { this.v = null; this.dv = 0; this.t = 0; }
  next(value, t) {
    if (this.v === null) { this.v = value; this.t = t; return value; }
    const dt = Math.max((t - this.t) / 1000, 1e-3);
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    this.dv += alpha(this.dCutoff) * ((value - this.v) / dt - this.dv);
    this.v += alpha(this.minCutoff + this.beta * Math.abs(this.dv)) * (value - this.v);
    this.t = t;
    return this.v;
  }
}

const rectDistance = ([x, y], r) => Math.hypot(
  Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));

/** Nearest target, but the current one is held until gaze has clearly left it. */
export function pickTarget(point, rects, current = null, reach = 160) {
  let best = null, bestD = Infinity;
  for (const r of rects) {
    const d = rectDistance(point, r);
    if (d < bestD) { best = r; bestD = d; }
  }
  if (!best || bestD > reach) return null;
  const held = rects.find((r) => r.id === current);
  if (held) {
    const margin = Math.min(40, 0.2 * Math.min(held.right - held.left, held.bottom - held.top));
    if (rectDistance(point, held) <= bestD + margin) return held.id;
  }
  return best.id;
}

/** Remembers recent targets: eyes often leave a button just before the finger clicks. */
export class TargetHistory {
  constructor() { this.items = []; }
  clear() { this.items = []; }
  push(t, id) {
    this.items.push({ t, id });
    while (this.items.length && this.items[0].t < t - 1000) this.items.shift();
  }
  at(click, from = 250, to = 30) {
    const votes = new Map();
    this.items.forEach((item, i) => {
      const end = Math.min(this.items[i + 1]?.t ?? click, click - to);
      const time = end - Math.max(item.t, click - from);
      if (time > 0 && item.id !== null) votes.set(item.id, (votes.get(item.id) ?? 0) + time);
    });
    let best = null, most = 0;
    for (const [id, time] of votes) if (time >= most) { best = id; most = time; }
    return best;
  }
}
