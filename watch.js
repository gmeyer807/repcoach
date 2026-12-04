// Watch data via Android Health Connect (Galaxy Watch → Samsung Health → Health Connect → RepCoach).
// Only works inside the Android app; in the browser `available()` is false and the UI offers manual entry.
// The pure helpers at the top have no browser dependencies so they run in node tests.

/** Session window padding: the watch workout may start before / end after the RepCoach session. */
export const PAD_MS = 20 * 60 * 1000;
const H = 3600000;

const round = (x, d = 0) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : undefined);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
function overlap(a0, a1, b0, b1) { return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)); }

const TYPE_NAMES = { running: 'Run', runningTreadmill: 'Treadmill run', walking: 'Walk', hiking: 'Hike', strengthTraining: 'Strength',
  traditionalStrengthTraining: 'Strength', functionalStrengthTraining: 'Strength', weightlifting: 'Weights', calisthenics: 'Calisthenics',
  highIntensityIntervalTraining: 'HIIT', yoga: 'Yoga', stretching: 'Stretching', cycling: 'Cycling', swimming: 'Swim', other: 'Workout' };
export const typeName = (t) => TYPE_NAMES[t] || (t ? t.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) : 'Workout');
export const isRunType = (t) => /run|walk|hik/i.test(t || '');

/**
 * Pick the watch workout that best matches a session window: largest time overlap,
 * ties broken by closest start time. Returns null when nothing overlaps the padded window.
 */
export function pickWorkout(workouts, startIso, endIso) {
  const s = Date.parse(startIso); const e = Date.parse(endIso || startIso);
  let best = null; let bestScore = -1;
  for (const w of workouts || []) {
    const ws = Date.parse(w.startDate); const we = Date.parse(w.endDate);
    const ov = overlap(s - PAD_MS, e + PAD_MS, ws, we);
    if (ov <= 0) continue;
    const score = ov - Math.abs(ws - s) / 1000;
    if (score > bestScore) { best = w; bestScore = score; }
  }
  return best;
}

/** Turn a Health Connect workout (+ its heart-rate samples) into the compact record stored with a session. */
export function summarizeWorkout(w, hrSamples = []) {
  if (!w) return null;
  const hr = hrSamples.map((x) => x.value).filter((b) => b > 30 && b < 230);
  const secs = w.duration || (Date.parse(w.endDate) - Date.parse(w.startDate)) / 1000;
  const km = w.totalDistance ? round(w.totalDistance / 1000, 2) : undefined;
  const out = {
    source: 'watch',
    type: w.workoutType || 'other',
    start: w.startDate, end: w.endDate,
    minutes: round(secs / 60, 0),
    kcal: w.totalEnergyBurned ? round(w.totalEnergyBurned, 0) : undefined,
    avgHr: hr.length ? round(avg(hr), 0) : undefined,
    maxHr: hr.length ? Math.max(...hr) : undefined,
    km: km && km >= 0.05 ? km : undefined,
  };
  if (out.km && secs) out.paceSecPerKm = Math.round(secs / out.km);
  return out;
}

export const fmtPace = (sec) => (Number.isFinite(sec) ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}/km` : '');
const fmtHm = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, '0')} min` : `${Math.round(min)} min`);
const clock = (iso, tz) => new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz });
const num = (n) => Math.round(n).toLocaleString('en-ZA').replace(/ /g, ' ');

/** One summary line, e.g. "Watch: 46 min · avg 128 / max 171 bpm · 310 kcal · 3.02 km at 6:12/km". */
export function watchLine(d) {
  if (!d) return '';
  const parts = [];
  if (d.minutes) parts.push(`${d.minutes} min`);
  if (d.avgHr || d.maxHr) parts.push(`${d.avgHr ? `avg ${d.avgHr}` : ''}${d.avgHr && d.maxHr ? ' / ' : ''}${d.maxHr ? `max ${d.maxHr}` : ''} bpm`);
  if (d.kcal) parts.push(`${d.kcal} kcal`);
  if (d.km) parts.push(`${d.km} km${d.paceSecPerKm ? ` at ${fmtPace(d.paceSecPerKm)}` : ''}`);
  return `${d.source === 'manual' ? 'Watch (typed in)' : 'Watch'}: ${parts.join(' · ') || 'no data'}`;
}

