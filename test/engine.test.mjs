// Run: node test/engine.test.mjs
import assert from 'node:assert/strict';
import { routineImages, exerciseImage, RepCounter, HoldTimer, FormMonitor, Pose, EXERCISES, M, LM, angle3, buildSteps, ROUTINES, planWeek, todaysRoutine, sessionSummary } from '../engine.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

// Build a synthetic side-view pose (world coords, metres, y down).
// Person faces +x, left side towards the camera (left landmarks fully visible).
function makePose({ elbow = 170, hip = 175, knee = 175, torsoLean = 0, bodyHorizontal = false, armFromDown = 0, earOffset = 0, abd = null, wristsUp = false } = {}) {
  const pts = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  const vis = Array.from({ length: 33 }, () => ({ visibility: 0.95 }));
  const rad = (d) => (d * Math.PI) / 180;
  const put = (i, x, y, z = 0) => { pts[i] = { x, y, z }; };
  // hip at origin
  const hipP = { x: 0, y: 0 };
  // torso direction: upright = straight up (y -0.5). lean rotates towards +x.
  const lean = bodyHorizontal ? 90 : torsoLean;
  const sh = { x: hipP.x + 0.5 * Math.sin(rad(lean)), y: hipP.y - 0.5 * Math.cos(rad(lean)) };
  for (const [i, dz] of [[LM.L_SH, 0.2], [LM.R_SH, -0.2]]) put(i, sh.x, sh.y, dz);
  for (const [i, dz] of [[LM.L_HIP, 0.15], [LM.R_HIP, -0.15]]) put(i, hipP.x, hipP.y, dz);
  // ear: continue the torso line, offset forward to simulate rounding
  const ear = { x: sh.x + 0.15 * Math.sin(rad(lean)) + earOffset, y: sh.y - 0.15 * Math.cos(rad(lean)) };
  put(LM.L_EAR, ear.x, ear.y, 0.1); put(LM.R_EAR, ear.x, ear.y, -0.1); put(LM.NOSE, ear.x + 0.05, ear.y, 0);
  // legs: thigh direction opposite to torso by (180 - hip) angle
  const thighDir = lean + 180 - (180 - hip) * (bodyHorizontal ? 1 : 1);
  const kn = { x: hipP.x + 0.45 * Math.sin(rad(thighDir)), y: hipP.y - 0.45 * Math.cos(rad(thighDir)) };
  const shinDir = thighDir + (180 - knee);
  const an = { x: kn.x + 0.45 * Math.sin(rad(shinDir)), y: kn.y - 0.45 * Math.cos(rad(shinDir)) };
  for (const [i, dz] of [[LM.L_KN, 0.15], [LM.R_KN, -0.15]]) put(i, kn.x, kn.y, dz);
  for (const [i, dz] of [[LM.L_AN, 0.15], [LM.R_AN, -0.15]]) put(i, an.x, an.y, dz);
  // arm: upper arm hangs at armFromDown from vertical (towards +x), forearm bends by (180 - elbow)
  const ua = armFromDown; // 0 = straight down
  const el = { x: sh.x + 0.3 * Math.sin(rad(ua)), y: sh.y + 0.3 * Math.cos(rad(ua)) };
  const faDir = ua + (180 - elbow);
  const wr = { x: el.x + 0.28 * Math.sin(rad(faDir)), y: el.y + 0.28 * Math.cos(rad(faDir)) };
  for (const [i, dz] of [[LM.L_EL, 0.2], [LM.R_EL, -0.2]]) put(i, el.x, el.y, dz);
  for (const [i, dz] of [[LM.L_WR, 0.2], [LM.R_WR, -0.2]]) put(i, wr.x, wr.y, dz);
  if (abd != null) { // front-view lateral raise: arms out to the sides in the z axis
    for (const [s, e, w, sign] of [[LM.L_SH, LM.L_EL, LM.L_WR, 1], [LM.R_SH, LM.R_EL, LM.R_WR, -1]]) {
      const S = pts[s];
      put(e, S.x, S.y + 0.3 * Math.cos(rad(abd)), S.z + sign * 0.3 * Math.sin(rad(abd)));
      put(w, S.x, S.y + 0.58 * Math.cos(rad(abd)), S.z + sign * 0.58 * Math.sin(rad(abd)));
    }
  }
  if (wristsUp) { put(LM.L_WR, 0, -1.0, 0.2); put(LM.R_WR, 0, -1.0, -0.2); put(LM.L_EL, 0, -0.75, 0.22); put(LM.R_EL, 0, -0.75, -0.22); }
  return new Pose(pts, vis);
}

// feed a cosine sweep between a and b, n reps, at fps
function sweep(count, fn, a, b, reps, secPerRep = 2, fps = 30) {
  const events = []; let t = 0;
  const frames = Math.round(secPerRep * fps);
  for (let r = 0; r < reps; r++) {
    for (let f = 0; f < frames; f++) {
      const ph = (1 - Math.cos((2 * Math.PI * f) / frames)) / 2; // 0 -> 1 -> 0
      const ev = count.update(fn(a + (b - a) * ph), t);
      if (ev) events.push(ev);
      t += 1000 / fps;
    }
  }
  // settle at start
  for (let f = 0; f < 10; f++) { const ev = count.update(fn(a), t); if (ev) events.push(ev); t += 33; }
  return events;
}

