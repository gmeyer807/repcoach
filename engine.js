// RepCoach engine: pose geometry, rep counting, holds and form checks.
// Pure logic, no DOM — runs in the browser and in node tests.

export const LM = {
  NOSE: 0, L_EAR: 7, R_EAR: 8,
  L_SH: 11, R_SH: 12, L_EL: 13, R_EL: 14, L_WR: 15, R_WR: 16,
  L_HIP: 23, R_HIP: 24, L_KN: 25, R_KN: 26, L_AN: 27, R_AN: 28,
};

const SIDE = {
  L: { ear: LM.L_EAR, sh: LM.L_SH, el: LM.L_EL, wr: LM.L_WR, hip: LM.L_HIP, kn: LM.L_KN, an: LM.L_AN },
  R: { ear: LM.R_EAR, sh: LM.R_SH, el: LM.R_EL, wr: LM.R_WR, hip: LM.R_HIP, kn: LM.R_KN, an: LM.R_AN },
};

// ---------- vector maths (world landmarks: metres, y points down) ----------
const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const len = (u) => Math.hypot(u[0], u[1], u[2]);
const DEG = 180 / Math.PI;
export const UP = [0, -1, 0];
export const DOWN = [0, 1, 0];

export function vecAngle(u, v) {
  const d = len(u) * len(v);
  if (!d) return NaN;
  return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / d))) * DEG;
}
/** Angle at b formed by a-b-c, in degrees (180 = straight). */
export function angle3(a, b, c) { return vecAngle(sub(a, b), sub(c, b)); }
export const dist = (a, b) => len(sub(a, b));

// ---------- pose wrapper ----------
/**
 * Wrap a MediaPipe result for one person.
 * world: worldLandmarks[0] (metres), norm: landmarks[0] (image coords with visibility)
 */
export class Pose {
  constructor(world, norm) {
    this.n = norm;
    this.w = Pose.alignY(world, norm);
  }
  /**
   * Make sure world y points down like image y, by checking that world and image
   * heights are positively correlated across the visible landmarks. Insurance
   * against any change in the model's world-axis convention.
   */
  static alignY(world, norm) {
    if (!norm || !world) return world;
    let mw = 0; let mn = 0; let k = 0;
    const ok = (i) => norm[i] && typeof norm[i].y === 'number' && (norm[i].visibility ?? 1) > 0.5;
    for (let i = 0; i < world.length; i++) if (ok(i)) { mw += world[i].y; mn += norm[i].y; k++; }
    if (k < 4) return world;
    mw /= k; mn /= k;
    let cov = 0;
    for (let i = 0; i < world.length; i++) if (ok(i)) cov += (world[i].y - mw) * (norm[i].y - mn);
    return cov >= 0 ? world : world.map((p) => ({ ...p, y: -p.y }));
  }
  p(i) { return this.w[i]; }
  vis(i) { const n = this.n && this.n[i]; return n ? (n.visibility ?? 1) : 0; }
  visible(ids, min = 0.5) { return ids.every((i) => this.vis(i) >= min); }
  /** Pick the body side the camera sees best for the given joint names. */
  side(parts) {
    const score = (s) => parts.reduce((t, k) => t + this.vis(SIDE[s][k]), 0);
    return score('L') >= score('R') ? SIDE.L : SIDE.R;
  }
}

// ---------- metric helpers ----------
const MINVIS = 0.5;
function sideAngle(pose, a, b, c) {
  const s = pose.side([a, b, c]);
  if (!pose.visible([s[a], s[b], s[c]], MINVIS)) return null;
  return angle3(pose.p(s[a]), pose.p(s[b]), pose.p(s[c]));
}
function bothAngle(pose, a, b, c, mode = 'avg') {
  const vals = [SIDE.L, SIDE.R]
    .filter((s) => pose.visible([s[a], s[b], s[c]], MINVIS))
    .map((s) => angle3(pose.p(s[a]), pose.p(s[b]), pose.p(s[c])));
  if (!vals.length) return null;
  if (mode === 'min') return Math.min(...vals);
  if (mode === 'max') return Math.max(...vals);
  return vals.reduce((x, y) => x + y, 0) / vals.length;
}
function segFromVertical(pose, from, to, ref) {
  const s = pose.side([from, to]);
  if (!pose.visible([s[from], s[to]], MINVIS)) return null;
  return vecAngle(sub(pose.p(s[to]), pose.p(s[from])), ref);
}
function bothSegFromVertical(pose, from, to, ref) {
  const vals = [SIDE.L, SIDE.R]
    .filter((s) => pose.visible([s[from], s[to]], MINVIS))
    .map((s) => vecAngle(sub(pose.p(s[to]), pose.p(s[from])), ref));
  if (!vals.length) return null;
  return { avg: vals.reduce((x, y) => x + y, 0) / vals.length, diff: vals.length === 2 ? Math.abs(vals[0] - vals[1]) : 0 };
}