/** Granted map from the old plugin shape (kept for tests / safety). */
export function grantedMap(permissions) {
  if (Array.isArray(permissions)) return Object.assign({}, ...permissions);
  return permissions && typeof permissions === 'object' ? permissions : {};
}

// ---------------- daily summary (pure) ----------------

/**
 * Last night's sleep for the day starting at dayStartMs: sessions that end between
 * 18:00 the evening before and 14:00 on the day. Naps later in the day are ignored.
 */
export function sleepFor(samples, dayStartMs) {
  const ss = (samples || []).filter((s) => { const e = Date.parse(s.endDate); return e > dayStartMs - 6 * H && e <= dayStartMs + 14 * H; });
  if (!ss.length) return null;
  const stage = { deep: 0, rem: 0, light: 0, awake: 0, asleep: 0 };
  let asleep = 0; let inBed = 0; let staged = false;
  for (const s of ss) {
    inBed += (Date.parse(s.endDate) - Date.parse(s.startDate)) / 60000;
    if (s.stages?.length) {
      staged = true;
      for (const st of s.stages) {
        const m = st.durationMinutes ?? (Date.parse(st.endDate) - Date.parse(st.startDate)) / 60000;
        if (st.stage in stage) stage[st.stage] += m;
        if (!['awake', 'inBed'].includes(st.stage)) asleep += m;
      }
    }
  }
  if (!staged) asleep = inBed;
  return {
    start: ss.map((s) => s.startDate).sort()[0], end: ss.map((s) => s.endDate).sort().at(-1),
    asleepMin: round(asleep, 0), inBedMin: round(inBed, 0),
    deep: round(stage.deep, 0), rem: round(stage.rem, 0), light: round(stage.light + stage.asleep, 0), awake: round(stage.awake, 0), staged,
  };
}

/** Resting heart rate estimate: 5th percentile of heart-rate samples (sleep samples when available). */
export function restingEstimate(hrSamples) {
  const v = (hrSamples || []).map((x) => x.value).filter((b) => b > 30 && b < 150).sort((a, b) => a - b);
  if (v.length < 10) return undefined;
  return Math.round(v[Math.floor(v.length * 0.05)]);
}

/** Text block for the end-of-day message. */
export function dayText(d, tz) {
  const date = new Date(d.dayStart).toLocaleDateString('en-ZA', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: tz });
  const L = [`Watch day – ${date}`];
  const s = d.sleep;
  if (s) {
    const st = s.staged ? ` · deep ${fmtHm(s.deep)} · REM ${fmtHm(s.rem)} · light ${fmtHm(s.light)} · awake ${fmtHm(s.awake)}` : '';
    L.push(`Sleep (last night): ${fmtHm(s.asleepMin)} asleep, ${clock(s.start, tz)}–${clock(s.end, tz)}${st}`);
  } else L.push('Sleep: no data (wear the watch to bed)');
  if (d.restingHr) L.push(`Resting HR: ${d.restingHr} bpm${d.restingEst ? ' (est. from overnight heart rate)' : ''}`);
  const act = [];
  if (d.steps) act.push(`Steps: ${num(d.steps)}`);
  if (d.distanceKm) act.push(`${d.distanceKm} km`);
  if (act.length) L.push(act.join(' · '));
  const cal = [];
  if (d.totalKcal) cal.push(`${num(d.totalKcal)} total`);
  if (d.activeKcal) cal.push(`${num(d.activeKcal)} active`);
  if (cal.length) L.push(`Calories burned: ${cal.join(' · ')}`);
  if (d.workouts?.length) L.push(`Workouts: ${d.workouts.map((w) => `${typeName(w.type)} ${w.minutes} min${w.km ? ` (${w.km} km)` : ''}${w.avgHr ? `, avg ${w.avgHr} bpm` : ''}`).join(' · ')}`);
  const vit = [];
  if (d.spo2) vit.push(`SpO2 ${d.spo2}%`);
  if (d.hrv) vit.push(`HRV ${d.hrv} ms`);
  if (d.breathing) vit.push(`breathing ${d.breathing}/min`);
  if (vit.length) L.push(`Overnight: ${vit.join(' · ')}`);
  const on = (iso) => new Date(iso).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', timeZone: tz });
  if (d.hrDay) L.push(`Heart rate today: min ${d.hrDay.min} · avg ${d.hrDay.avg} · max ${d.hrDay.max} bpm`);
  const more = [];
  if (d.floors) more.push(`${d.floors} floors`);
  if (d.basalKcal) more.push(`BMR ${num(d.basalKcal)} kcal`);
  if (d.mindfulMin) more.push(`${d.mindfulMin} min mindfulness`);
  if (more.length) L.push(more.join(' · '));
  const food = [];
  if (d.waterL) food.push(`water ${d.waterL} L`);
  if (d.foodKcal) food.push(`food ${num(d.foodKcal)} kcal`);
  if (d.foodProtein) food.push(`protein ${d.foodProtein} g`);
  if (food.length) L.push(`Logged in Samsung Health: ${food.join(' · ')}`);
  if (d.weight) L.push(`Weight: ${d.weight.kg} kg (${on(d.weight.date)})`);
  const body = [];
  if (d.vo2max) body.push(`VO2 max ${d.vo2max.value} (${on(d.vo2max.date)})`);
  if (d.bodyFat) body.push(`body fat ${d.bodyFat.value}% (${on(d.bodyFat.date)})`);
  if (d.bloodPressure) body.push(`BP ${d.bloodPressure.sys}/${d.bloodPressure.dia} (${on(d.bloodPressure.date)})`);
  if (d.bodyTemp) body.push(`temp ${d.bodyTemp.value} °C (${on(d.bodyTemp.date)})`);
  if (d.glucose) body.push(`glucose ${d.glucose.value} mg/dL (${on(d.glucose.date)})`);
  if (body.length) L.push(`Latest: ${body.join(' · ')}`);
  return L.join('\n');
}

