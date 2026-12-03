// Run: node test/watch.test.mjs
import assert from 'node:assert/strict';
import { pickWorkout, summarizeWorkout, kmSplits, watchLine, fmtPace, grantedMap } from '../watch.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

const w = (start, end, extra = {}) => ({ startDate: start, endDate: end, workoutType: 'STRENGTH_TRAINING', duration: (Date.parse(end) - Date.parse(start)) / 1000, calories: 312.4, ...extra });

test('picks the workout that overlaps the session most', () => {
  const a = w('2026-12-07T15:00:00Z', '2026-12-07T15:20:00Z');
  const b = w('2026-12-07T16:02:00Z', '2026-12-07T16:55:00Z');
  const got = pickWorkout([a, b], '2026-12-07T16:00:00Z', '2026-12-07T16:50:00Z');
  assert.equal(got, b);
});

test('accepts a watch workout started a few minutes early', () => {
  const a = w('2026-12-07T15:50:00Z', '2026-12-07T16:40:00Z');
  assert.equal(pickWorkout([a], '2026-12-07T16:00:00Z', '2026-12-07T16:45:00Z'), a);
});

test('returns null when nothing is near the session', () => {
  const a = w('2026-12-07T08:00:00Z', '2026-12-07T08:30:00Z');
  assert.equal(pickWorkout([a], '2026-12-07T16:00:00Z', '2026-12-07T16:45:00Z'), null);
  assert.equal(pickWorkout([], '2026-12-07T16:00:00Z'), null);
});

test('summarises heart rate, calories and duration', () => {
  const hr = [{ bpm: 100 }, { bpm: 140 }, { bpm: 171 }, { bpm: 0 }, { bpm: 300 }];
  const d = summarizeWorkout(w('2026-12-07T16:00:00Z', '2026-12-07T16:46:00Z', { heartRate: hr }));
  assert.equal(d.minutes, 46); assert.equal(d.kcal, 312); assert.equal(d.avgHr, 137); assert.equal(d.maxHr, 171);
  assert.equal(d.km, undefined);
  assert.equal(watchLine(d), 'Watch: 46 min · avg 137 / max 171 bpm · 312 kcal');
});

test('runs get distance and pace', () => {
  const d = summarizeWorkout(w('2026-12-08T14:00:00Z', '2026-12-08T14:19:00Z', { workoutType: 'RUNNING', distance: 3000 }));
  assert.equal(d.km, 3); assert.equal(d.paceSecPerKm, 380); assert.equal(fmtPace(380), '6:20/km');
  assert.match(watchLine(d), /3 km at 6:20\/km/);
});

test('km splits from a GPS route', () => {
  // straight line north, 1 degree latitude ≈ 111.2 km; 0.001° ≈ 111 m. 10 m/s steady for 2.2 km.
  const t0 = Date.parse('2026-12-08T14:00:00Z');
  const route = Array.from({ length: 21 }, (_, i) => ({ timestamp: new Date(t0 + i * 11120).toISOString(), lat: -26 + i * 0.001, lng: 28 }));
  const sp = kmSplits(route);
  assert.equal(sp.length, 2);
  for (const x of sp) assert.ok(Math.abs(x - 100) <= 1, `split ${x}`);
  assert.deepEqual(kmSplits([]), []);
});

test('typed-in data is labelled', () => {
  assert.match(watchLine({ source: 'manual', minutes: 40, avgHr: 120 }), /^Watch \(typed in\): 40 min · avg 120 bpm/);
});

test('reads granted permissions in both plugin shapes', () => {
  assert.deepEqual(grantedMap({ READ_WORKOUTS: true, READ_HEART_RATE: false }), { READ_WORKOUTS: true, READ_HEART_RATE: false });
  assert.deepEqual(grantedMap([{ READ_WORKOUTS: true }, { READ_HEART_RATE: true }]), { READ_WORKOUTS: true, READ_HEART_RATE: true });
  assert.deepEqual(grantedMap(undefined), {});
});

console.log(`\n${passed} passed`);