export const M = {
  elbow: (p) => sideAngle(p, 'sh', 'el', 'wr'),
  elbowBoth: (p) => bothAngle(p, 'sh', 'el', 'wr'),
  knee: (p) => sideAngle(p, 'hip', 'kn', 'an'),
  kneeMin: (p) => bothAngle(p, 'hip', 'kn', 'an', 'min'),
  hip: (p) => sideAngle(p, 'sh', 'hip', 'kn'),
  bodyLine: (p) => {
    const s = p.side(['sh', 'hip', 'an']);
    if (p.visible([s.sh, s.hip, s.an], MINVIS)) return angle3(p.p(s.sh), p.p(s.hip), p.p(s.an));
    if (p.visible([s.sh, s.hip, s.kn], MINVIS)) return angle3(p.p(s.sh), p.p(s.hip), p.p(s.kn));
    return null;
  },
  /** Torso lean from upright, 0 = standing tall, 90 = horizontal. */
  torsoLean: (p) => segFromVertical(p, 'hip', 'sh', UP),
  upperArmFromDown: (p) => segFromVertical(p, 'sh', 'el', DOWN),
  upperArmFromUp: (p) => segFromVertical(p, 'sh', 'el', UP),
  armFromDownBoth: (p) => bothSegFromVertical(p, 'sh', 'wr', DOWN),
  upperArmFromDownBoth: (p) => bothSegFromVertical(p, 'sh', 'el', DOWN),
  /** Shoulder abduction for both arms (front view), angle hip-shoulder-elbow. */
  abduction: (p) => {
    const vals = [SIDE.L, SIDE.R]
      .filter((s) => p.visible([s.hip, s.sh, s.el], MINVIS))
      .map((s) => angle3(p.p(s.hip), p.p(s.sh), p.p(s.el)));
    if (!vals.length) return null;
    return { avg: vals.reduce((x, y) => x + y, 0) / vals.length, max: Math.max(...vals), diff: vals.length === 2 ? Math.abs(vals[0] - vals[1]) : 0 };
  },
  /** Upper-back rounding proxy: ear-shoulder-hip angle (180 = neutral line). */
  backLine: (p) => {
    const s = p.side(['ear', 'sh', 'hip']);
    if (!p.visible([s.ear, s.sh, s.hip], 0.4)) return null;
    return angle3(p.p(s.ear), p.p(s.sh), p.p(s.hip));
  },
  /** Smallest wrist-to-opposite-shoulder distance in shoulder widths. */
  tapReach: (p) => {
    if (!p.visible([LM.L_SH, LM.R_SH, LM.L_WR, LM.R_WR], 0.4)) return null;
    const sw = dist(p.p(LM.L_SH), p.p(LM.R_SH)) || 1;
    return Math.min(dist(p.p(LM.L_WR), p.p(LM.R_SH)), dist(p.p(LM.R_WR), p.p(LM.L_SH))) / sw;
  },
  hipTilt: (p) => {
    if (!p.visible([LM.L_HIP, LM.R_HIP], 0.4)) return null;
    const hw = dist(p.p(LM.L_HIP), p.p(LM.R_HIP)) || 1;
    return Math.abs(p.p(LM.L_HIP).y - p.p(LM.R_HIP).y) / hw;
  },
  /** Positive when the nose is above the wrists (chin over the bar). */
  noseOverWrists: (p) => {
    if (!p.visible([LM.NOSE, LM.L_WR, LM.R_WR], 0.4)) return null;
    return (p.p(LM.L_WR).y + p.p(LM.R_WR).y) / 2 - p.p(LM.NOSE).y;
  },
  wristsOverHead: (p) => {
    if (!p.visible([LM.NOSE, LM.L_WR, LM.R_WR], 0.4)) return false;
    return p.p(LM.L_WR).y < p.p(LM.NOSE).y && p.p(LM.R_WR).y < p.p(LM.NOSE).y;
  },
};

// ---------- rep counter ----------
/**
 * Generic rep state machine on one value with hysteresis.
 * cfg.startHigh: rep starts at a high value (e.g. straight elbow) and goes low.
 * cfg.start / cfg.end: thresholds of the start and end zones.
 * cfg.near: threshold for "almost full range" (partial rep feedback).
 * cfg.countAt: 'return' (default, count when back in start zone) or 'end'.
 */
