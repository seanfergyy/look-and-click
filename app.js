import { trainModel, chooseSettings, Lessons, trimOutliers, median, OneEuro, pickTarget, TargetHistory } from './gaze.js';
import { createLandmarker, startCamera, track } from './tracker.js';
import { MouseLink } from './mouse.js';

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SIM = new URLSearchParams(location.search).has('sim'); // mouse stands in for eyes
const CLICK_KEYS = new Set([' ', 'Enter', 'PageDown', 'PageUp', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']);
const LABELS = ['Lights', 'Music', 'Door', 'Heat', 'Lamp', 'Fan', 'TV', 'Blinds', 'Timer', 'Call', 'Notes', 'Mail',
  'Maps', 'News', 'Photos', 'Clock', 'Camera', 'Games', 'Books', 'Files', 'Chat', 'Home', 'Shop', 'Help'];
const TEST_LENGTH = 12;

let stage = 'intro';   // intro | busy | play
let model = null, accuracy = null, centre = null;
let lessons = new Lessons(); // from clicks the hand had to correct
let tracking = false;
let collecting = null; // array while calibration gathers frames
let rects = [], current = null, showDot = false, run = null;
let recentFrames = [], learned = 0, lastLesson = 0;
const fx = new OneEuro(), fy = new OneEuro(), history = new TargetHistory();

// Gaze is modelled in whole-screen points, so it stays right if this window moves.
const zoom = () => outerWidth / innerWidth || 1;
const origin = () => [screenX, screenY + outerHeight - innerHeight * zoom()];
const pageToScreen = (p) => p.map((v, k) => origin()[k] + v * zoom());
const screenToPage = (p) => p.map((v, k) => (v - origin()[k]) / zoom());

const mouse = SIM ? null : new MouseLink(onMouseState, learnFromClick);
const mouseOn = () => Boolean(mouse?.state.connected && mouse.state.on);

function show(id) {
  for (const s of ['intro', 'calibration', 'play']) $(s).hidden = s !== id;
}

// ---------- camera frames -> gaze ----------
function onFrame(frame, t) {
  if (stage === 'intro') $('face').textContent = frame ? 'Face found' : "Can't see your face. Move into view.";
  const usable = frame && frame.blink < 0.5;
  if (usable && collecting) collecting.push(frame.x);
  if (stage !== 'play') return;
  if (!frame) return lose(t, "Can't see your face");
  if (usable) {
    recentFrames.push({ t, x: frame.x });
    while (recentFrames[0].t < t - 600) recentFrames.shift();
  }
  if (usable && model) onGaze(lessons.apply(model.predict(frame.x)), t); // during a blink, hold the last position
}

function lose(t, why) {
  highlight(null);
  history.push(t, null);
  fx.reset(); fy.reset();
  $('gaze').hidden = true;
  $('info').textContent = why;
}

function onGaze([x, y], t) {
  const onScreen = [fx.next(x, t), fy.next(y, t)];
  if (mouseOn()) mouse.gaze(onScreen);
  const p = SIM ? onScreen : screenToPage(onScreen);
  $('gaze').hidden = !showDot;
  $('gaze').style.transform = `translate(${p[0]}px, ${p[1]}px)`;
  highlight(mouseOn() ? null : pickTarget(p, rects, current)); // the real pointer takes over
  history.push(t, current);
  $('info').textContent = status();
}

function status() {
  if (run) return `${run.done.length + 1} of ${TEST_LENGTH}: look at the yellow button and click`;
  if (SIM) return 'Simulation: the mouse stands in for your eyes';
  if (mouseOn() && !mouse.state.trusted) return 'Allow Gaze Mouse in System Settings > Privacy & Security > Accessibility';
  if (mouseOn() && mouse.state.paused) return 'Paused. Hold right Option for 1 second to resume.';
  return `Typical error: ${Math.round(accuracy)} px` + (learned ? `, learned from ${learned} click${learned > 1 ? 's' : ''}` : '');
}

function highlight(id) {
  if (id === current) return;
  $('tiles').children[current]?.classList.remove('on');
  current = id;
  $('tiles').children[current]?.classList.add('on');
}

// ---------- calibration ----------
async function gather(ms, least) {
  const rows = collecting = [];
  const began = performance.now();
  while (performance.now() - began < ms || rows.length < least) {
    if (performance.now() - began > ms + 5000) { collecting = null; throw new Error('Lost sight of your eyes. Check the light, then try again.'); }
    await wait(30);
  }
  collecting = null;
  return rows;
}

function moveDot([px, py]) {
  $('dot').classList.remove('hold');
  $('dot').style.left = `${px}px`;
  $('dot').style.top = `${py}px`;
}

async function lookAt(p) {
  moveDot(p);
  await wait(750); // time for the eyes to arrive
  $('dot').classList.add('hold');
  return trimOutliers(await gather(850, 10));
}

const place = ([u, v]) => [u * innerWidth, v * innerHeight];

async function calibrate() {
  if (SIM || stage === 'busy') return;
  stage = 'busy';
  run = null;
  setMouse(false);
  $('gaze').hidden = true;
  show('calibration');
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.().catch(() => {});
    $('dot').hidden = true;
    $('calText').textContent = 'Look at each dot until it moves. Keep your head still.';
    await wait(2500);
    $('dot').hidden = false;
    const size = `${innerWidth}x${innerHeight}`;

    const points = [[.5, .5], [.05, .07], [.5, .07], [.95, .07], [.95, .5], [.7, .3], [.3, .3],
      [.05, .5], [.05, .93], [.3, .7], [.5, .93], [.7, .7], [.95, .93]].map(place);
    const dots = [];
    for (const [i, p] of points.entries()) {
      if (i) $('calText').textContent = '';
      for (const x of await lookAt(p)) dots.push({ x, y: pageToScreen(p), group: i });
    }

    // Eyes fixed, head moving: teaches the model to cancel out head movement.
    moveDot(place([.5, .5]));
    $('calText').textContent = 'Keep looking at the dot. Slowly turn your head left, right, up and down.';
    await wait(1800);
    const head = await gather(7000, 40);
    const weight = 3 * (dots.length / points.length) / head.length; // counts as three dots
    for (const x of head) dots.push({ x, y: pageToScreen(place([.5, .5])), w: weight });

    const best = chooseSettings(dots);
    const trial = trainModel(dots, best);

    // Measured on points the model has not seen, so the number is honest.
    $('calText').textContent = 'Face the screen again. Checking accuracy.';
    await wait(1200);
    const errors = [], checks = [];
    for (const [i, p] of [[.2, .2], [.8, .2], [.6, .5], [.2, .8], [.8, .8]].map(place).entries()) {
      const rows = await lookAt(p), y = pageToScreen(p);
      const g = rows.map((x) => trial.predict(x));
      errors.push(Math.hypot(median(g.map((q) => q[0])) - y[0], median(g.map((q) => q[1])) - y[1]));
      for (const x of rows) checks.push({ x, y, group: `check${i}` });
    }
    if (size !== `${innerWidth}x${innerHeight}`) throw new Error('The window changed size during calibration. Try again.');
    model = trainModel([...dots, ...checks], best); // the check dots are now free to train on too
    accuracy = median(errors);
    centre = pageToScreen(place([.5, .5]));
    lessons = new Lessons();
    learned = 0;
    chooseGrid();
    enterPlay();
  } catch (error) {
    fail(error);
  }
}

/** Densest grid whose buttons are comfortably bigger than the measured error. */
function chooseGrid() {
  const fits = [...$('grid').options].filter((o) => {
    const [c, r] = o.value.split('x').map(Number);
    return Math.min(innerWidth / c, (innerHeight - 70) / r) - 20 >= 2.5 * accuracy;
  });
  $('grid').value = (fits.at(-1) ?? $('grid').options[0]).value;
}

async function recenter() {
  if (SIM || stage !== 'play' || !model) return;
  setMouse(false);
  stage = 'busy';
  run = null;
  $('gaze').hidden = true;
  show('calibration');
  $('calText').textContent = 'Look at the dot';
  try {
    const p = place([.5, .5]), y = pageToScreen(p);
    const g = (await lookAt(p)).map((x) => model.predict(x));
    model.offset = [0, 1].map((k) => model.offset[k] + y[k] - median(g.map((q) => q[k])));
    lessons = new Lessons(); // they described the old centre
    learned = 0;
    enterPlay();
  } catch (error) {
    fail(error);
  }
}

function fail(error) {
  collecting = null;
  stage = 'intro';
  show('intro');
  $('start').disabled = false;
  $('start').textContent = tracking ? 'Calibrate' : 'Try again';
  $('status').textContent = error.name === 'NotAllowedError'
    ? 'Camera access is blocked. Allow it in your browser and in System Settings > Privacy & Security > Camera, then reload.'
    : error.name === 'NotFoundError' ? 'No camera found. Connect one and try again.' : error.message;
}

// ---------- real mouse ----------
function setMouse(on) {
  if (!mouse?.state.connected || !centre) return;
  if (on && document.fullscreenElement) document.exitFullscreen();
  run = null;
  if (on) for (const el of $('tiles').children) el.classList.remove('lit');
  // Jump only when gaze moves further than the tracker's own error.
  mouse.control(on, { radius: 1.5 * accuracy, centre });
}

function onMouseState(state) {
  const b = $('mouse');
  b.disabled = !state.connected;
  b.textContent = !state.connected ? 'Mouse helper not running' : state.on ? 'Stop controlling my mouse' : 'Control my mouse';
  b.setAttribute('aria-pressed', Boolean(state.on));
  $('help').hidden = !state.on;
  if (stage === 'play' && model) $('info').textContent = status();
}

/** A click the hand had to correct tells us where the eyes really were. */
function learnFromClick(spot) {
  const t = performance.now();
  if (stage !== 'play' || !model || t - lastLesson < 300) return;
  const rows = recentFrames.filter((f) => f.t > t - 450 && f.t < t - 50).map((f) => f.x);
  if (rows.length < 5) return;
  const g = rows.map((x) => model.predict(x));
  const guess = [0, 1].map((k) => median(g.map((q) => q[k])));
  if (Math.hypot(spot[0] - guess[0], spot[1] - guess[1]) > Math.max(250, 3 * accuracy)) return; // looking elsewhere
  lastLesson = t;
  learned++;
  lessons.add(guess, spot);
}

// ---------- buttons ----------
function enterPlay() {
  show('play');
  fx.reset(); fy.reset(); history.clear();
  buildTiles();
  stage = 'play';
}

function buildTiles() {
  const [cols, rows] = $('grid').value.split('x').map(Number);
  const box = $('tiles');
  box.style.gridTemplate = `repeat(${rows}, minmax(0, 1fr)) / repeat(${cols}, minmax(0, 1fr))`;
  box.replaceChildren(...LABELS.slice(0, cols * rows).map((name) => {
    const el = document.createElement('div');
    el.className = 'tile';
    el.textContent = name;
    return el;
  }));
  current = null;
  history.clear();
  measure();
}

function measure() {
  rects = [...$('tiles').children].map((el, id) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { id, left, right, top, bottom };
  });
}

