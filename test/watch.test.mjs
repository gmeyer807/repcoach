// Run: node test/watch.test.mjs
import assert from 'node:assert/strict';
import { pickWorkout, summarizeWorkout, watchLine, fmtPace, grantedMap, sleepFor, restingEstimate, dayText } from '../watch.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

const w = (start, end, extra = {}) => ({ startDate: start, endDate: end, workoutType: 'strengthTraining', duration: (Date.parse(end) - Date.parse(start)) / 1000, totalEnergyBurned: 312.4, ...extra });

test('picks the workout that overlaps the session most', () => {
  const a = w('2026-12-07T15:00:00Z', '2026-12-07T15:20:00Z');
  const b = w('2026-12-07T16:02:00Z', '2026-12-07T16:55:00Z');
  assert.equal(pickWorkout([a, b], '2026-12-07T16:00:00Z', '2026-12-07T16:50:00Z'), b);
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
  const hr = [100, 140, 171, 0, 300].map((value) => ({ value }));
  const d = summarizeWorkout(w('2026-12-07T16:00:00Z', '2026-12-07T16:46:00Z'), hr);
  assert.equal(d.minutes, 46); assert.equal(d.kcal, 312); assert.equal(d.avgHr, 137); assert.equal(d.maxHr, 171);
  assert.equal(d.km, undefined);
  assert.equal(watchLine(d), 'Watch: 46 min · avg 137 / max 171 bpm · 312 kcal');
});

test('runs get distance and pace', () => {
  const d = summarizeWorkout(w('2026-12-08T14:00:00Z', '2026-12-08T14:19:00Z', { workoutType: 'running', totalDistance: 3000 }));
  assert.equal(d.km, 3); assert.equal(d.paceSecPerKm, 380); assert.equal(fmtPace(380), '6:20/km');
  assert.match(watchLine(d), /3 km at 6:20\/km/);
});

test('typed-in data is labelled', () => {
  assert.match(watchLine({ source: 'manual', minutes: 40, avgHr: 120 }), /^Watch \(typed in\): 40 min · avg 120 bpm/);
});

test('reads granted permissions in both plugin shapes', () => {
  assert.deepEqual(grantedMap({ READ_WORKOUTS: true }), { READ_WORKOUTS: true });
  assert.deepEqual(grantedMap([{ READ_WORKOUTS: true }, { READ_HEART_RATE: true }]), { READ_WORKOUTS: true, READ_HEART_RATE: true });
});

const day = Date.parse('2026-12-03T00:00:00+02:00');
const night = {
  startDate: '2026-12-02T21:40:00Z', endDate: '2026-12-03T05:05:00Z',
  stages: [
    { stage: 'light', durationMinutes: 250, startDate: '', endDate: '' },
    { stage: 'deep', durationMinutes: 65, startDate: '', endDate: '' },
    { stage: 'rem', durationMinutes: 90, startDate: '', endDate: '' },
    { stage: 'awake', durationMinutes: 40, startDate: '', endDate: '' },
  ],
};

test('last night’s sleep with stages; ignores an afternoon nap', () => {
  const nap = { startDate: '2026-12-03T13:00:00Z', endDate: '2026-12-03T13:40:00Z' };
  const s = sleepFor([night, nap], day);
  assert.equal(s.asleepMin, 405); assert.equal(s.deep, 65); assert.equal(s.rem, 90); assert.equal(s.awake, 40); assert.equal(s.inBedMin, 445);
  assert.equal(sleepFor([], day), null);
});

test('resting heart rate estimate ignores outliers', () => {
  const hr = [...Array(94).fill(64), 52, 53, 54, 55, 56, 57, 20].map((value) => ({ value }));
  assert.equal(restingEstimate(hr), 57);
  assert.equal(restingEstimate([{ value: 60 }]), undefined);
});

test('day summary text', () => {
  const t = dayText({ dayStart: day, sleep: sleepFor([night], day), restingHr: 58, restingEst: true, steps: 8432, distanceKm: 6.1,
    totalKcal: 2650, activeKcal: 520, workouts: [{ type: 'running', minutes: 32, km: 4.1, avgHr: 150 }], spo2: 96 }, 'Africa/Johannesburg');
  assert.match(t, /^Watch day – Thu, 03 Dec 2026/);
  assert.match(t, /Sleep \(last night\): 6 h 45 min asleep, 23:40–07:05 · deep 1 h 05 min · REM 1 h 30 min/);
  assert.match(t, /Resting HR: 58 bpm \(est\. from overnight heart rate\)/);
  assert.match(t, /Steps: 8 432 · 6\.1 km/);
  assert.match(t, /Calories burned: 2 650 total · 520 active/);
  assert.match(t, /Workouts: Run 32 min \(4\.1 km\), avg 150 bpm/);
  assert.match(t, /Overnight: SpO2 96%/);
});

test('extra Samsung Health data in the day text', () => {
  const t = dayText({ dayStart: day, hrDay: { min: 54, avg: 82, max: 187 }, floors: 6, waterL: 1.5, foodProtein: 90,
    vo2max: { value: 44.2, date: '2026-12-04T16:00:00Z' }, bloodPressure: { sys: 118, dia: 76, date: '2026-12-01T08:00:00Z' } }, 'Africa/Johannesburg');
  assert.match(t, /Heart rate today: min 54 · avg 82 · max 187 bpm/);
  assert.match(t, /6 floors/);
  assert.match(t, /Logged in Samsung Health: water 1\.5 L · protein 90 g/);
  assert.match(t, /Latest: VO2 max 44\.2 \(04 Dec\) · BP 118\/76 \(01 Dec\)/);
});

console.log(`\n${passed} passed`);