export class RepCounter {
  constructor(cfg) {
    this.cfg = { minRepMs: 0, countAt: 'return', alpha: 0.5, ...cfg };
    this.reset();
  }
  reset() {
    this.state = 'idle'; // idle -> start -> out -> (count) -> start
    this.reps = 0; this.partials = 0;
    this.smooth = null; this.extreme = null; this.reached = false;
    this.tLeave = 0; this.tReach = 0; this.lastValid = 0;
  }
  inStart(v) { return this.cfg.startHigh ? v >= this.cfg.start : v <= this.cfg.start; }
  inEnd(v) { return this.cfg.startHigh ? v <= this.cfg.end : v >= this.cfg.end; }
  pastNear(v) { return this.cfg.near == null ? false : (this.cfg.startHigh ? v <= this.cfg.near : v >= this.cfg.near); }
  beyond(a, b) { return this.cfg.startHigh ? a < b : a > b; } // a further from start than b
  /** Feed one value; returns an event or null. */
  update(value, t) {
    if (value == null || Number.isNaN(value)) {
      if (t - this.lastValid > 1500 && this.state === 'out') this.state = 'idle';
      return null;
    }
    this.lastValid = t;
    const a = this.cfg.alpha;
    this.smooth = this.smooth == null ? value : a * value + (1 - a) * this.smooth;
    const v = this.smooth;
    const c = this.cfg;
    if (this.state === 'idle') {
      if (this.inStart(v)) this.state = 'start';
      return null;
    }
    if (this.state === 'start') {
      if (!this.inStart(v)) { this.state = 'out'; this.extreme = v; this.reached = false; this.tLeave = t; }
      return null;
    }
    // state === 'out'
    if (this.beyond(v, this.extreme)) this.extreme = v;
    if (!this.reached && this.inEnd(v)) {
      this.reached = true; this.tReach = t;
      if (c.countAt === 'end') {
        this.reps++;
        return { type: 'rep', reps: this.reps, ms: t - this.tLeave, extreme: this.extreme };
      }
    }
    if (this.inStart(v)) {
      this.state = 'start';
      const ms = t - this.tLeave;
      if (this.reached) {
        if (c.countAt === 'end') return null;
        this.reps++;
        return { type: 'rep', reps: this.reps, ms, extreme: this.extreme, tooFast: c.minRepMs && ms < c.minRepMs };
      }
      if (this.pastNear(this.extreme)) { this.partials++; return { type: 'partial', extreme: this.extreme }; }
      return null; // small wobble, ignore
    }
    return null;
  }
}

// ---------- hold timer ----------
export class HoldTimer {
  constructor() { this.reset(); }
  reset() { this.ms = 0; this.last = null; this.active = false; this.graceUntil = 0; }
  update(inPos, t) {
    if (this.last != null && inPos && this.active) this.ms += t - this.last;
    if (inPos) { this.active = true; this.graceUntil = t + 600; }
    else if (t > this.graceUntil) this.active = false;
    this.last = t;
    return this.ms;
  }
}

// ---------- form checks ----------
/**
 * A check flags a fault when test(pose) stays true for `frames` frames in a row
 * while a rep is in progress (or during a hold).
 */
export class FormMonitor {
  constructor(checks = [], { frames = 5, cooldownMs = 4000 } = {}) {
    this.checks = checks; this.frames = frames; this.cooldownMs = cooldownMs;
    this.streak = {}; this.lastCue = {}; this.repFaults = new Set(); this.setFaults = {};
  }
  /** Returns the check to cue now ({ id, cue, say }) or null. */
  update(pose, t, active = true) {
    if (!active) return null;
    let cue = null;
    for (const ch of this.checks) {
      let bad = false;
      try { bad = !!ch.test(pose); } catch { bad = false; }
      this.streak[ch.id] = bad ? (this.streak[ch.id] || 0) + 1 : 0;
      if (this.streak[ch.id] >= (ch.frames || this.frames)) {
        this.repFaults.add(ch.id);
        if (!cue && t - (this.lastCue[ch.id] || -1e9) > this.cooldownMs) { cue = ch; this.lastCue[ch.id] = t; }
      }
    }
    return cue;
  }
  endRep() {
    const f = [...this.repFaults];
    for (const id of f) this.setFaults[id] = (this.setFaults[id] || 0) + 1;
    this.repFaults.clear();
    return f;
  }
  label(id) { const c = this.checks.find((x) => x.id === id); return c ? c.label : id; }
}

// ---------- exercise library ----------
const lt = (fn, x) => (p) => { const v = fn(p); return v != null && v < x; };
const gt = (fn, x) => (p) => { const v = fn(p); return v != null && v > x; };

const CHECK = {
  bodyStraight: { id: 'body', label: 'body not straight', cue: 'Keep your body in one straight line', say: 'Straight line, squeeze your glutes.', test: lt(M.bodyLine, 155) },
  hingeMore: { id: 'hinge', label: 'too upright', cue: 'Hinge forward more, chest towards the floor', say: 'Hinge forward a bit more.', test: lt(M.torsoLean, 35) },
  noLeanBack: { id: 'lean', label: 'leaning back', cue: "Don't lean back, brace your core", say: 'Stay tall, no leaning back.', test: gt(M.torsoLean, 15) },
  noSwing: { id: 'swing', label: 'swinging', cue: "Don't swing your body, go lighter if needed", say: 'No swinging.', test: gt(M.torsoLean, 12) },
  backFlat: { id: 'back', label: 'upper back rounding', cue: 'Chest up, keep your back flat', say: 'Chest up, flat back.', test: lt(M.backLine, 140), frames: 6 },
  chestUp: { id: 'chest', label: 'chest dropping', cue: 'Chest up', say: 'Chest up.', test: gt(M.torsoLean, 50) },
};