// ---------------- native bridge (Android app only) ----------------
// Everything Health Connect can share that matters for training, recovery and nutrition.
const READ = ['workouts', 'heartRate', 'calories', 'totalCalories', 'basalCalories', 'distance', 'steps', 'flightsClimbed', 'sleep',
  'restingHeartRate', 'heartRateVariability', 'oxygenSaturation', 'respiratoryRate', 'vo2Max', 'weight', 'bodyFat', 'height',
  'bloodPressure', 'bloodGlucose', 'bodyTemperature', 'dietaryWater', 'dietaryEnergyConsumed', 'dietaryProtein', 'mindfulness'];
let Health = null;

export async function init() {
  try {
    const { Capacitor, registerPlugin } = await import('./vendor/capacitor-core.js');
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return false;
    Health = registerPlugin('Health');
    return true;
  } catch { return false; }
}
export const available = () => !!Health;

export let lastError = '';
/** 'ok' | 'no-permission' | 'no-health-connect' | 'web' */
export async function status() {
  if (!Health) return 'web';
  lastError = '';
  try {
    const a = await Health.isAvailable();
    if (!a.available) { lastError = a.reason || ''; return 'no-health-connect'; }
  } catch (e) { lastError = e?.message || String(e); return 'no-health-connect'; }
  try {
    const { readAuthorized = [] } = await Health.checkAuthorization({ read: READ });
    return readAuthorized.includes('workouts') && readAuthorized.includes('heartRate') ? 'ok' : 'no-permission';
  } catch (e) { lastError = e?.message || String(e); return 'no-permission'; }
}
export async function connect() {
  if (!Health) return 'web';
  try { await Health.requestAuthorization({ read: READ }); } catch (e) { lastError = e?.message || String(e); }
  return status();
}
export async function openSettings() { try { await Health?.openHealthConnectSettings(); } catch { /* ignore */ } }

const iso = (ms) => new Date(ms).toISOString();
async function samples(dataType, fromMs, toMs) {
  try { return (await Health.readSamples({ dataType, startDate: iso(fromMs), endDate: iso(toMs), limit: 0, ascending: true })).samples || []; } catch { return []; }
}
async function total(dataType, fromMs, toMs) {
  try {
    const { samples: s } = await Health.queryAggregated({ dataType, startDate: iso(fromMs), endDate: iso(toMs), bucket: 'day', aggregation: 'sum' });
    const v = (s || []).reduce((a, x) => a + (x.values?.sum ?? x.value ?? 0), 0);
    return v || undefined;
  } catch { return undefined; }
}

/** Workouts recorded in [from, to], newest first, each with its heart-rate samples. */
export async function workouts(fromIso, toIso) {
  if (!Health) return [];
  const { workouts: ws } = await Health.queryWorkouts({ startDate: fromIso, endDate: toIso, limit: 0, ascending: false });
  const out = [];
  for (const w of ws || []) out.push({ w, hr: await samples('heartRate', Date.parse(w.startDate), Date.parse(w.endDate)) });
  return out;
}

