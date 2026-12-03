// Watch data via Android Health Connect (Galaxy Watch → Samsung Health → Health Connect → RepCoach).
// Only works inside the Android app; in the browser `available()` is false and the UI offers manual entry.
// The pure helpers at the top have no browser dependencies so they run in node tests.

/** Session window padding: the watch workout may start before / end after the RepCoach session. */
export const PAD_MS = 20 * 60 * 1000;

const round = (x, d = 0) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : undefined);

/** Overlap in ms between [a0,a1] and [b0,b1]. */
function overlap(a0, a1, b0, b1) { return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)); }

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

/** Per-km split times (seconds) from GPS route samples. Returns [] without a usable route. */
export function kmSplits(route) {
  if (!route || route.length < 2) return [];
  const R = 6371000; const rad = (d) => (d * Math.PI) / 180;
  const dist = (p, q) => {
    const dLat = rad(q.lat - p.lat); const dLng = rad(q.lng - p.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(p.lat)) * Math.cos(rad(q.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const splits = []; let acc = 0; let mark = Date.parse(route[0].timestamp);
  for (let i = 1; i < route.length; i++) {
    const d = dist(route[i - 1], route[i]);
    const t0 = Date.parse(route[i - 1].timestamp); const t1 = Date.parse(route[i].timestamp);
    if (acc + d >= 1000 && d > 0) {
      const tCross = t0 + ((1000 - acc) / d) * (t1 - t0);
      splits.push(Math.round((tCross - mark) / 1000));
      mark = tCross; acc = acc + d - 1000;
    } else acc += d;
  }
  return splits;
}

/** Turn a Health Connect workout into the compact record RepCoach stores with a session. */
export function summarizeWorkout(w) {
  if (!w) return null;
  const hr = (w.heartRate || []).map((x) => x.bpm).filter((b) => b > 30 && b < 230);
  const durMin = round((w.duration || (Date.parse(w.endDate) - Date.parse(w.startDate)) / 1000) / 60, 0);
  const km = w.distance ? round(w.distance / 1000, 2) : undefined;
  const out = {
    source: 'watch',
    type: w.workoutType || 'OTHER',
    start: w.startDate, end: w.endDate,
    minutes: durMin,
    kcal: w.calories ? round(w.calories, 0) : undefined,
    avgHr: hr.length ? round(hr.reduce((a, b) => a + b, 0) / hr.length, 0) : undefined,
    maxHr: hr.length ? Math.max(...hr) : undefined,
    km: km && km >= 0.05 ? km : undefined,
  };
  if (out.km && durMin) out.paceSecPerKm = Math.round(((w.duration || durMin * 60)) / out.km);
  const splits = kmSplits(w.route);
  if (splits.length) out.splits = splits;
  return out;
}

export const fmtPace = (sec) => (Number.isFinite(sec) ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}/km` : '');

/** One summary line, e.g. "Watch: 46 min · avg 128 / max 171 bpm · 310 kcal · 3.02 km at 6:12/km". */
export function watchLine(d) {
  if (!d) return '';
  const parts = [];
  if (d.minutes) parts.push(`${d.minutes} min`);
  if (d.avgHr || d.maxHr) parts.push(`${d.avgHr ? `avg ${d.avgHr}` : ''}${d.avgHr && d.maxHr ? ' / ' : ''}${d.maxHr ? `max ${d.maxHr}` : ''} bpm`);
  if (d.kcal) parts.push(`${d.kcal} kcal`);
  if (d.km) parts.push(`${d.km} km${d.paceSecPerKm ? ` at ${fmtPace(d.paceSecPerKm)}` : ''}`);
  let line = `${d.source === 'manual' ? 'Watch (typed in)' : 'Watch'}: ${parts.join(' · ') || 'no data'}`;
  if (d.splits?.length) line += `\nKm splits: ${d.splits.map(fmtPace).map((s) => s.replace('/km', '')).join(', ')}`;
  return line;
}

// ---------------- native bridge (Android app only) ----------------
const PERMS = ['READ_WORKOUTS', 'READ_HEART_RATE', 'READ_TOTAL_CALORIES', 'READ_ACTIVE_CALORIES', 'READ_DISTANCE', 'READ_ROUTE'];
let Health = null;

export async function init() {
  try {
    const { Capacitor, registerPlugin } = await import('./vendor/capacitor-core.js');
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return false;
    Health = registerPlugin('HealthPlugin');
    return true;
  } catch { return false; }
}
export const available = () => !!Health;

/** Granted map from the plugin: Android returns { NAME: bool }, iOS an array of { NAME: bool }. */
export function grantedMap(permissions) {
  if (Array.isArray(permissions)) return Object.assign({}, ...permissions);
  return permissions && typeof permissions === 'object' ? permissions : {};
}

export let lastError = '';
/** 'ok' | 'no-permission' | 'no-health-connect' | 'web' */
export async function status() {
  if (!Health) return 'web';
  lastError = '';
  try {
    const { available: a } = await Health.isHealthAvailable();
    if (!a) return 'no-health-connect';
  } catch (e) { lastError = e?.message || String(e); return 'no-health-connect'; }
  try {
    const { permissions } = await Health.checkHealthPermissions({ permissions: PERMS });
    const granted = grantedMap(permissions);
    return granted.READ_WORKOUTS && granted.READ_HEART_RATE ? 'ok' : 'no-permission';
  } catch (e) { lastError = e?.message || String(e); return 'no-permission'; }
}
export async function connect() {
  if (!Health) return 'web';
  try { await Health.requestHealthPermissions({ permissions: PERMS }); } catch { /* user closed the sheet */ }
  return status();
}
export async function openSettings() { try { await Health?.openHealthConnectSettings(); } catch { /* ignore */ } }

/** Workouts recorded in [from, to], newest first, with heart rate (and route when asked). */
export async function workouts(fromIso, toIso, { route = false } = {}) {
  if (!Health) return [];
  const { workouts: ws } = await Health.queryWorkouts({ startDate: fromIso, endDate: toIso, includeHeartRate: true, includeRoute: route, includeSteps: false });
  return (ws || []).sort((a, b) => Date.parse(b.startDate) - Date.parse(a.startDate));
}

/** Find and summarise the watch workout for a RepCoach session. Null when none found. */
export async function forSession(rec) {
  const s = Date.parse(rec.date); const e = Date.parse(rec.end || rec.date) || s + 3600000;
  const ws = await workouts(new Date(s - PAD_MS).toISOString(), new Date(e + PAD_MS).toISOString());
  return summarizeWorkout(pickWorkout(ws, rec.date, rec.end));
}