/**
 * mode: 'reps' | 'hold' | 'manual'
 * metric(pose) -> number | null, counter: RepCounter config
 */
export const EXERCISES = {
  push_up: {
    name: 'Push-ups', mode: 'reps', view: 'side', link: 'https://darebee.com/exercises/push-ups.html',
    metric: M.elbow, counter: { startHigh: true, start: 150, end: 100, near: 120, minRepMs: 900 },
    partialCue: 'Go a little lower.', fastCue: 'Slower on the way down.',
    checks: [CHECK.bodyStraight],
  },
  chest_press: {
    name: 'Chest press / floor press', mode: 'reps', view: 'side',
    metric: M.elbow, counter: { startHigh: true, start: 150, end: 100, near: 120, minRepMs: 1200 },
    partialCue: 'A bit lower.', fastCue: 'Control it down.', checks: [],
  },
  tri_ext: {
    name: 'Overhead triceps extension', mode: 'reps', view: 'side',
    metric: M.elbow, counter: { startHigh: true, start: 150, end: 85, near: 110, minRepMs: 1200 },
    partialCue: 'Lower it a bit further.', fastCue: 'Slower.',
    checks: [{ id: 'elbows', label: 'elbows flaring forward', cue: 'Keep your elbows pointing up', say: 'Elbows up.', test: gt(M.upperArmFromUp, 35) }, CHECK.noLeanBack],
  },
  shoulder_press: {
    name: 'Shoulder press', mode: 'reps', view: 'front or side',
    metric: M.elbow, counter: { startHigh: false, start: 100, end: 155, near: 140, minRepMs: 1200 },
    partialCue: 'All the way up.', fastCue: 'Slower on the way down.',
    checks: [CHECK.noLeanBack],
  },
  lateral_raise: {
    name: 'Lateral raises', mode: 'reps', view: 'front',
    metric: (p) => { const a = M.abduction(p); return a && a.avg; },
    counter: { startHigh: false, start: 30, end: 72, near: 58, minRepMs: 1400 },
    partialCue: 'Up to shoulder height.', fastCue: 'Slower, no momentum.',
    checks: [
      { id: 'high', label: 'above shoulder height', cue: 'Stop at shoulder height', say: 'Just to shoulder height.', test: (p) => { const a = M.abduction(p); return a && a.max > 105; } },
      { id: 'even', label: 'uneven arms', cue: 'Raise both arms evenly', say: 'Keep both arms even.', test: (p) => { const a = M.abduction(p); return a && a.diff > 20; }, frames: 8 },
      CHECK.noSwing,
    ],
  },
  row: {
    name: 'Bent-over rows', mode: 'reps', view: 'side',
    metric: M.elbow, counter: { startHigh: true, start: 145, end: 100, near: 120, minRepMs: 1200 },
    partialCue: 'Pull a bit further back.', fastCue: 'Slower, squeeze at the top.',
    checks: [CHECK.hingeMore, CHECK.backFlat],
  },
  curl: {
    name: 'Bicep curls', mode: 'reps', view: 'side',
    metric: M.elbow, counter: { startHigh: true, start: 145, end: 65, near: 90, minRepMs: 1200 },
    partialCue: 'All the way up.', fastCue: 'Slower on the way down.',
    checks: [{ id: 'elbows', label: 'elbows drifting', cue: 'Keep your elbows pinned to your sides', say: 'Elbows in.', test: gt(M.upperArmFromDown, 30) }, CHECK.noSwing],
  },
  db_deadlift: {
    name: 'Dumbbell deadlift', mode: 'reps', view: 'side',
    metric: M.hip, counter: { startHigh: true, start: 160, end: 115, near: 135, minRepMs: 1800 },
    partialCue: 'A little deeper, hips back.', fastCue: 'Control the way down.',
    checks: [CHECK.backFlat],
  },
  rear_delt: {
    name: 'Bent-over lateral raises', mode: 'reps', view: 'front or side',
    metric: (p) => { const a = M.armFromDownBoth(p); return a && a.avg; },
    counter: { startHigh: false, start: 25, end: 62, near: 48, minRepMs: 1300 },
    partialCue: 'Arms out wider.', fastCue: 'Slower.',
    checks: [CHECK.hingeMore],
  },
  upright_row: {
    name: 'Upright rows', mode: 'reps', view: 'front',
    metric: (p) => { const a = M.upperArmFromDownBoth(p); return a && a.avg; },
    counter: { startHigh: false, start: 30, end: 70, near: 55, minRepMs: 1200 },
    partialCue: 'Elbows a bit higher.', fastCue: 'Slower',
    checks: [{ id: 'high', label: 'elbows above shoulders', cue: 'Stop when elbows reach shoulder height', say: 'Elbows to shoulder height, no higher.', test: (p) => { const a = M.upperArmFromDownBoth(p); return a && a.avg > 100; } }],
  },
  goblet_squat: {
    name: 'Goblet squat', mode: 'reps', view: 'side',
    metric: M.knee, counter: { startHigh: true, start: 160, end: 100, near: 120, minRepMs: 1400 },
    partialCue: 'A bit deeper.', fastCue: 'Slower on the way down.',
    checks: [CHECK.chestUp],
  },
  reverse_lunge: {
    name: 'Reverse lunge', mode: 'reps', view: 'side', perSide: true,
    metric: M.kneeMin, counter: { startHigh: true, start: 160, end: 105, near: 125, minRepMs: 1200 },
    partialCue: 'Back knee lower.', fastCue: 'Slower',
    checks: [{ id: 'upright', label: 'leaning forward', cue: 'Stay tall through your chest', say: 'Stay tall.', test: gt(M.torsoLean, 25) }],
  },
  glute_bridge: {
    name: 'Bridges', mode: 'reps', view: 'side',
    metric: M.hip, counter: { startHigh: false, start: 145, end: 165, near: 155, minRepMs: 900 },
    partialCue: 'Hips higher, squeeze.', fastCue: 'Squeeze at the top.', checks: [],
  },
  forward_bend: {
    name: 'Forward bends', mode: 'reps', view: 'side',
    metric: M.hip, counter: { startHigh: true, start: 160, end: 120, near: 140, minRepMs: 1800 },
    partialCue: 'Hinge a bit further.', fastCue: 'Hold it at the bottom.',
    checks: [CHECK.backFlat, { id: 'knees', label: 'knees too bent', cue: 'Keep your legs nearly straight', say: 'Legs a bit straighter.', test: lt(M.knee, 140) }],
  },
  shoulder_taps: {
    name: 'Shoulder taps', mode: 'reps', view: 'front',
    metric: M.tapReach, counter: { startHigh: true, start: 1.3, end: 0.65, near: 0.9, minRepMs: 400, alpha: 0.7 },
    partialCue: 'Touch your shoulder.', fastCue: 'Slower, hips still.',
    checks: [{ id: 'hips', label: 'hips rocking', cue: 'Keep your hips still, feet a bit wider', say: 'Hips still.', test: gt(M.hipTilt, 0.35) }, CHECK.bodyStraight],
  },
  up_down_plank: {
    name: 'Up-and-down planks', mode: 'reps', view: 'side',
    metric: M.elbowBoth, counter: { startHigh: true, start: 150, end: 110, near: 130, minRepMs: 1200 },
    partialCue: 'All the way down to your forearms.', fastCue: 'Slower.',
    checks: [CHECK.bodyStraight],
  },
  side_bridge: {
    name: 'Side bridges', mode: 'reps', view: 'front', perSide: true, link: 'https://darebee.com/exercises/side-bridges.html',
    metric: M.bodyLine, counter: { startHigh: false, start: 150, end: 166, near: 158, minRepMs: 900 },
    partialCue: 'Hips higher.', fastCue: 'Slower', checks: [],
  },
  dead_hang: {
    name: 'Dead hang', mode: 'hold', view: 'front', link: 'https://www.darebee.com/challenges/negative-pullup-challenge.html',
    inPosition: (p) => M.wristsOverHead(p) && (M.elbowBoth(p) ?? 0) > 140, checks: [],
  },
  scap_pull: { name: 'Scapular pulls', mode: 'manual', view: 'front', link: 'https://www.darebee.com/challenges/negative-pullup-challenge.html' },
  band_pullup: {
    name: 'Band-assisted pull-ups', mode: 'reps', view: 'front',
    metric: M.elbowBoth, counter: { startHigh: true, start: 145, end: 85, near: 110, minRepMs: 1200 },
    partialCue: 'Chin over the bar.', fastCue: 'Lower slowly.',
    chinCheck: true, checks: [],
  },
  pullup: {
    name: 'Strict pull-ups', mode: 'reps', view: 'front',
    metric: M.elbowBoth, counter: { startHigh: true, start: 145, end: 85, near: 110, minRepMs: 1200 },
    partialCue: 'Chin over the bar.', fastCue: 'Lower slowly.',
    chinCheck: true, checks: [],
  },
  negative: {
    name: 'Negative pull-ups', mode: 'reps', view: 'front', link: 'https://www.darebee.com/challenges/negative-pullup-challenge.html',
    metric: M.elbowBoth, counter: { startHigh: false, start: 80, end: 150, countAt: 'end' },
    // timed over the middle ~65% of the range, so 2 s here is roughly a 3 s full descent
    minDescentMs: 2000, checks: [],
  },
  plank: {
    name: 'Plank', mode: 'hold', view: 'side',
    inPosition: (p) => { const b = M.bodyLine(p); const t = M.torsoLean(p); return b != null && t != null && t > 55; },
    checks: [CHECK.bodyStraight],
  },
  stabilizer: { name: 'Stabilizer workout (Darebee)', mode: 'manual', view: 'side', link: 'https://darebee.com/workouts/stabilizer-workout.html' },
};