test('geometry: angle3 right angle', () => {
  assert.equal(Math.round(angle3({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 })), 90);
});

test('synthetic pose produces requested elbow angle', () => {
  const p = makePose({ elbow: 90 });
  assert.ok(Math.abs(M.elbow(p) - 90) < 1, M.elbow(p));
  assert.ok(Math.abs(M.hip(makePose({ hip: 120 })) - 120) < 1);
  assert.ok(Math.abs(M.knee(makePose({ knee: 100 })) - 100) < 1);
});

test('push-ups: 10 full reps counted, no partials', () => {
  const ex = EXERCISES.push_up;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (e) => ex.metric(makePose({ elbow: e, bodyHorizontal: true })), 170, 80, 10);
  assert.equal(ev.filter((e) => e.type === 'rep').length, 10);
  assert.equal(c.partials, 0);
});

test('push-ups: shallow reps become partials, not reps', () => {
  const ex = EXERCISES.push_up;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (e) => ex.metric(makePose({ elbow: e, bodyHorizontal: true })), 170, 112, 4);
  assert.equal(ev.filter((e) => e.type === 'rep').length, 0);
  assert.equal(ev.filter((e) => e.type === 'partial').length, 4);
});

test('jitter near start does not count', () => {
  const c = new RepCounter(EXERCISES.push_up.counter);
  let t = 0; let n = 0;
  for (let i = 0; i < 300; i++) { if (c.update(150 + Math.sin(i) * 6, t)) n++; t += 33; }
  assert.equal(n, 0);
});

test('too-fast reps are flagged', () => {
  const ex = EXERCISES.push_up;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (e) => e, 170, 80, 3, 0.6);
  const reps = ev.filter((e) => e.type === 'rep');
  assert.equal(reps.length, 3);
  assert.ok(reps.every((r) => r.tooFast));
});

test('shoulder press (starts low) counts 8', () => {
  const ex = EXERCISES.shoulder_press;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (e) => ex.metric(makePose({ elbow: e, armFromDown: 180 })), 80, 170, 8);
  assert.equal(ev.filter((e) => e.type === 'rep').length, 8);
});

test('lateral raise via abduction (front view) counts and flags too high', () => {
  const ex = EXERCISES.lateral_raise;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (a) => ex.metric(makePose({ abd: a })), 10, 85, 6);
  assert.equal(ev.filter((e) => e.type === 'rep').length, 6);
  const mon = new FormMonitor(ex.checks);
  for (let i = 0; i < 10; i++) mon.update(makePose({ abd: 120 }), i * 33);
  assert.deepEqual(mon.endRep(), ['high']);
});

test('deadlift counts hinge reps and flags rounded upper back', () => {
  const ex = EXERCISES.db_deadlift;
  const c = new RepCounter(ex.counter);
  const ev = sweep(c, (h) => ex.metric(makePose({ hip: h, torsoLean: 180 - h })), 175, 95, 5, 3);
  assert.equal(ev.filter((e) => e.type === 'rep').length, 5);
  const mon = new FormMonitor(ex.checks);
  for (let i = 0; i < 10; i++) mon.update(makePose({ hip: 100, torsoLean: 80, earOffset: 0.0 }), i * 33);
  assert.deepEqual(mon.endRep(), [], 'neutral back should be fine');
  // rounding: ear dropped well below the shoulder-hip line
  const rounded = makePose({ hip: 100, torsoLean: 80 });
  rounded.w[LM.L_EAR] = { x: rounded.w[LM.L_SH].x + 0.05, y: rounded.w[LM.L_SH].y + 0.14, z: 0.1 };
  for (let i = 0; i < 10; i++) mon.update(rounded, i * 33);
  assert.deepEqual(mon.endRep(), ['back']);
});

test('row flags standing too upright', () => {
  const mon = new FormMonitor(EXERCISES.row.checks);
  for (let i = 0; i < 10; i++) mon.update(makePose({ torsoLean: 10, elbow: 100 }), i * 33);
  assert.ok(mon.endRep().includes('hinge'));
  for (let i = 0; i < 10; i++) mon.update(makePose({ torsoLean: 60, elbow: 100 }), i * 33);
  assert.ok(!mon.endRep().includes('hinge'));
});

test('curl flags elbows drifting forward', () => {
  const mon = new FormMonitor(EXERCISES.curl.checks);
  for (let i = 0; i < 10; i++) mon.update(makePose({ elbow: 60, armFromDown: 45 }), i * 33);
  assert.ok(mon.endRep().includes('elbows'));
});

test('negative pull-up counts on reaching straight arms and times descent', () => {
  const ex = EXERCISES.negative;
  const c = new RepCounter(ex.counter);
  let t = 0; const evs = [];
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 10; i++) { c.update(60, t); t += 33; } // top
    for (let i = 0; i <= 120; i++) { const e = c.update(60 + (110 * i) / 120, t); if (e) evs.push(e); t += 33; } // 4 s down
    for (let i = 0; i < 20; i++) { c.update(170, t); t += 33; } // hang, then jump up again
  }
  assert.equal(evs.length, 3);
  assert.ok(evs.every((e) => e.ms > EXERCISES.negative.minDescentMs), evs.map((e) => e.ms).join());
});