function gazeClick(pointed) {
  if (stage !== 'play' || $('result').open) return;
  const now = performance.now();
  const id = pointed ?? history.at(now);
  const el = $('tiles').children[id];
  if (run) return score(id, el, now);
  if (el) { el.classList.toggle('lit'); flash(el, 'hit'); }
}

function flash(el, kind) {
  el.classList.add(kind);
  setTimeout(() => el.classList.remove(kind), 220);
}

// ---------- click test ----------
function startTest() {
  if (stage !== 'play') return;
  for (const el of $('tiles').children) el.classList.remove('lit');
  run = { done: [], target: null };
  nextTarget();
}

function nextTarget() {
  const n = $('tiles').children.length;
  let id;
  do id = Math.floor(Math.random() * n); while (id === run.target);
  run.target = id;
  run.shown = performance.now();
  $('tiles').children[id].classList.add('lit');
}

function score(id, el, now) {
  const hit = id === run.target;
  $('tiles').children[run.target].classList.remove('lit');
  if (el) flash(el, hit ? 'hit' : 'miss');
  run.done.push({ hit, ms: now - run.shown });
  if (run.done.length < TEST_LENGTH) return nextTarget();

  const hits = run.done.filter((d) => d.hit);
  run = null;
  $('resultTitle').textContent = `${hits.length} of ${TEST_LENGTH} correct`;
  $('resultText').textContent =
    (hits.length ? `Typical time per correct click: ${(median(hits.map((d) => d.ms)) / 1000).toFixed(1)} seconds. ` : '') +
    (hits.length >= 11 ? 'Try more, smaller buttons.' : hits.length >= 8 ? 'Usable. Recentering may improve it.' : 'Recalibrate, or use fewer, larger buttons.');
  $('result').showModal();
}