// ---------- routines (from the training plan) ----------
const PPL = 'https://darebee.com/programs/push-pull-legs-express.html?start=';
export const PULLUP_STAGES = {
  1: [['dead_hang', 3, 25, 'sec'], ['scap_pull', 3, 8]],
  2: [['band_pullup', 3, 8], ['negative', 3, 3]],
  3: [['band_pullup', 3, 8], ['negative', 3, 3]],
  4: [['pullup', 4, 4]],
};

/** Each block: [exerciseId, sets, target, unit?]. circuit: { circuit: [...ids], rounds, reps, restSec } */
export const ROUTINES = {
  push: {
    name: 'Push', day: 1, days: (w) => [1 + 7 * (w - 1), 5 + 7 * (w - 1)].map((d) => PPL + d),
    blocks: [['chest_press', 3, 10], ['tri_ext', 3, 10], ['shoulder_press', 3, 10], ['lateral_raise', 3, 12], ['push_up', 3, 0], ['lateral_raise', 2, 15], ['negative', 1, 3]],
  },
  pull: {
    name: 'Pull', day: 3, pullups: true, days: (w) => [2 + 7 * (w - 1), 6 + 7 * (w - 1)].map((d) => PPL + d),
    blocks: [['row', 3, 10], ['curl', 3, 10], ['db_deadlift', 3, 12], ['rear_delt', 3, 12]],
  },
  legs: {
    name: 'Legs & core', day: 4, days: (w) => [3 + 7 * (w - 1), 7 + 7 * (w - 1), 4 + 7 * (w - 1)].map((d) => PPL + d),
    blocks: [['goblet_squat', 3, 12], ['reverse_lunge', 3, 8], ['glute_bridge', 3, 16], ['forward_bend', 3, 12], ['shoulder_taps', 3, 12], ['up_down_plank', 3, 10], ['stabilizer', 1, 1], ['side_bridge', 2, 8]],
  },
  pumpA: {
    name: 'Upper pump A (Upperbody Works Plus)', day: 6, pullups: true, days: () => ['https://darebee.com/workouts/upperbody-works-plus-workout.html'],
    blocks: [{ circuit: ['curl', 'lateral_raise', 'curl', 'row', 'curl', 'shoulder_press'], rounds: 3, reps: 8, restSec: 120 }, ['push_up', 3, 0], ['row', 3, 10]],
  },
  pumpB: {
    name: 'Upper pump B (Power Pump)', day: 6, pullups: true, days: () => ['https://www.darebee.com/workouts/power-pump-workout.html'],
    blocks: [['curl', 5, 12], ['upright_row', 5, 8], ['lateral_raise', 5, 8], ['shoulder_press', 5, 8], ['rear_delt', 5, 8], ['push_up', 3, 0], ['row', 3, 10]],
  },
};