/** Find and summarise the watch workout for a RepCoach session. Null when none found. */
export async function forSession(rec) {
  const s = Date.parse(rec.date); const e = Date.parse(rec.end || rec.date) || s + H;
  const list = await workouts(iso(s - PAD_MS), iso(e + PAD_MS));
  const best = pickWorkout(list.map((x) => x.w), rec.date, rec.end);
  return best ? summarizeWorkout(best, list.find((x) => x.w === best).hr) : null;
}

/** Everything the watch knows about one day (local midnight dayStartMs). */
export async function day(dayStartMs) {
  const end = Math.min(dayStartMs + 24 * H, Date.now());
  const d = { dayStart: dayStartMs };
  d.sleep = sleepFor(await samples('sleep', dayStartMs - 12 * H, dayStartMs + 14 * H), dayStartMs);
  const nightFrom = d.sleep ? Date.parse(d.sleep.start) : dayStartMs - 2 * H;
  const nightTo = d.sleep ? Date.parse(d.sleep.end) : dayStartMs + 7 * H;
  const rhr = (await samples('restingHeartRate', dayStartMs, end)).map((x) => x.value);
  if (rhr.length) d.restingHr = Math.round(rhr.at(-1));
  else {
    // Only estimate from overnight heart rate: daytime readings overstate resting HR.
    d.restingHr = restingEstimate(await samples('heartRate', nightFrom, nightTo)); d.restingEst = !!d.restingHr;
  }
  d.steps = await total('steps', dayStartMs, end);
  const dist = await total('distance', dayStartMs, end); if (dist) d.distanceKm = round(dist / 1000, 1);
  d.activeKcal = await total('calories', dayStartMs, end);
  d.totalKcal = await total('totalCalories', dayStartMs, end);
  try { d.workouts = (await workouts(iso(dayStartMs), iso(end))).reverse().map(({ w, hr }) => summarizeWorkout(w, hr)); } catch { d.workouts = []; }
  const ov = async (t) => { const v = (await samples(t, nightFrom, nightTo)).map((x) => x.value); return v.length ? avg(v) : undefined; };
  d.spo2 = round(await ov('oxygenSaturation'), 0);
  d.hrv = round(await ov('heartRateVariability'), 0);
  d.breathing = round(await ov('respiratoryRate'), 0);
  const wt = (await samples('weight', dayStartMs - 7 * 24 * H, end)).at(-1);
  if (wt) d.weight = { kg: round(wt.value, 1), date: wt.startDate };
  // heart rate across the whole day
  const hrDay = (await samples('heartRate', dayStartMs, end)).map((x) => x.value).filter((b) => b > 30 && b < 230);
  if (hrDay.length) d.hrDay = { min: Math.min(...hrDay), avg: round(avg(hrDay), 0), max: Math.max(...hrDay), n: hrDay.length };
  const sum = async (t) => { const v = (await samples(t, dayStartMs, end)).reduce((a, x) => a + (x.value || 0), 0); return v || undefined; };
  d.floors = round(await sum('flightsClimbed'), 0);
  d.basalKcal = await total('basalCalories', dayStartMs, end);
  d.waterL = round(await sum('dietaryWater'), 1);
  d.foodKcal = round(await sum('dietaryEnergyConsumed'), 0);
  d.foodProtein = round(await sum('dietaryProtein'), 0);
  d.mindfulMin = round(await sum('mindfulness'), 0);
  // latest body / vitals readings (last 30 days)
  const latest = async (t) => (await samples(t, dayStartMs - 30 * 24 * H, end)).at(-1);
  const v = await latest('vo2Max'); if (v) d.vo2max = { value: round(v.value, 1), date: v.startDate };
  const bf = await latest('bodyFat'); if (bf) d.bodyFat = { value: round(bf.value, 1), date: bf.startDate };
  const bp = await latest('bloodPressure'); if (bp) d.bloodPressure = { sys: round(bp.systolic, 0), dia: round(bp.diastolic, 0), date: bp.startDate };
  const bt = await latest('bodyTemperature'); if (bt) d.bodyTemp = { value: round(bt.value, 1), date: bt.startDate };
  const bg = await latest('bloodGlucose'); if (bg) d.glucose = { value: round(bg.value, 0), date: bg.startDate };
  return d;
}
