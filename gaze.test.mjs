import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFeatures, trainModel, chooseSettings, Lessons, trimOutliers, OneEuro, pickTarget, TargetHistory, median } from './gaze.js';

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const noise = (s) => s * Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());

// Synthetic eye: plausible feature ranges for a 1440x900 screen, plus noise.
const look = (px, py, head = 0) => {
  const u = px / 1440 - 0.5, v = py / 900 - 0.5;
  return [0.12 * u + noise(0.004), 0.12 * u + noise(0.004), 0.05 * v + noise(0.004), 0.05 * v + noise(0.004),
    0.3 - 0.08 * v + noise(0.005), 0.8 * u + noise(0.03), 0.6 * v + noise(0.03),
    head + noise(0.002), noise(0.002), 0.5 + noise(0.001), 0.4 + noise(0.001), 0.06 + noise(0.0003)];
};
const calibrate = () => {
  const samples = [];
  for (const fx of [0.06, 0.5, 0.94]) for (const fy of [0.08, 0.5, 0.92])
    for (let i = 0; i < 20; i++) samples.push({ x: look(fx * 1440, fy * 900), y: [fx * 1440, fy * 900] });
  return trainModel(samples);
};

test('model recovers gaze at points it was not trained on', () => {
  const model = calibrate(), errors = [];
  for (let i = 0; i < 200; i++) {
    const p = [100 + rand() * 1240, 80 + rand() * 740], g = model.predict(look(...p));
    errors.push(Math.hypot(g[0] - p[0], g[1] - p[1]));
  }
  assert.ok(median(errors) < 70, `median error ${median(errors)}`);
});

test('a small head turn after a still calibration does not throw the cursor off', () => {
  const g = calibrate().predict(look(720, 450, 0.03));
  assert.ok(Math.hypot(g[0] - 720, g[1] - 450) < 150, String(g));
});

// Eyes counter-rotate when the head turns, so the same dot gives different eye features.
const turned = (px, py, yaw) => {
  const x = look(px, py, yaw);
  for (const i of [0, 1]) x[i] -= 0.25 * yaw;
  x[5] -= 1.6 * yaw;
  return x;
};
test('the head-turn step cuts error when the head moves', () => {
  const dots = [];
  for (const fx of [0.06, 0.5, 0.94]) for (const fy of [0.08, 0.5, 0.92])
    for (let i = 0; i < 15; i++) dots.push({ x: look(fx * 1440, fy * 900), y: [fx * 1440, fy * 900], group: `${fx},${fy}` });
  const head = Array.from({ length: 100 }, (_, i) => ({ x: turned(720, 450, 0.25 * Math.sin(i / 8)), y: [720, 450], w: 0.5 }));
  const error = (samples) => {
    const model = trainModel(samples, chooseSettings(samples)), e = [];
    for (let i = 0; i < 150; i++) {
      const p = [150 + rand() * 1140, 100 + rand() * 700], g = model.predict(turned(...p, 0.4 * (rand() - 0.5)));
      e.push(Math.hypot(g[0] - p[0], g[1] - p[1]));
    }
    return median(e);
  };
  const without = error(dots), withHead = error([...dots, ...head]);
  console.log(`head moving: ${Math.round(without)} px -> ${Math.round(withHead)} px (synthetic)`);
  assert.ok(withHead < without * 0.7);
});

test('settings search picks curvature only when it helps', () => {
  const make = (bend) => {
    const out = [];
    for (const u of [-1, -0.5, 0, 0.5, 1]) for (const v of [-1, 0, 1]) for (let i = 0; i < 6; i++) {
      const x = look(720, 450);
      x[0] = x[1] = 0.06 * (u + bend * u * u) + noise(0.001);
      x[2] = x[3] = 0.025 * v + noise(0.001);
      x[4] = 0.3; x[5] = 0; x[6] = 0;
      out.push({ x, y: [720 + 680 * u, 450 + 400 * v], group: `${u},${v}` });
    }
    return out;
  };
  assert.equal(chooseSettings(make(0.3)).curved, true);
});

test('offset shifts predictions', () => {
  const model = calibrate(), x = look(720, 450), before = model.predict(x);
  model.offset = [30, -20];
  const after = model.predict(x);
  assert.ok(Math.abs(after[0] - before[0] - 30) < 1e-6 && Math.abs(after[1] - before[1] + 20) < 1e-6);
});

test('outlier frames are trimmed', () => {
  const rows = [...Array.from({ length: 9 }, () => [0.01, 0]), [0.5, 0]];
  assert.ok(trimOutliers(rows).every((r) => r[0] < 0.1));
});

test('filter calms jitter but follows a jump', () => {
  const f = new OneEuro(), out = [];
  for (let i = 0; i < 90; i++) out.push(f.next(500 + noise(30), i * 33));
  const spread = Math.sqrt(out.slice(30).reduce((s, v) => s + (v - 500) ** 2, 0) / 60);
  assert.ok(spread < 20, `spread ${spread}`);
  let v;
  for (let i = 90; i < 100; i++) v = f.next(1200, i * 33);
  assert.ok(v > 1100, `reached ${v}`);
});

const A = { id: 'a', left: 0, right: 200, top: 0, bottom: 200 };
const B = { id: 'b', left: 210, right: 410, top: 0, bottom: 200 };
test('snapping reaches nearby buttons, holds, then lets go', () => {
  assert.equal(pickTarget([100, 100], [A, B]), 'a');
  assert.equal(pickTarget([430, 100], [A, B]), 'b');
  assert.equal(pickTarget([225, 100], [A, B], 'a'), 'a');
  assert.equal(pickTarget([260, 100], [A, B], 'a'), 'b');
  assert.equal(pickTarget([900, 900], [A, B], 'a'), null);
});

test('click uses what you were looking at just before it', () => {
  const h = new TargetHistory();
  for (let t = 0; t <= 960; t += 33) h.push(t, 'a');
  h.push(970, 'b');
  assert.equal(h.at(1000), 'a');
  for (let t = 1000; t <= 1300; t += 33) h.push(t, 'b');
  assert.equal(h.at(1300), 'b');
  assert.equal(new TargetHistory().at(100), null);
});

test('no face gives null', () => assert.equal(extractFeatures({ faceLandmarks: [] }, 640, 480), null));

test('corrected clicks fix a local error without spreading it', () => {
  const l = new Lessons();
  assert.deepEqual(l.apply([500, 500]), [500, 500]);
  l.add([1000, 600], [1000, 720]); l.add([1010, 610], [1010, 730]);
  for (const [x, y] of [[200, 200], [700, 300], [300, 700]]) l.add([x, y], [x, y]);
  assert.ok(Math.abs(l.apply([1000, 600])[1] - 720) < 45, String(l.apply([1000, 600])));
  assert.ok(Math.abs(l.apply([200, 200])[1] - 200) < 25, String(l.apply([200, 200])));
});

test('corrected clicks remove a drift that is the same everywhere', () => {
  const l = new Lessons();
  for (const [x, y] of [[200, 200], [1200, 200], [700, 450], [300, 700], [1100, 700]]) l.add([x + 80, y], [x, y]);
  assert.ok(Math.abs(l.apply([880, 300])[0] - 800) < 35, String(l.apply([880, 300])));
});