export const PLAN_START = new Date(2026, 11, 7); // Mon 7 Dec 2026
/** Week of the 4-week Darebee cycle (1-4) and absolute week number. */
export function planWeek(date = new Date()) {
  const ms = date - PLAN_START;
  const abs = Math.max(0, Math.floor(ms / (7 * 864e5)));
  return { cycle: (abs % 4) + 1, abs: abs + 1 };
}
export function todaysRoutine(date = new Date()) {
  const d = date.getDay();
  if (d === 1) return 'push';
  if (d === 3) return 'pull';
  if (d === 4) return 'legs';
  if (d === 6) return planWeek(date).abs % 2 === 1 ? 'pumpA' : 'pumpB';
  if (d === 2) return 'run';
  if (d === 5) return 'stretch';
  return 'rest';
}

/** Expand a routine into a flat list of steps (one step = one set). */
/** Plan rule: stop most sets 0–3 reps short of failure; take the last set of a max-reps exercise to technical failure. */
export function maxText(step, spoken = false) {
  const last = step.set === step.sets;
  if (spoken) return last ? 'as many as you can, last set, go until your form breaks' : 'as many as you can, stop one or two before failure';
  return last ? 'max (last set: to technical failure)' : 'max (stop 1–2 before failure)';
}

export function buildSteps(routineId, { pullupStage = 1, restSec = 60, setsOverride = {} } = {}) {
  const r = ROUTINES[routineId];
  const steps = [];
  const blocks = r.pullups ? [...PULLUP_STAGES[pullupStage], ...r.blocks] : r.blocks;
  blocks.forEach((b, bi) => {
    if (b.circuit) {
      for (let round = 1; round <= b.rounds; round++) {
        b.circuit.forEach((id, si) => {
          const last = si === b.circuit.length - 1;
          steps.push({ ex: id, set: round, sets: b.rounds, target: b.reps, unit: 'reps', block: bi, label: `Round ${round}/${b.rounds}`, restSec: last ? b.restSec : 0 });
        });
      }
      return;
    }
    const [id, sets0, target, unit = 'reps'] = b;
    const sets = setsOverride[bi] ?? sets0;
    for (let s = 1; s <= sets; s++) steps.push({ ex: id, set: s, sets, target, unit, block: bi, restSec });
  });
  return steps;
}