test('hold timer accumulates only in position with short grace', () => {
  const h = new HoldTimer(); let t = 0;
  for (let i = 0; i < 31; i++) { h.update(true, t); t += 100; } // 3 s in
  for (let i = 0; i < 20; i++) { h.update(false, t); t += 100; } // 2 s out
  assert.ok(h.ms >= 3000 && h.ms <= 3800, h.ms);
});

test('dead hang detects arms overhead', () => {
  const p = makePose({ wristsUp: true });
  assert.equal(EXERCISES.dead_hang.inPosition(p), true);
  assert.equal(EXERCISES.dead_hang.inPosition(makePose({})), false);
});

test('world y axis is auto-aligned with image y', () => {
  const p = makePose({ elbow: 90 });
  const norm = p.w.map((q) => ({ x: q.x, y: q.y + 0.5, visibility: 0.95 }));
  const flipped = p.w.map((q) => ({ ...q, y: -q.y }));
  const a = new Pose(flipped, norm);
  assert.ok(M.torsoLean(a) < 10, M.torsoLean(a));
  const b = new Pose(p.w, norm);
  assert.ok(M.torsoLean(b) < 10);
});

test('every routine expands into steps of known exercises', () => {
  for (const id of Object.keys(ROUTINES)) {
    for (const stage of [1, 2, 4]) {
      const steps = buildSteps(id, { pullupStage: stage });
      assert.ok(steps.length > 5, id);
      for (const s of steps) assert.ok(EXERCISES[s.ex], `${id}: ${s.ex}`);
    }
  }
  const a = buildSteps('pumpA', { pullupStage: 1 });
  assert.equal(a.filter((s) => s.label && s.label.startsWith('Round')).length, 18);
});

test('plan calendar matches Google Calendar setup', () => {
  assert.deepEqual(planWeek(new Date(2026, 11, 7)), { cycle: 1, abs: 1 });
  assert.deepEqual(planWeek(new Date(2026, 11, 14)), { cycle: 2, abs: 2 });
  assert.deepEqual(planWeek(new Date(2027, 0, 4)), { cycle: 1, abs: 5 });
  assert.equal(todaysRoutine(new Date(2026, 11, 7)), 'push');
  assert.equal(todaysRoutine(new Date(2026, 11, 12)), 'pumpA'); // week 1 Saturday
  assert.equal(todaysRoutine(new Date(2026, 11, 19)), 'pumpB');
  assert.equal(todaysRoutine(new Date(2026, 11, 8)), 'run');
  assert.equal(ROUTINES.push.days(2)[0], 'https://darebee.com/programs/push-pull-legs-express.html?start=8');
  assert.equal(ROUTINES.legs.days(4)[2], 'https://darebee.com/programs/push-pull-legs-express.html?start=25');
});

test('Darebee image addresses follow the verified patterns', () => {
  assert.deepEqual(routineImages('push', 1), ['https://darebee.com/images/programs/PPLE/days/day01.jpg', 'https://darebee.com/images/programs/PPLE/days/day05.jpg']);
  assert.equal(routineImages('legs', 4)[2], 'https://darebee.com/images/programs/PPLE/days/day25.jpg');
  assert.equal(exerciseImage('row', 'pull', 2), 'https://darebee.com/images/programs/PPLE/days/day09.jpg');
  assert.equal(exerciseImage('row', 'pumpA', 3), 'https://darebee.com/images/workouts/upperbody-works-plus-workout.jpg');
  assert.equal(exerciseImage('row', 'pumpB', 3), 'https://darebee.com/images/programs/PPLE/days/day02.jpg');
  assert.equal(exerciseImage('push_up', 'push', 1), 'https://darebee.com/images/library/push-ups.jpg');
  for (const id of Object.keys(ROUTINES)) for (const st of buildSteps(id, { pullupStage: 2 })) assert.ok(exerciseImage(st.ex, id, 2), `${id}/${st.ex}`);
});

test('session summary text', () => {
  const txt = sessionSummary({
    date: new Date(2026, 11, 7).toISOString(), routineName: 'Push', week: 1,
    sets: [
      { ex: 'chest_press', block: 0, reps: 10, weight: 10, unit: 'reps', partials: 1, faults: {}, avgRepSec: 2.1 },
      { ex: 'chest_press', block: 0, reps: 8, weight: 10, unit: 'reps', faults: {}, avgRepSec: 2.3 },
      { ex: 'push_up', block: 4, reps: 6, unit: 'reps', faults: { body: 2 } },
    ],
  });
  assert.match(txt, /Chest press \/ floor press 10 kg: 10, 8 \(1 partial; ~2\.2s\/rep\)/);
  assert.match(txt, /Push-ups: 6 \(body not straight ×2\)/);
});

console.log(`\n${passed} passed`);