// ---------- input ----------
addEventListener('keydown', (e) => {
  if (stage !== 'play' || $('result').open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('select')) return;
  const key = e.key.toLowerCase();
  if (CLICK_KEYS.has(e.key)) { e.preventDefault(); if (!e.repeat && !mouseOn()) gazeClick(); }
  else if (e.repeat) return;
  else if (key === 'r') recenter();
  else if (key === 'c') calibrate();
  else if (key === 'd') toggleDot();
});
addEventListener('pointerdown', (e) => {
  if (e.target.closest?.('[data-ui]')) return;
  // With mouse control on, the click lands wherever the real pointer is.
  if (mouseOn()) gazeClick([...$('tiles').children].indexOf(e.target.closest('.tile')));
  else gazeClick();
});

function toggleDot() {
  showDot = !showDot;
  $('raw').setAttribute('aria-pressed', showDot);
  $('gaze').hidden = !showDot;
}

// Drop focus after a mouse press so the next spacebar click goes to your gaze.
const press = (id, fn) => $(id).addEventListener('click', () => { $(id).blur(); fn(); });
press('test', startTest);
press('recenter', recenter);
press('recal', calibrate);
press('raw', toggleDot);
press('mouse', () => setMouse(!mouseOn()));
press('closeResult', () => $('result').close());
$('grid').addEventListener('change', () => { run = null; buildTiles(); $('grid').blur(); });
addEventListener('resize', () => { if (stage === 'play') measure(); });

$('start').addEventListener('click', async () => {
  if (tracking) return calibrate();
  $('start').disabled = true;
  try {
    $('status').textContent = 'Waiting for the camera';
    if (!$('video').srcObject) await startCamera($('video'));
    $('status').textContent = 'Loading eye tracking. The first time can take a few seconds.';
    track(await createLandmarker(), $('video'), onFrame);
    tracking = true;
    $('status').textContent = 'Ready. Calibration takes about 45 seconds.';
    $('start').textContent = 'Calibrate';
    $('start').disabled = false;
  } catch (error) {
    fail(error);
  }
});

if (SIM) {
  let fake = [innerWidth / 2, innerHeight / 2];
  const noise = () => 45 * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  addEventListener('pointermove', (e) => { fake = [e.clientX, e.clientY]; });
  setInterval(() => { if (stage === 'play') onGaze([fake[0] + noise(), fake[1] + noise()], performance.now()); }, 33);
  $('recenter').disabled = $('recal').disabled = $('mouse').disabled = true;
  enterPlay();
}