/** Turn a finished session into a plain-text summary for the training log. */
export function sessionSummary(sess) {
  const date = new Date(sess.date).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const lines = [`RepCoach – ${date} – ${sess.routineName} (week ${sess.week})`];
  const byEx = [];
  for (const s of sess.sets) {
    let e = byEx.find((x) => x.key === `${s.block}:${s.ex}`);
    if (!e) { e = { key: `${s.block}:${s.ex}`, ex: s.ex, sets: [] }; byEx.push(e); }
    e.sets.push(s);
  }
  for (const e of byEx) {
    const ex = EXERCISES[e.ex];
    const w = e.sets.find((s) => s.weight)?.weight;
    const vals = e.sets.map((s) => (s.unit === 'sec' ? `${Math.round(s.holdSec || 0)}s` : `${s.reps}`)).join(', ');
    const faults = {};
    let partial = 0; let fast = 0;
    for (const s of e.sets) {
      partial += s.partials || 0; fast += s.fast || 0;
      for (const [k, n] of Object.entries(s.faults || {})) faults[k] = (faults[k] || 0) + n;
    }
    const notes = [];
    if (partial) notes.push(`${partial} partial`);
    if (fast) notes.push(`${fast} too fast`);
    for (const [k, n] of Object.entries(faults)) notes.push(`${labelFor(e.ex, k)} ×${n}`);
    const tempo = e.sets.map((s) => s.avgRepSec).filter(Boolean);
    if (tempo.length) notes.push(`~${(tempo.reduce((a, b) => a + b, 0) / tempo.length).toFixed(1)}s/rep`);
    lines.push(`• ${ex ? ex.name : e.ex}${w ? ` ${w} kg` : ''}: ${vals}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  }
  if (sess.note) lines.push(`Note: ${sess.note}`);
  return lines.join('\n');
}
function labelFor(exId, id) {
  const ex = EXERCISES[exId];
  const c = ex && ex.checks && ex.checks.find((x) => x.id === id);
  if (c) return c.label;
  if (id === 'chin') return 'chin below bar';
  if (id === 'slow') return 'descent too fast';
  return id;
}

// ---------- short spoken names (voice coach) ----------
export const SPOKEN = { chest_press: 'Chest press', tri_ext: 'Triceps extensions', db_deadlift: 'Deadlifts', rear_delt: 'Rear delt raises', goblet_squat: 'Goblet squats',
  reverse_lunge: 'Reverse lunges', glute_bridge: 'Bridges', forward_bend: 'Forward bends', up_down_plank: 'Up-down planks', band_pullup: 'Band pull-ups',
  pullup: 'Pull-ups', negative: 'Negatives', stabilizer: 'Stabilizer holds' };

// ---------- coaching tips (spoken at the start of a set) ----------
export const TIPS = {
  push_up: ['Hands under your shoulders, squeeze your glutes.', 'Elbows at about 45 degrees, chest all the way down.'],
  chest_press: ['Shoulder blades pinched together, feet planted.', 'Lower slowly, press up strong.'],
  tri_ext: ['Elbows point to the ceiling, only your forearms move.', 'Brace your core so your back stays neutral.'],
  shoulder_press: ['Ribs down, squeeze your glutes, press straight up.', "Don't lean back. Lock out overhead."],
  lateral_raise: ['Lead with your elbows, stop at shoulder height.', 'Soft bend in the arms, no swinging.'],
  row: ['Hinge forward, flat back, pull elbows to your hips.', 'Squeeze your shoulder blades at the top.'],
  curl: ['Elbows pinned to your sides.', 'Lower slowly, the way down counts too.'],
  db_deadlift: ['Push your hips back, flat back, dumbbells close to your legs.', 'Stand tall by squeezing your glutes, not leaning back.'],
  rear_delt: ['Hinge forward, arms out wide like wings.', 'Light weight, slow and controlled.'],
  upright_row: ['Lead with your elbows, stop at shoulder height.', 'Keep the dumbbells close to your body.'],
  goblet_squat: ['Weight on your whole foot, chest up.', 'Sit between your heels, knees follow your toes.'],
  reverse_lunge: ['Step back, drop your back knee straight down.', 'Stay tall, push through your front heel.'],
  glute_bridge: ['Drive through your heels, squeeze at the top.', 'Ribs down, no arching your lower back.'],
  forward_bend: ['Hands behind your head, hinge at the hips, flat back.', 'Hold two seconds at the bottom.'],
  shoulder_taps: ['Feet a bit wider, hips still.', 'Tap slowly, like a glass of water on your back.'],
  up_down_plank: ['Keep your hips level as you switch.', 'Squeeze your glutes the whole time.'],
  side_bridge: ['Elbow under your shoulder, lift your hips high.', 'Body in one line from head to feet.'],
  dead_hang: ['Relax your shoulders and breathe.', 'Full grip, let your body hang long.'],
  scap_pull: ['Arms straight, pull your shoulders down away from your ears.'],
  band_pullup: ['Chest up, pull your elbows to your ribs.', 'Chin over the bar, then lower slowly.'],
  pullup: ['Start from a dead hang, chest to the bar.', 'Control the way down.'],
  negative: ['Jump to the top, then lower for three to five seconds.', 'Fight gravity all the way down.'],
  plank: ['Forearms down, squeeze glutes and abs.', 'Straight line from head to heels.'],
  stabilizer: ['Follow the Darebee card, 30 seconds per hold.'],
};

// ---------- how to face the camera (spoken before the first set of each exercise) ----------
export const FACE = {
  push_up: 'Get into push-up position side-on to the phone, so it sees you from the side.',
  chest_press: 'Lie down side-on to the phone, so it sees you from the side.',
  tri_ext: 'Stand side-on to the phone, so it sees your profile.',
  shoulder_press: 'Face the phone, or stand side-on. Both work.',
  lateral_raise: 'Face the phone straight on, so it sees both arms.',
  row: 'Stand side-on to the phone, so it sees your back angle.',
  curl: 'Stand side-on to the phone, so it sees your elbow.',
  db_deadlift: 'Stand side-on to the phone, so it sees your back and hips.',
  rear_delt: 'Face the phone, so it sees both arms.',
  upright_row: 'Face the phone straight on.',
  goblet_squat: 'Stand side-on to the phone, so it sees your hips and knees.',
  reverse_lunge: 'Stand side-on to the phone.',
  glute_bridge: 'Lie on your back side-on to the phone, so it sees your hips.',
  forward_bend: 'Stand side-on to the phone, so it sees your back.',
  shoulder_taps: 'Get into a high plank with your head towards the phone.',
  up_down_plank: 'Get into a plank side-on to the phone.',
  side_bridge: 'Lie on your side facing the phone.',
  dead_hang: 'Hang facing the phone, with the bar and your whole body in view.',
  band_pullup: 'Hang facing the phone, with the bar and your whole body in view.',
  pullup: 'Hang facing the phone, with the bar and your whole body in view.',
  negative: 'Face the phone, with the bar and your whole body in view.',
  plank: 'Get into a plank side-on to the phone.',
};

// ---------- Darebee images (loaded from darebee.com at runtime, not stored in this repo) ----------
const IMG = 'https://darebee.com/images/';
const dayImg = (n) => `${IMG}programs/PPLE/days/day${String(n).padStart(2, '0')}.jpg`;
const NEG = `${IMG}challenges/negative-pullup-challenge.jpg`;
export const ROUTINE_DAYS = { push: [1, 5], pull: [2, 6], legs: [3, 7, 4] };
const CARDS = {
  pumpA: { img: `${IMG}workouts/upperbody-works-plus-workout.jpg`, ex: ['curl', 'lateral_raise', 'row', 'shoulder_press'] },
  pumpB: { img: `${IMG}workouts/power-pump-workout.jpg`, ex: ['curl', 'upright_row', 'lateral_raise', 'shoulder_press', 'rear_delt'] },
};
// Push, Pull, Legs: Express day (week 1) that shows each exercise; the program repeats every 7 days.
const EX_DAY = { chest_press: 1, tri_ext: 1, shoulder_press: 5, lateral_raise: 5, row: 2, curl: 2, db_deadlift: 6, rear_delt: 6,
  goblet_squat: 3, reverse_lunge: 3, glute_bridge: 7, forward_bend: 7, shoulder_taps: 4, up_down_plank: 4 };
const EX_OTHER = { push_up: `${IMG}library/push-ups.jpg`, side_bridge: `${IMG}library/side-bridges.jpg`, stabilizer: `${IMG}workouts/stabilizer-workout.jpg`,
  dead_hang: NEG, scap_pull: NEG, band_pullup: NEG, pullup: NEG, negative: NEG };
export const STRETCH_IMAGES = {
  run: [`${IMG}workouts/hamstring-stretch-workout.jpg`, `${IMG}workouts/hip-flexors-workout.jpg`],
  stretch: [`${IMG}workouts/full-stretch-workout.jpg`, `${IMG}workouts/hip-opener-workout.jpg`],
};
/** Day cards (or workout card) for a routine in a given week of the 4-week cycle. */
export function routineImages(routineId, week = 1) {
  if (ROUTINE_DAYS[routineId]) return ROUTINE_DAYS[routineId].map((d) => dayImg(d + 7 * (week - 1)));
  if (CARDS[routineId]) return [CARDS[routineId].img];
  return STRETCH_IMAGES[routineId] || [];
}
/** Best Darebee picture for one exercise within a routine and week. */
export function exerciseImage(exId, routineId, week = 1) {
  if (CARDS[routineId] && CARDS[routineId].ex.includes(exId)) return CARDS[routineId].img;
  if (EX_OTHER[exId]) return EX_OTHER[exId];
  if (EX_DAY[exId]) return dayImg(EX_DAY[exId] + 7 * ((ROUTINE_DAYS[routineId] ? week : 1) - 1));
  return null;
}
