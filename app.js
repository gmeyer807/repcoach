import * as E from './engine.js';
import * as W from './watch.js';
import * as S from './sync.js';
import * as V from './voice.js';

const APP_VERSION = '0.10.0';
const MODELS = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};
const VIEW_HINT = {
  side: 'Put the phone side-on to you at hip height, about 2.5–3 m away, with your whole body in the frame.',
  front: 'Put the phone in front of you at chest height, about 2.5–3 m away, with your whole body in the frame.',
  'front or side': 'Front or side view both work. Keep your whole body in the frame, about 2.5–3 m away.',
};
const RUN_PLAN = [
  ['Weeks 1–3', '5 min brisk walk → (run 2 min + walk 1 min) × 6–8 → 5 min walk. Week 3: finish with a 2 km test; its average pace is your base pace B.'],
  ['Weeks 4–5', '3 km: B+45 · B+30 · B+15 (seconds per km slower than B)'],
  ['Weeks 6–7', '4 km: B+40 · B+30 · B+20 · B+10'],
  ['Weeks 8–9', '1 km easy (B+60) → 4 × (400 m at B−15, 200 m walk) → 1 km easy'],
  ['Weeks 10–11', '4 km: B+45 · B · B · B+45'],
  ['Week 12', '5 km even effort, finish strong, then redo the 2 km test'],
];

// ---------------- storage ----------------
const store = {
  get(k, d) { try { const v = localStorage.getItem('rc_' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('rc_' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } if (k === 'log') scheduleSync(); },
};

// ---- Sync to Claude (private GitHub repo) ----
let syncTimer = null; let syncing = false;
function scheduleSync(delay = 5000) { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow({ force: true }), delay); }
async function syncNow({ force = false } = {}) {
  if (!settings.syncToken || syncing) return null;
  if (!force && settings.lastSync && Date.now() - Date.parse(settings.lastSync) < 10 * 60000) return null;
  syncing = true;
  try {
    const days = [];
    if (W.available() && (await W.status()) === 'ok') {
      for (const off of [0, -1, -2, -3, -4, -5, -6]) {
        const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() + off);
        const data = await W.day(d0.getTime());
        if (off === 0) { store.set('watchToday', { date: S.localDate(d0.getTime()), data }); lastWatchRead = Date.now(); }
        days.push({ date: S.localDate(d0.getTime()), text: W.dayText(data, Intl.DateTimeFormat().resolvedOptions().timeZone), data });
      }
    }
    const summaries = log.slice(-30).reverse().map((r) => ({ date: r.date, text: fullSummary(r) }));
    const files = S.buildFiles({ log, weights, days, summaries, version: APP_VERSION, nowMs: Date.now() });
    const n = await S.upload(settings.syncRepo || S.DEFAULT_REPO, settings.syncToken, files);
    settings.lastSync = new Date().toISOString(); settings.syncError = ''; saveSettings();
    return n;
  } catch (e) {
    settings.syncError = e?.message || String(e); saveSettings();
    throw e;
  } finally { syncing = false; }
}
const settings = Object.assign({ pullupStage: 1, restSec: 60, voice: true, talk: 'chatty', beep: true, model: 'lite', facing: 'user' }, store.get('settings', {}));
const saveSettings = () => store.set('settings', settings);
const weights = store.get('weights', {});
const log = store.get('log', []);

// ---------------- helpers ----------------
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const exName = (id) => E.EXERCISES[id]?.name || id;
const sayName = (n) => String(n).replace(' / ', ' or ').replace(/\(.*?\)/g, '');
const fmtDate = (d) => new Date(d).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' });

const TALK = { quiet: 0, normal: 1, chatty: 2 };
/** level 0 = always (counts, form cues), 1 = normal coaching, 2 = chatty extras */
// Speech: the browser's speechSynthesis on the web; the Android app's WebView has none,
// so there the native text-to-speech plugin is used instead (same interface below).
let nativeTTS = null; let nativeVoices = []; let nativeSpeaking = false; let speakId = 0;
// Recorded voice (Emma, Kokoro) comes first; a line with any unrecorded sentence uses the phone's voice.
const RECORDED = 'bf_emma';
const useRecorded = () => !settings.voiceName || String(settings.voiceName).startsWith('rec:');
let recPending = 0;
const deviceBusy = () => (nativeTTS ? nativeSpeaking : 'speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending));
const speech = {
  ok: () => (useRecorded() && V.ready()) || !!nativeTTS || 'speechSynthesis' in window,
  busy: () => recPending > 0 || V.busy() || deviceBusy(),
  cancel() { V.stop(); recPending = 0; speakId++; speech.deviceCancel(); },
  speak(text) {
    if (useRecorded() && V.ready() && V.has(text)) {
      const id = ++speakId; recPending++;
      V.speak(text).then((ok) => { if (!ok && id === speakId) speech.deviceSpeak(text); })
        .catch(() => {}).finally(() => { recPending = Math.max(0, recPending - 1); });
      return;
    }
    speech.deviceSpeak(text);
  },
  deviceCancel() {
    if (nativeTTS) { nativeSpeaking = false; nativeTTS.stop().catch(() => {}); } else if ('speechSynthesis' in window) speechSynthesis.cancel();
  },
  deviceSpeak(text) {
    if (nativeTTS) {
      nativeSpeaking = true; const id = ++speakId;
      const opts = { text, lang: voice?.lang || 'en-GB', rate: 1.0, pitch: 1.0, volume: 1.0, queueStrategy: 0 };
      if (voice && Number.isInteger(voice.idx)) opts.voice = voice.idx;
      nativeTTS.speak(opts).catch(() => {}).finally(() => { if (id === speakId) nativeSpeaking = false; });
      return;
    }
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-GB';
    u.rate = 1.0; u.pitch = 1.0;
    speechSynthesis.speak(u);
  },
};
// Pick the most natural English voice on the phone (or the one chosen in Settings).
let voice = null;
function englishVoices() { return (nativeTTS ? nativeVoices : 'speechSynthesis' in window ? speechSynthesis.getVoices() : []).filter((v) => /^en([-_]|$)/i.test(v.lang)); }
function pickVoice() {
  const vs = englishVoices();
  if (settings.voiceName && !useRecorded()) { voice = vs.find((v) => v.name === settings.voiceName) || null; if (voice) return; }
  const score = (v) => (/natural|neural|enhanced|premium|wavenet/i.test(v.name) ? 4 : 0) + (/google/i.test(v.name) ? 2 : 0)
    + (/en[-_](GB|ZA|AU|IE)/i.test(v.lang) ? 1 : 0) + (v.localService ? 0 : 1);
  voice = vs.sort((a, b) => score(b) - score(a))[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
async function initNativeSpeech() {
  try {
    const { Capacitor, registerPlugin } = await import('./vendor/capacitor-core.js');
    if (!Capacitor.isNativePlatform()) return;
    nativeTTS = registerPlugin('TextToSpeech');
    const { voices } = await nativeTTS.getSupportedVoices();
    nativeVoices = (voices || []).map((v, idx) => ({ ...v, idx }));
    pickVoice();
  } catch { nativeTTS = null; }
}

/**
 * The coach decides what is worth saying. Kinds:
 *  count   – rep numbers, always said, cut off whatever is playing
 *  cue     – form corrections, short, never more than twice per set each
 *  coach   – set intros, set done, rest (Normal and Chatty)
 *  chatter – tips and praise (Chatty only), dropped if anything else is talking
 * Nothing is said twice within its gap, and a sentence is never queued behind another.
 */
const coach = {
  last: {}, perSet: {}, said: new Set(),
  newSet() { this.perSet = {}; },
  say(text, { kind = 'coach', key = text, gap = 45000, maxPerSet = 99 } = {}) {
    if (!text || !settings.voice || !speech.ok()) return false;
    const lvl = { count: 0, cue: 0, coach: 1, chatter: 2 }[kind];
    if (lvl > (TALK[settings.talk] ?? 2)) return false;
    const now = performance.now();
    if (kind !== 'count') {
      if (now - (this.last[key] ?? -1e9) < gap) return false;
      if ((this.perSet[key] || 0) >= maxPerSet) return false;
      if (speech.busy() && kind === 'chatter') return false;
      if (speech.busy() && kind === 'coach' && this.lastKind === 'coach') {
        // wait for the current line to finish instead of talking over it; only the newest waiting line is kept
        clearTimeout(this.waitT);
        const started = now;
        const retry = () => {
          if (!speech.busy()) { this.say(text, { kind, key, gap, maxPerSet }); return; }
          if (performance.now() - started < 5000) this.waitT = setTimeout(retry, 250);
        };
        this.waitT = setTimeout(retry, 250);
        return false;
      }
    }
    this.last[key] = now; this.perSet[key] = (this.perSet[key] || 0) + 1; this.lastKind = kind;
    if (speech.busy()) speech.cancel();
    speech.speak(text);
    return true;
  },
  /** Pick a line from a pool, avoiding the ones used most recently. */
  vary(pool, key) {
    this.recent ??= {};
    const used = this.recent[key] || [];
    const fresh = pool.filter((x) => !used.includes(x));
    const line = pick(fresh.length ? fresh : pool);
    this.recent[key] = [...used, line].slice(-Math.max(1, pool.length - 1));
    return line;
  },
};
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const PRAISE = ['Nice.', 'Good.', 'Looking strong.', "That's it.", 'Good control.', 'Smooth.'];
const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const num = (n) => NUM[n] || String(n);
// short spoken names
const spoken = (id) => E.SPOKEN[id] || exName(id);
let actx = null;
function unlockAudio() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { /* no audio */ }
  if (actx && useRecorded() && !V.ready()) V.use(RECORDED, actx).then((ok) => { if (ok) V.preloadAll().catch(() => {}); });
}
const TONES = { rep: [[880, 0.09]], partial: [[300, 0.18]], done: [[880, 0.1], [1320, 0.2]], tick: [[660, 0.06]], go: [[1046, 0.3]], warn: [[440, 0.08], [440, 0.08]] };
function beep(kind = 'rep') {
  if (!settings.beep) return;
  try {
    unlockAudio(); if (!actx) return;
    let t = actx.currentTime;
    for (const [f, d] of TONES[kind] || TONES.rep) {
      const o = actx.createOscillator(); const g = actx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(actx.destination); o.start(t); o.stop(t + d + 0.02); t += d + 0.05;
    }
  } catch { /* ignore */ }
}
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (session) keepAwake(true); else { syncNow().catch(() => {}); if (document.getElementById('dash')) refreshDashboard(); }
});

// ---------------- pose model + camera ----------------
let landmarker = null; let landmarkerModel = null; let loadingModel = null;
async function getLandmarker() {
  if (landmarker && landmarkerModel === settings.model) return landmarker;
  if (loadingModel) return loadingModel;
  loadingModel = (async () => {
    const { FilesetResolver, PoseLandmarker } = await import('./vendor/vision_bundle.mjs');
    const fs = await FilesetResolver.forVisionTasks(new URL('./vendor/wasm', location.href).href);
    const opts = (delegate) => ({ baseOptions: { modelAssetPath: MODELS[settings.model], delegate }, runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { landmarker = await PoseLandmarker.createFromOptions(fs, opts('GPU')); }
    catch { landmarker = await PoseLandmarker.createFromOptions(fs, opts('CPU')); }
    landmarkerModel = settings.model;
    return landmarker;
  })();
  try { return await loadingModel; } finally { loadingModel = null; }
}
let stream = null;
async function startCamera(video) {
  stopCamera();
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: settings.facing, width: { ideal: 1280 }, height: { ideal: 720 } } });
  video.srcObject = stream;
  await video.play();
}
function stopCamera() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } }

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [7, 11], [8, 12]];
function drawSkeleton(canvas, video, lms, color) {
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth; const h = canvas.clientHeight;
  if (canvas.width !== w * devicePixelRatio) { canvas.width = w * devicePixelRatio; canvas.height = h * devicePixelRatio; }
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!lms) return;
  // map normalized coords to the letterboxed video area (object-fit: contain)
  const vw = video.videoWidth || 16; const vh = video.videoHeight || 9;
  const s = Math.min(w / vw, h / vh); const ox = (w - vw * s) / 2; const oy = (h - vh * s) / 2;
  const P = (l) => [ox + l.x * vw * s, oy + l.y * vh * s];
  ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.strokeStyle = color;
  for (const [a, b] of BONES) {
    if ((lms[a].visibility ?? 1) < 0.4 || (lms[b].visibility ?? 1) < 0.4) continue;
    const [x1, y1] = P(lms[a]); const [x2, y2] = P(lms[b]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    if ((lms[i].visibility ?? 1) < 0.4) continue;
    const [x, y] = P(lms[i]); ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
  }
}

function repLine(n, target, clean, cleanStreak) {
  let extra = '';
  const talk = TALK[settings.talk] ?? 2;
  if (target && talk >= 1) {
    const left = target - n;
    if (left === 1) extra = 'last one';
    else if (left === 2 && target >= 6) extra = 'two more';
  }
  // occasional praise after a run of clean reps, never two in a row
  if (!extra && clean && talk >= 2 && cleanStreak >= 4 && cleanStreak % 4 === 0 && Math.random() < 0.6) extra = coach.vary(PRAISE, 'praise').toLowerCase().replace('.', '');
  return extra ? `${num(n)}, ${extra}.` : num(n);
}
function faultLabel(ex, id) {
  const c = (ex.checks || []).find((x) => x.id === id);
  if (c) return c.label;
  return { chin: 'chin height', slow: 'lowering speed' }[id] || id;
}

// ---------------- Darebee pictures ----------------
const imgTag = (src, cls = '', alt = 'Darebee exercise picture', view = true) => src
  ? `<img src="${src}" class="${cls}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" ${view ? `data-view="${src}"` : ''} onerror="this.outerHTML='<a class=&quot;imgfail small&quot; href=&quot;${src}&quot; target=&quot;_blank&quot; rel=&quot;noopener&quot;>Picture didn\\'t load, open on Darebee</a>'">`
  : '';
function openViewer(src) {
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<button class="btn sm close">Close</button><img src="${src}" alt="Darebee picture" referrerpolicy="no-referrer">`;
  v.querySelector('.close').onclick = () => v.remove();
  document.body.appendChild(v);
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-view]');
  if (el) { e.preventDefault(); openViewer(el.dataset.view); }
});

// ---------------- views ----------------
let session = null; // active workout
let loopId = 0;

function home() {
  stopLoop(); stopCamera(); keepAwake(false);
  const today = E.todaysRoutine();
  const wk = E.planWeek();
  const started = new Date() >= E.PLAN_START;
  const todayCard = () => {
    if (E.ROUTINES[today]) {
      const r = E.ROUTINES[today];
      return `<div class="card today"><div class="pill">Today · week ${wk.cycle} of the 4-week cycle</div>
        <h1>${esc(r.name)}</h1><p class="muted small">${E.buildSteps(today, { pullupStage: settings.pullupStage }).length} sets · about 50–60 min</p>
        <button class="btn primary block" data-go="overview:${today}">Start today's session</button></div>`;
    }
    if (today === 'run') {
      return `<div class="card today"><div class="pill">Today</div><h1>Run + stretch</h1>
        <ul class="list small">${RUN_PLAN.map(([w, t]) => `<li><b>${w}</b><br>${esc(t)}</li>`).join('')}</ul>
        <div class="strip">${E.STRETCH_IMAGES.run.map((u) => imgTag(u)).join('')}</div>
        <p class="small muted">Start a run on your watch (Samsung Health) and wait for the GPS lock; it tracks pace, distance and heart rate. After: lying hamstring stretch with a strap or towel, 3 × 30 s each leg (push your heel into the strap for 5 s, relax, go a bit further). Then: <a href="https://darebee.com/workouts/hamstring-stretch-workout.html" target="_blank" rel="noopener">Hamstring Stretch</a> · <a href="https://darebee.com/workouts/hip-flexors-workout.html" target="_blank" rel="noopener">Hip Flexors</a></p>
        <button class="btn primary block" data-go="run">Log this run</button></div>`;
    }
    if (today === 'stretch') {
      return `<div class="card today"><div class="pill">Today</div><h1>Stretch (10–15 min)</h1>
        <p class="links"><a href="https://www.darebee.com/workouts/full-stretch-workout.html" target="_blank" rel="noopener">Full Stretch</a><a href="https://darebee.com/workouts/hip-opener-workout.html" target="_blank" rel="noopener">Hip Opener</a></p>
        <div class="strip">${E.STRETCH_IMAGES.stretch.map((u) => imgTag(u)).join('')}</div>
        <p class="small muted">Hold each stretch 30–60 s, strong but not painful. For hamstrings, use the lying strap stretch instead of a standing toe-touch so your back stays flat.</p></div>`;
    }
    return `<div class="card today"><div class="pill">Today</div><h1>Rest day</h1><p class="muted">Eat well, sleep well. Optional easy run or walk.</p></div>`;
  };
  app.innerHTML = `
    <div class="top"><div><div class="date">${esc(new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' }))}</div><div class="title">Today</div></div>
      <button class="iconbtn" data-go="settings" aria-label="Settings">⚙</button></div>
    <div id="dash">${dashboard()}</div>
    <h2>Training</h2>
    ${started ? '' : `<div class="banner">Your plan starts Monday 7 December. You can try any session now to test the camera.</div>`}
    ${todayCard()}
    <div class="actions">
      ${Object.entries(E.ROUTINES).map(([id, r]) => `<button class="btn" data-go="overview:${id}">${esc(r.name)}</button>`).join('')}
      <button class="btn" data-go="run">Log a run</button>
      ${W.available() ? '<button class="btn" data-go="day">Watch day details</button>' : ''}
    </div>
    <h2>Practice one exercise</h2>
    <div class="row"><select id="practice" class="grow">${Object.entries(E.EXERCISES).filter(([, x]) => x.mode !== 'manual').map(([id, x]) => `<option value="${id}">${esc(x.name)}</option>`).join('')}</select>
      <button class="btn" id="practiceGo">Go</button></div>
    <h2>History</h2>
    ${log.length ? log.slice().reverse().slice(0, 5).map((s) => `<div class="card"><div class="row between"><b>${esc(s.routineName)}</b><span class="muted small">${esc(new Date(s.date).toLocaleDateString('en-ZA'))}</span></div>
      <p class="small muted">${esc(recLine(s))}</p><button class="btn sm" data-go="summary:${s.id}">View / share</button></div>`).join('') : '<p class="muted">No sessions yet.</p>'}
    ${log.length > 5 ? `<button class="btn ghost" data-go="history">All history</button>` : ''}
    <p class="muted small" style="margin-top:28px">v${APP_VERSION} · pose tracking runs on your phone; nothing is uploaded.</p>`;
  document.getElementById('practiceGo').onclick = () => {
    const id = document.getElementById('practice').value;
    startSession({ practice: id });
  };
  refreshDashboard();
}

// ---------------- Today dashboard ----------------
// Two sources: Claude's update for the day (coach/YYYY-MM-DD.json in the sync repo, written from the chat)
// and live watch data from Health Connect. Both are cached so the dashboard shows instantly.
const todayKey = () => S.localDate(Date.now());
let dashBusy = false; let lastWatchRead = 0;
function ringSvg(frac, color) {
  const r = 30; const c = 2 * Math.PI * r; const f = Math.max(0, Math.min(1, frac || 0));
  return `<svg viewBox="0 0 74 74"><circle class="track" cx="37" cy="37" r="${r}" fill="none" stroke-width="9"/>
    <circle cx="37" cy="37" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}"/></svg>`;
}
const fmtN = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-ZA').replace(/\u00a0/g, ' ') : '–');
const hm = (min) => `${Math.floor(min / 60)}<small>h</small> ${Math.round(min % 60)}<small>m</small>`;
function dashboard() {
  const c = store.get('coach', null); const coach = c && c.date === todayKey() ? c : null;
  const wd = store.get('watchToday', null); const w = wd && wd.date === todayKey() ? wd.data : null;
  const out = [];
  if (coach?.note) {
    out.push(`<div class="card coach"><div class="av">C</div><div><div class="meta">Claude · ${esc(new Date(coach.updated).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }))}</div>
      <div>${esc(coach.note)}</div></div></div>`);
  }
  // food rings
  const t = coach?.totals || {}; const g = coach?.targets || { protein: [120, 140], kcal: [2900, 3100] };
  out.push(`<div class="card"><div class="rings">
      <div class="ring">${ringSvg((t.protein || 0) / g.protein[0], 'var(--c-protein)')}<div><div class="lbl">Protein</div><div class="val">${fmtN(t.protein)}<small class="goal"> g</small></div><div class="goal">goal ${g.protein[0]}+ g</div></div></div>
      <div class="ring">${ringSvg((t.kcal || 0) / g.kcal[0], 'var(--c-food)')}<div><div class="lbl">Calories</div><div class="val">${fmtN(t.kcal)}</div><div class="goal">goal ${fmtN(g.kcal[0])}+ kcal</div></div></div>
    </div>
    ${coach?.checks?.length ? `<div class="chips">${coach.checks.map((x) => `<span class="chip ${x.have >= x.goal ? 'ok' : ''}">${x.have >= x.goal ? '✓ ' : ''}${esc(x.label)} ${x.have}/${x.goal}</span>`).join('')}</div>` : ''}
    ${coach ? '' : `<p class="small muted" style="margin-top:12px">${settings.syncToken ? 'No update from Claude yet today. Tell Claude what you ate and it appears here.' : 'Turn on Settings → Sync to Claude to see your food log here.'}</p>`}
  </div>`);
  // watch tiles
  const steps = w?.steps; const run = (w?.workouts || []).at(-1); const sl = w?.sleep; const hr = w?.restingHr || w?.hrDay?.avg;
  out.push(`<div class="tiles">
    <div class="tile"><div class="t"><i style="background:var(--c-steps)"></i>Steps</div><div class="v">${fmtN(steps)}</div><div class="s">goal 8 000</div><div class="bar"><b style="width:${Math.min(100, ((steps || 0) / 8000) * 100)}%;background:var(--c-steps)"></b></div></div>
    <div class="tile"><div class="t"><i style="background:var(--c-active)"></i>Exercise</div>${run ? `<div class="v">${run.km ? `${run.km}<small>km</small>` : `${run.minutes}<small>min</small>`}</div><div class="s">${esc(W.typeName(run.type))} · ${run.minutes} min${run.avgHr ? ` · ${run.avgHr} bpm` : ''}</div>` : '<div class="v">–</div><div class="s">No workout yet</div>'}</div>
    <div class="tile"><div class="t"><i style="background:var(--c-sleep)"></i>Sleep</div><div class="v">${sl ? hm(sl.asleepMin) : '–'}</div><div class="s">${sl ? 'last night' : 'wear the watch to bed'}</div></div>
    <div class="tile"><div class="t"><i style="background:var(--c-heart)"></i>Heart rate</div><div class="v">${hr ? `${hr}<small>bpm</small>` : '–'}</div><div class="s">${w?.restingHr ? 'resting' : w?.hrDay ? 'average today' : W.available() ? 'reading…' : 'Android app only'}</div></div>
  </div>`);
  // meals
  if (coach?.meals?.length) {
    out.push(`<h2>Meals</h2><div class="card">${coach.meals.map((m) => `<div class="meal"><div class="dot ${m.done ? 'done' : ''}">${m.done ? '✓' : ''}</div>
      <div><div class="slot">${esc(m.slot)}</div><div class="small ${m.done ? '' : 'muted'}">${esc(m.done ? m.ate || m.plan : m.plan)}</div>${m.done && m.ate && m.plan ? `<div class="small muted">Plan: ${esc(m.plan)}</div>` : ''}</div>
      <div class="num">${m.protein ? `${m.protein} g` : ''}${m.kcal ? `<br>${fmtN(m.kcal)} kcal` : ''}</div></div>`).join('')}</div>`);
  }
  // done / to do
  if (coach?.todo?.length || coach?.done?.length) {
    out.push(`<h2>Today's list</h2><div class="card"><ul class="list todo">
      ${(coach.done || []).map((x) => `<li class="done"><div class="dot">✓</div><span>${esc(x)}</span></li>`).join('')}
      ${(coach.todo || []).map((x) => `<li><div class="dot"></div><span>${esc(x)}</span></li>`).join('')}</ul></div>`);
  }
  return out.join('');
}
async function refreshDashboard() {
  if (dashBusy) return; dashBusy = true;
  let changed = false;
  try {
    if (settings.syncToken) {
      const txt = await S.fetchFile(settings.syncRepo || S.DEFAULT_REPO, settings.syncToken, `coach/${todayKey()}.json`).catch(() => null);
      if (txt) { try { store.set('coach', JSON.parse(txt)); changed = true; } catch { /* bad file */ } }
    }
    if (W.available() && Date.now() - lastWatchRead > 5 * 60000 && (await W.status()) === 'ok') {
      lastWatchRead = Date.now();
      const d0 = new Date(); d0.setHours(0, 0, 0, 0);
      store.set('watchToday', { date: todayKey(), data: await W.day(d0.getTime()) }); changed = true;
    }
  } catch { /* offline: keep cached */ } finally { dashBusy = false; }
  const el = document.getElementById('dash');
  if (changed && el) el.innerHTML = dashboard();
}

function overview(routineId) {
  const r = E.ROUTINES[routineId];
  const wk = E.planWeek();
  const steps = E.buildSteps(routineId, { pullupStage: settings.pullupStage, restSec: settings.restSec });
  const groups = [];
  for (const s of steps) {
    const key = s.label ? 'circuit' : `${s.block}`;
    let g = groups.find((x) => x.key === key);
    if (!g) { g = { key, ex: s.label ? null : s.ex, sets: s.sets, target: s.target, unit: s.unit, circuit: s.label ? [] : null }; groups.push(g); }
    if (g.circuit && !g.circuit.includes(s.ex)) g.circuit.push(s.ex);
  }
  const unit = (g) => (g.unit === 'sec' ? `${g.target}s` : g.target ? `${g.target}${E.EXERCISES[g.ex]?.perSide ? '/side' : ''}` : 'max');
  app.innerHTML = `
    <button class="btn ghost sm" data-go="home">← Back</button>
    <h1>${esc(r.name)}</h1>
    <p class="muted small">Week ${wk.cycle} Darebee pages (pictures + this week's sets):</p>
    <p class="links">${r.days(wk.cycle).map((u, i) => `<a href="${u}" target="_blank" rel="noopener">${r.days(wk.cycle).length > 1 ? 'Day ' + (u.split('start=')[1] || i + 1) : 'Workout card'}</a>`).join('')}</p>
    <div class="strip">${E.routineImages(routineId, wk.cycle).map((u) => imgTag(u)).join('')}</div>
    <p class="hint">Tap a picture to see it full screen.</p>
    ${r.pullups ? `<p class="small muted">Pull-up stage ${settings.pullupStage} (change in Settings).</p>` : ''}
    <div class="card"><ul class="list">
      ${groups.map((g) => g.circuit
        ? `<li><b>Circuit × ${g.sets} rounds</b><br><span class="small muted">${g.circuit.map(exName).join(' → ')} · ${g.target} reps each</span></li>`
        : `<li class="row between"><span>${esc(exName(g.ex))}<br><span class="small muted">${g.sets} × ${unit(g)}${E.EXERCISES[g.ex].mode === 'manual' ? ' · tap to count' : ''}</span></span>
            ${E.EXERCISES[g.ex].mode !== 'hold' ? `<label class="small muted">kg <input type="number" inputmode="decimal" step="0.5" min="0" data-w="${g.ex}" value="${weights[g.ex] ?? ''}" placeholder="–"></label>` : ''}</li>`).join('')}
    </ul></div>
    <button class="btn primary block" id="go">Start</button>
    <p class="hint">Allow camera access when asked. Counting, cues and form checks run live on your phone.</p>`;
  app.querySelectorAll('[data-w]').forEach((inp) => { inp.onchange = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) weights[inp.dataset.w] = v; else delete weights[inp.dataset.w]; store.set('weights', weights); }; });
  document.getElementById('go').onclick = () => startSession({ routineId });
}

// ---------------- session engine ----------------
function startSession({ routineId, practice }) {
  const steps = practice
    ? [{ ex: practice, set: 1, sets: 1, target: E.EXERCISES[practice].mode === 'hold' ? 30 : 0, unit: E.EXERCISES[practice].mode === 'hold' ? 'sec' : 'reps', block: 0, restSec: 0 }]
    : E.buildSteps(routineId, { pullupStage: settings.pullupStage, restSec: settings.restSec });
  session = {
    id: Date.now().toString(36), routineId, practice: !!practice,
    routineName: practice ? `Practice: ${exName(practice)}` : E.ROUTINES[routineId].name,
    week: E.planWeek().cycle, date: new Date().toISOString(), steps, i: 0, results: [],
  };
  keepAwake(true); unlockAudio();
  coach.said.clear();
  coach.say(practice ? `${spoken(practice)}. Let's see your form.` : coach.vary([`${sayName(E.ROUTINES[routineId].name)} day. Let's get to work.`, `Alright, ${sayName(E.ROUTINES[routineId].name).toLowerCase()} today. Let's go.`, `${sayName(E.ROUTINES[routineId].name)}. Ready when you are.`], 'start'), { kind: 'coach' });
  runStep();
}

function stopLoop() { loopId++; }

async function runStep() {
  const step = session.steps[session.i];
  const ex = E.EXERCISES[step.ex];
  const mult = ex.perSide ? 2 : 1;
  const target = step.target * mult;
  const res = { ex: step.ex, block: step.block, set: step.set, unit: step.unit, reps: 0, partials: 0, fast: 0, faults: {}, repMs: [], holdSec: 0, weight: weights[step.ex] ?? null };
  const manual = ex.mode === 'manual' || session.forceManual?.[step.ex];
  const exImg = E.exerciseImage(step.ex, session.routineId, session.week);
  const prevStep = session.steps[session.i - 1];
  const isFirst = !prevStep || prevStep.ex !== step.ex || prevStep.block !== step.block;
  // "get ready" screen with the picture before each new exercise, and before any set that follows no rest (circuits)
  const showReady = !!exImg && (isFirst || !prevStep.restSec);
  const READY_SEC = step.label ? 6 : 10;

  app.innerHTML = `
    <div class="stage">
      <div class="camwrap">
        <video playsinline muted class="${settings.facing === 'user' ? 'mirror' : ''}"></video>
        <canvas class="${settings.facing === 'user' ? 'mirror' : ''}"></canvas>
        <div class="hud"><div class="ex">${esc(ex.name)}</div>
          <div class="set">${step.label ? esc(step.label) : `Set ${step.set} of ${step.sets}`} · target ${step.unit === 'sec' ? step.target + ' s' : target ? target + ' reps' : E.maxText(step)}${res.weight ? ` · ${res.weight} kg` : ''}</div>
          </div>
        ${exImg ? `<button class="thumb ${session.bigPic ? 'big' : ''}" id="thumb" aria-label="Show or hide Darebee picture">${imgTag(exImg, '', 'Darebee exercise picture', false)}</button>` : ''}
        <div class="status" id="status">${manual ? 'Tap to count' : 'Loading pose model…'}</div>
        <div class="count"><div class="big" id="count">0</div><div class="of">${step.unit === 'sec' ? 'seconds' : target ? '/ ' + target : 'reps'}</div></div>
        <div class="cue" id="cue">${esc(VIEW_HINT[ex.view] || '')}</div>
        ${showReady ? `<div class="ready" id="ready">
            <div class="muted small">Get ready</div>
            <div class="ex">${esc(ex.name)}</div>
            ${imgTag(exImg, 'readyimg')}
            <p class="hint">${esc(E.FACE[step.ex] || VIEW_HINT[ex.view] || '')}</p>
            <button class="btn primary" id="readyGo">Start · <span id="readyN">${READY_SEC}</span></button>
          </div>` : ''}
        ${manual ? `<div class="manualpad"><button class="btn" id="minus">−</button><div class="count" style="position:static;text-align:center"><div class="big" id="mcount">0</div><div class="of">${target ? '/ ' + target : 'reps'}</div></div><button class="btn primary" id="plus">+</button></div>` : ''}
      </div>
      <div class="controls">
        <button class="btn" id="quit">End</button>
        ${!manual && ex.mode === 'reps' ? '<button class="btn" id="manualBtn">Tap mode</button>' : ''}
        <button class="btn" id="flip">Flip cam</button>
        <button class="btn primary" id="done">Done set</button>
      </div>
    </div>`;

  const $count = document.getElementById('count');
  const $cue = document.getElementById('cue');
  const $status = document.getElementById('status');
  const setCue = (text, cls = '') => { $cue.textContent = text; $cue.className = 'cue ' + cls; };
  const amount = step.unit === 'sec' ? `${step.target} seconds` : target ? `${target} reps` : E.maxText(step, true);
  const prev = session.steps[session.i - 1];
  const firstOfExercise = !prev || prev.ex !== step.ex || prev.block !== step.block;
  const faceText = E.FACE[step.ex] ? `${E.FACE[step.ex]} About 2 and a half to 3 metres away, whole body in the frame.` : '';
  if (!manual && faceText && (firstOfExercise || step.label)) { setCue(E.FACE[step.ex], ''); }
  coach.newSet();
  const amountSaid = step.unit === 'sec' ? `${num(step.target)} seconds` : target ? `${num(target)} reps` : 'as many as you can';
  let intro;
  if (step.label) intro = firstOfExercise && step.set === 1 ? `${spoken(step.ex)}, ${num(target)}.` : `${spoken(step.ex)}.`;
  else if (firstOfExercise) intro = `${spoken(step.ex)}. ${amountSaid[0].toUpperCase() + amountSaid.slice(1)}.`;
  else if (step.set === step.sets) intro = coach.vary(['Last set.', 'Final set, make it count.', 'Last set of these.'], 'lastset');
  else intro = coach.vary([`Set ${num(step.set)}.`, `Set ${num(step.set)}, same again.`], 'setn');
  coach.say(intro, { kind: 'coach', key: `intro${session.i}`, gap: 0 });
  // one tip per exercise per session, only on its first set, and not every time
  const tipKey = `tip:${step.ex}`;
  if (firstOfExercise && E.TIPS[step.ex] && !coach.said.has(tipKey) && Math.random() < 0.7) {
    coach.said.add(tipKey);
    setTimeout(() => coach.say(pick(E.TIPS[step.ex]), { kind: 'chatter', key: tipKey }), session.i === 0 ? 7000 : 4000);
  }

  let finished = false;
  const finish = () => {
    if (finished) return; finished = true;
    stopLoop();
    const nFaults = Object.values(res.faults).reduce((a, b) => a + b, 0);
    const top = Object.entries(res.faults).sort((a, b) => b[1] - a[1])[0];
    const what = step.unit === 'sec' ? `${Math.round(res.holdSec)} seconds` : `${res.reps} reps`;
    beep('done');
    const isLast = session.i === session.steps.length - 1;
    if (!isLast) {
      let line;
      if (top && top[1] >= 2) line = `${coach.vary(['Good set.', 'Done.', 'Okay.'], 'done')} Watch the ${faultLabel(ex, top[0])} next set.`;
      else if (res.partials >= 2) line = `${coach.vary(['Good set.', 'Done.'], 'done')} Try to get the full range next time.`;
      else if (res.reps || res.holdSec) line = coach.vary(['Nice set.', 'Good work.', "That's the set.", 'Well done.', 'Solid set.'], 'doneclean');
      coach.say(line, { kind: 'coach', key: `done${session.i}`, gap: 0 });
    }
    void what; void nFaults;
    res.avgRepSec = res.repMs.length ? +(res.repMs.reduce((a, b) => a + b, 0) / res.repMs.length / 1000).toFixed(1) : null;
    delete res.repMs;
    session.results.push(res);
    next(step);
  };
  document.getElementById('done').onclick = finish;
  const thumb = document.getElementById('thumb');
  if (thumb) thumb.onclick = () => { session.bigPic = !session.bigPic; thumb.classList.toggle('big', session.bigPic); };
  let ready = !showReady;
  if (showReady) {
    let n = READY_SEC; const $n = document.getElementById('readyN');
    const begin = () => { if (ready) return; ready = true; clearInterval(rIv); document.getElementById('ready')?.remove(); beep('go'); };
    const rIv = setInterval(() => { if (finished) { clearInterval(rIv); return; } n--; if ($n) $n.textContent = Math.max(0, n); if (n <= 3 && n > 0) beep('tick'); if (n <= 0) begin(); }, 1000);
    document.getElementById('readyGo').onclick = begin;
  }
  document.getElementById('quit').onclick = () => { if (confirm('End this session? Sets done so far will be saved.')) { stopLoop(); endSession(); } };
  document.getElementById('flip').onclick = () => { settings.facing = settings.facing === 'user' ? 'environment' : 'user'; saveSettings(); stopLoop(); runStep(); };
  const mb = document.getElementById('manualBtn');
  if (mb) mb.onclick = () => { session.forceManual = { ...(session.forceManual || {}), [step.ex]: true }; stopLoop(); runStep(); };

  if (manual) {
    const $m = document.getElementById('mcount');
    const upd = (d) => { res.reps = Math.max(0, res.reps + d); $m.textContent = res.reps; if (d > 0) { beep('rep'); coach.say(repLine(res.reps, target, false, 0), { kind: 'count' }); } if (target && res.reps >= target) setTimeout(finish, 800); };
    document.getElementById('plus').onclick = () => upd(1);
    document.getElementById('minus').onclick = () => upd(-1);
    return;
  }

  const video = app.querySelector('video');
  const canvas = app.querySelector('canvas');
  try {
    await startCamera(video);
  } catch (e) {
    $status.textContent = 'Camera blocked';
    setCue('Camera not available. Allow camera access in your browser settings, or use Tap mode.', 'bad');
    return;
  }
  let lm;
  try { lm = await getLandmarker(); }
  catch (e) { $status.textContent = 'Model failed to load'; setCue('Could not load the pose model. Check your internet connection for the first load, or use Tap mode.', 'bad'); return; }

  // per-set state
  const counter = ex.mode === 'reps' ? new E.RepCounter(ex.counter) : null;
  const hold = ex.mode === 'hold' ? new E.HoldTimer() : null;
  const monitor = new E.FormMonitor(ex.checks || []);
  let lastFastCue = -1e9; let lastPartialCue = -1e9; let chinMax = -1; let lastSeen = performance.now(); let lastSpokenSec = 0;
  let seenOnce = false; let lastVisCue = -1e9; let sideMissingSince = null; let cleanStreak = 0; let struggled = false; let visTries = 0;
  const myLoop = ++loopId;
  $status.textContent = 'Tracking';
  setCue(E.FACE[step.ex] || VIEW_HINT[ex.view] || 'Get into position', '');

  const tick = () => {
    if (myLoop !== loopId) return;
    const t = performance.now();
    if (video.readyState >= 2) {
      let result = null;
      try { result = lm.detectForVideo(video, t); } catch { /* skip frame */ }
      const norm = result?.landmarks?.[0];
      const world = result?.worldLandmarks?.[0];
      drawSkeleton(canvas, video, norm, '#4fd1a5');
      if (!ready) { lastSeen = t; sideMissingSince = null; requestAnimationFrame(tick); return; }
      if (norm && world) {
        lastSeen = t;
        if (!seenOnce) seenOnce = true;
        if (struggled) { struggled = false; coach.say(coach.vary(['That\'s better.', 'Got you now.', 'Perfect, I can see you.'], 'better'), { kind: 'coach', key: 'better', gap: 20000 }); }
        const pose = new E.Pose(world, norm);
        if (counter) {
          const v = ex.metric(pose);
          $status.textContent = v == null ? 'Turn so the camera sees your working side' : `Tracking · ${Math.round(v)}`;
          if (v == null) {
            sideMissingSince ??= t;
            if (t - sideMissingSince > 7000 && t - lastVisCue > 25000) {
              lastVisCue = t; struggled = true;
              coach.say(visTries++ === 0 ? `I can't quite see your ${ex.view === 'front' ? 'arms' : 'side'}. ${E.FACE[step.ex] || ''}` : 'Still struggling to see you. Try moving the phone a bit further back.', { kind: 'coach', key: 'vis', gap: 20000 });
            }
          } else sideMissingSince = null;
          const active = counter.state === 'out';
          const cue = monitor.update(pose, t, active);
          if (cue) { setCue(cue.cue, 'warn'); coach.say(cue.say || cue.cue, { kind: 'cue', key: 'cue:' + cue.id, gap: 9000, maxPerSet: 2 }); }
          if (ex.chinCheck && active) { const n = E.M.noseOverWrists(pose); if (n != null) chinMax = Math.max(chinMax, n); }
          const ev = counter.update(v, t);
          if (ev?.type === 'rep') {
            res.reps = ev.reps; res.repMs.push(ev.ms);
            $count.textContent = res.reps;
            const faults = monitor.endRep();
            if (ex.chinCheck && chinMax < 0) faults.push('chin');
            if (ex.minDescentMs && ev.ms < ex.minDescentMs) faults.push('slow');
            for (const f of faults) res.faults[f] = (res.faults[f] || 0) + 1;
            chinMax = -1;
            cleanStreak = faults.length || ev.tooFast ? 0 : cleanStreak + 1;
            beep('rep');
            coach.say(repLine(res.reps, target, !faults.length && !ev.tooFast, cleanStreak), { kind: 'count' });
            const after = (text, key) => setTimeout(() => coach.say(text, { kind: 'cue', key, gap: 9000, maxPerSet: 2 }), 700);
            if (ev.tooFast) { res.fast++; if (t - lastFastCue > 6000) { lastFastCue = t; setCue(ex.fastCue || 'Slow down', 'warn'); after(coach.vary(['Slower.', 'Slow it down.', 'Control it.'], 'fast'), 'fast'); } }
            else if (faults.includes('chin')) { setCue('Get your chin over the bar', 'warn'); after('Chin over the bar.', 'chin'); }
            else if (faults.includes('slow')) { setCue('Slower: 3 to 5 seconds down', 'warn'); after('Slower on the way down.', 'slow'); }
            else if (!faults.length) setCue('Good rep', 'good');
            if (target && res.reps >= target) { setCue('Set done', 'good'); setTimeout(finish, 1200); }
          } else if (ev?.type === 'partial') {
            res.partials++; cleanStreak = 0; beep('partial');
            if (t - lastPartialCue > 3000) { lastPartialCue = t; setCue(ex.partialCue || 'Full range', 'warn'); coach.say(ex.partialCue || 'Full range.', { kind: 'cue', key: 'partial', gap: 8000, maxPerSet: 2 }); }
            monitor.endRep();
          }
        } else if (hold) {
          const inPos = ex.inPosition(pose);
          const ms = hold.update(inPos, t);
          const sec = Math.floor(ms / 1000);
          $count.textContent = sec;
          $status.textContent = inPos ? 'Holding' : 'Get into position';
          const cue = monitor.update(pose, t, inPos);
          if (cue) { setCue(cue.cue, 'warn'); coach.say(cue.say || cue.cue, { kind: 'cue', key: 'cue:' + cue.id, gap: 9000, maxPerSet: 2 }); }
          if (sec !== lastSpokenSec && sec > 0 && (sec % 10 === 0 || (step.target - sec <= 3 && step.target - sec > 0))) { lastSpokenSec = sec; beep('tick'); if (step.target - sec > 3) coach.say(num(sec), { kind: 'count' }); void ({ interrupt: true }); }
          res.holdSec = ms / 1000;
          if (step.target && sec >= step.target) { setTimeout(() => { monitor.endRep(); finish(); }, 300); return; }
        }
      } else {
        drawSkeleton(canvas, video, null);
        if (t - lastSeen > 1500) $status.textContent = 'Step back so your whole body is in view';
        if (ready && t - lastSeen > 7000 && t - lastVisCue > 25000) {
          lastVisCue = t; struggled = true;
          coach.say(visTries++ === 0 ? (seenOnce ? "I've lost you. Step back into the frame." : `I can't see you yet. ${E.FACE[step.ex] || 'Get your whole body in the frame.'}`) : 'Still can\'t see you. Try moving the phone further back, about three metres.', { kind: 'coach', key: 'vis', gap: 20000 });
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function next(prev) {
  stopCamera();
  session.i++;
  if (session.i >= session.steps.length) { endSession(); return; }
  const nxt = session.steps[session.i];
  if (!prev.restSec) { runStep(); return; }
  rest(prev.restSec, nxt);
}

function rest(sec, nxt) {
  const ex = E.EXERCISES[nxt.ex];
  let left = sec;
  app.innerHTML = `
    <div class="rest">
      <div class="muted">Rest</div>
      <div class="clock" id="clock">${left}</div>
      <p>Next: <b>${esc(ex.name)}</b> · ${nxt.label ? esc(nxt.label) : `set ${nxt.set} of ${nxt.sets}`}</p>
      ${ex.mode !== 'hold' && ex.mode !== 'manual' ? `<p><label class="muted">Weight (kg) <input type="number" inputmode="decimal" step="0.5" min="0" id="w" value="${weights[nxt.ex] ?? ''}" placeholder="–"></label></p>` : ''}
      <p class="hint">${esc(E.FACE[nxt.ex] || VIEW_HINT[ex.view] || '')}</p>
      ${(() => { const u = E.exerciseImage(nxt.ex, session.routineId, session.week); return u ? `<p>${imgTag(u, 'restimg')}</p>` : ''; })()}
      <div class="row" style="justify-content:center;margin-top:18px">
        <button class="btn" id="plus30">+30 s</button>
        <button class="btn primary" id="skip">Start now</button>
      </div>
      <p style="margin-top:22px"><button class="btn ghost sm" id="quit">End session</button></p>
    </div>`;
  const w = document.getElementById('w');
  if (w) w.onchange = () => { const v = parseFloat(w.value); if (Number.isFinite(v)) weights[nxt.ex] = v; else delete weights[nxt.ex]; store.set('weights', weights); };
  const myLoop = ++loopId;
  const clock = document.getElementById('clock');
  const cur = session.steps[session.i - 1];
  const newEx = !cur || cur.ex !== nxt.ex;
  if (newEx) setTimeout(() => coach.say(coach.vary([`Rest up. ${spoken(nxt.ex)} next.`, `Take a breather. ${spoken(nxt.ex)} coming up.`, `Rest. Then ${spoken(nxt.ex).toLowerCase()}.`], 'restnew'), { kind: 'coach', key: 'rest' + session.i, gap: 0 }), 1800);
  const go = () => { if (myLoop !== loopId) return; stopLoop(); runStep(); };
  document.getElementById('skip').onclick = go;
  document.getElementById('plus30').onclick = () => { left += 30; clock.textContent = left; };
  document.getElementById('quit').onclick = () => { stopLoop(); endSession(); };
  const iv = setInterval(() => {
    if (myLoop !== loopId) { clearInterval(iv); return; }
    left--; clock.textContent = Math.max(0, left);
    if (left === 30 && sec >= 60 && Math.random() < 0.35) coach.say(coach.vary(['Shake it out.', 'Breathe.', 'Grab some water if you need it.'], 'rest30'), { kind: 'chatter', key: 'rest30', gap: 120000 });
    if (left === 10) coach.say(coach.vary(['Ten seconds.', 'Ten seconds, get set.', 'Get ready.'], 'ten'), { kind: 'coach', key: 'ten' + session.i, gap: 0 });
    if (left <= 3 && left > 0) beep('tick');
    if (left <= 0) { clearInterval(iv); beep('go'); go(); }
  }, 1000);
}

function endSession() {
  stopCamera(); keepAwake(false);
  const s = session; session = null;
  if (!s) { home(); return; }
  const rec = { id: s.id, date: s.date, end: new Date().toISOString(), routineId: s.routineId, routineName: s.routineName, week: s.week, sets: s.results };
  if (rec.sets.length && !s.practice) { log.push(rec); store.set('log', log); }
  const totalReps = rec.sets.reduce((a, x) => a + (x.reps || 0), 0);
  void totalReps;
  if (rec.sets.length) coach.say(coach.vary(["That's the session. Great work today.", "And that's a wrap. Well done.", 'Session done. Nice work.'], 'end'), { kind: 'coach', gap: 0 });
  summary(rec, s.practice);
}

const fullSummary = (rec) => [E.sessionSummary(rec), rec.watch ? W.watchLine(rec.watch) : ''].filter(Boolean).join('\n');
const recLine = (s) => (s.routineId === 'run' ? (s.watch ? W.watchLine(s.watch).split('\n')[0].replace(/^Watch[^:]*: /, '') : 'Run') : `${s.sets.length} sets${s.watch?.avgHr ? ` · avg ${s.watch.avgHr} bpm` : ''}`);
const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });

function summary(rec, practice = false) {
  if (typeof rec === 'string') rec = log.find((x) => x.id === rec);
  if (!rec) { home(); return; }
  const save = () => { if (!practice) store.set('log', log); };
  const text = fullSummary(rec);
  app.innerHTML = `
    <button class="btn ghost sm" data-go="home">← Home</button>
    <h1>${practice ? 'Practice done' : 'Session saved'}</h1>
    <p class="muted small">Send this to Claude to update your training log.</p>
    <pre class="summary" id="sum">${esc(text)}</pre>
    <div class="card" id="watchCard"></div>
    <label class="muted small">Add a note (how it felt, any pain, sleep):</label>
    <textarea id="note" placeholder="e.g. back felt fine, slept 6 h">${esc(rec.note || '')}</textarea>
    <div class="row" style="margin-top:10px">
      <button class="btn primary grow" id="share">Share / copy</button>
      ${practice ? '' : '<button class="btn" id="del">Delete</button>'}
    </div>`;
  const refresh = () => { document.getElementById('sum').textContent = fullSummary(rec); };
  watchCard(document.getElementById('watchCard'), rec, () => { save(); refresh(); });
  const note = document.getElementById('note');
  note.oninput = () => { rec.note = note.value; refresh(); save(); };
  document.getElementById('share').onclick = async () => {
    const t = fullSummary(rec);
    try {
      if (navigator.share) await navigator.share({ text: t });
      else { await navigator.clipboard.writeText(t); alert('Copied'); }
    } catch { try { await navigator.clipboard.writeText(t); alert('Copied'); } catch { /* ignore */ } }
  };
  const del = document.getElementById('del');
  if (del) del.onclick = () => { if (confirm('Delete this session?')) { const i = log.findIndex((x) => x.id === rec.id); if (i >= 0) log.splice(i, 1); store.set('log', log); home(); } };
}

/** Watch data for a session: pull it from Health Connect (Android app) or type it in. */
function watchCard(el, rec, changed) {
  const isRun = rec.routineId === 'run';
  const render = (msg = '') => {
    const d = rec.watch;
    el.innerHTML = `<b>Watch data</b>
      ${d ? `<pre class="summary small">${esc(W.watchLine(d))}</pre>` : '<p class="small muted">Heart rate, calories and duration from your Galaxy Watch.</p>'}
      ${msg ? `<p class="small">${esc(msg)}</p>` : ''}
      <div class="row">
        ${W.available() ? `<button class="btn ${d ? '' : 'primary'} grow" id="wPull">${d ? 'Pull again' : 'Pull from watch'}</button>` : ''}
        <button class="btn ${W.available() || d ? 'ghost' : ''} sm" id="wType">${d ? 'Edit' : 'Type in'}</button>
      </div>
      <div id="wForm"></div>`;
    const pull = document.getElementById('wPull');
    if (pull) pull.onclick = async () => {
      pull.disabled = true; pull.textContent = 'Looking…';
      try {
        let st = await W.status();
        if (st === 'no-permission') st = await W.connect();
        if (st === 'no-health-connect') { render('Health Connect is not available. Open Settings → Watch to set it up.'); return; }
        if (st !== 'ok') { render('RepCoach needs permission to read workouts and heart rate. Open Settings → Watch → Connect.'); return; }
        const w = await W.forSession(rec);
        if (!w) {
          const from = new Date(Date.parse(rec.date) - W.PAD_MS).toISOString(); const to = new Date(Date.parse(rec.end || rec.date) + W.PAD_MS).toISOString();
          render(`No watch workout found between ${hhmm(from)} and ${hhmm(to)}. Open Samsung Health on the phone and pull down to sync, then try again. Next time, start a workout on the watch when you start the session.`);
          return;
        }
        rec.watch = w; changed(); render();
      } catch (e) { render(`Could not read watch data (${e?.message || e}). You can type it in instead.`); }
    };
    document.getElementById('wType').onclick = () => {
      const d = rec.watch || {};
      const f = (id, label, val, step = 1) => `<li class="row between"><span>${label}</span><input type="number" inputmode="decimal" id="${id}" min="0" step="${step}" value="${val ?? ''}"></li>`;
      document.getElementById('wForm').innerHTML = `<ul class="list">
        ${f('wMin', 'Duration (min)', d.minutes)}${f('wAvg', 'Avg heart rate (bpm)', d.avgHr)}${f('wMax', 'Max heart rate (bpm)', d.maxHr)}${f('wKcal', 'Calories (kcal)', d.kcal)}
        ${isRun ? f('wKm', 'Distance (km)', d.km, 0.01) : ''}</ul>
        <button class="btn primary block" id="wSave">Save watch data</button>`;
      document.getElementById('wSave').onclick = () => {
        const n = (id) => { const v = parseFloat(document.getElementById(id)?.value); return Number.isFinite(v) && v > 0 ? v : undefined; };
        const w = { ...(rec.watch || {}), source: 'manual', minutes: n('wMin'), avgHr: n('wAvg'), maxHr: n('wMax'), kcal: n('wKcal') };
        if (isRun) { w.km = n('wKm'); w.paceSecPerKm = w.km && w.minutes ? Math.round((w.minutes * 60) / w.km) : undefined; delete w.splits; }
        rec.watch = w; changed(); render();
      };
    };
  };
  render();
}

/** End-of-day watch summary: sleep, resting heart rate, steps, calories, workouts. */
async function dayView(offset = 0) {
  offset = Number(offset) || 0;
  const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() + offset);
  const label = offset === 0 ? 'Today' : offset === -1 ? 'Yesterday' : fmtDate(d0.toISOString());
  app.innerHTML = `<button class="btn ghost sm" data-go="home">← Home</button><h1>Watch day</h1>
    <div class="row" style="margin-bottom:8px">
      <button class="btn sm" data-go="day:${offset - 1}">← Earlier</button>
      <b class="grow" style="text-align:center">${esc(label)}</b>
      ${offset < 0 ? `<button class="btn sm" data-go="day:${offset + 1}">Later →</button>` : '<span style="width:84px"></span>'}
    </div>
    <pre class="summary" id="daySum">Reading from Health Connect…</pre>
    <p class="hint">Sync first: open Samsung Health and pull down on the home screen. Sleep needs the watch on overnight.</p>
    <button class="btn primary block" id="dayShare" disabled>Share / copy</button>`;
  const out = document.getElementById('daySum');
  if (!W.available()) { out.textContent = 'Only available in the RepCoach Android app.'; return; }
  try {
    let st = await W.status();
    if (st === 'no-permission') st = await W.connect();
    if (st !== 'ok') { out.textContent = 'RepCoach can\'t read your watch data yet. Open Settings → Watch → Connect.'; return; }
    const text = W.dayText(await W.day(d0.getTime()), Intl.DateTimeFormat().resolvedOptions().timeZone);
    out.textContent = text;
    const share = document.getElementById('dayShare'); share.disabled = false;
    share.onclick = async () => {
      try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); alert('Copied'); } }
      catch { try { await navigator.clipboard.writeText(text); alert('Copied'); } catch { /* ignore */ } }
    };
  } catch (e) { out.textContent = `Could not read watch data (${e?.message || e}).`; }
}

/** Log a run: import it from the watch (Android app) or type it in. */
async function runView() {
  app.innerHTML = `<button class="btn ghost sm" data-go="home">← Home</button><h1>Log a run</h1>
    <div id="runList"><p class="muted small">${W.available() ? 'Looking for runs on your watch…' : ''}</p></div>
    <button class="btn block" id="runManual">Type it in instead</button>`;
  const addRun = (date, end, watch) => {
    const rec = { id: 'run-' + Date.parse(date), date, end, routineId: 'run', routineName: 'Run', week: E.planWeek(new Date(date)).abs, sets: [], watch };
    const i = log.findIndex((x) => x.id === rec.id);
    if (i >= 0) log[i] = { ...log[i], watch }; else { log.push(rec); log.sort((a, b) => Date.parse(a.date) - Date.parse(b.date)); }
    store.set('log', log); summary(log.find((x) => x.id === rec.id));
  };
  document.getElementById('runManual').onclick = () => {
    const now = new Date(); const end = now.toISOString(); const start = new Date(now - 40 * 60000).toISOString();
    addRun(start, end, null);
  };
  const box = document.getElementById('runList');
  if (!W.available()) {
    box.innerHTML = '<p class="muted small">Install the RepCoach Android app to import runs from your watch automatically. In the browser, type the numbers in from Samsung Health.</p>';
    return;
  }
  try {
    let st = await W.status();
    if (st === 'no-permission') st = await W.connect();
    if (st !== 'ok') { box.innerHTML = '<p class="small">RepCoach can\'t read your watch data yet. Open Settings → Watch → Connect.</p>'; return; }
    const ws = (await W.workouts(new Date(Date.now() - 8 * 864e5).toISOString(), new Date().toISOString()))
      .filter(({ w }) => W.isRunType(w.workoutType)).map(({ w, hr }) => ({ w, d: W.summarizeWorkout(w, hr) }));
    if (!ws.length) { box.innerHTML = '<p class="small">No runs or walks from the last 8 days. Open Samsung Health on the phone and pull down to sync, then come back.</p>'; return; }
    box.innerHTML = `<p class="muted small">Runs and walks from the last 8 days. Tap one to save it.</p>` + ws.map(({ w, d }, i) => {
      const done = log.some((x) => x.id === 'run-' + Date.parse(w.startDate));
      return `<button class="btn block" style="margin:6px 0;text-align:left" data-run="${i}"><b>${esc(W.typeName(w.workoutType))} · ${esc(fmtDate(w.startDate))} ${esc(hhmm(w.startDate))}</b>${done ? ' · saved' : ''}<br>
        <span class="small muted">${esc(W.watchLine(d).replace(/^Watch: /, ''))}</span></button>`;
    }).join('');
    box.querySelectorAll('[data-run]').forEach((b) => { b.onclick = () => { const { w, d } = ws[Number(b.dataset.run)]; addRun(w.startDate, w.endDate, d); }; });
  } catch (e) { box.innerHTML = `<p class="small">Could not read watch data (${esc(e?.message || e)}).</p>`; }
}

function history() {
  app.innerHTML = `<button class="btn ghost sm" data-go="home">← Home</button><h1>History</h1>
    ${log.slice().reverse().map((s) => `<div class="card"><div class="row between"><b>${esc(s.routineName)}</b><span class="muted small">${esc(new Date(s.date).toLocaleDateString('en-ZA'))}</span></div>
      <p class="small muted">${esc(recLine(s))}</p><button class="btn sm" data-go="summary:${s.id}">View / share</button></div>`).join('') || '<p class="muted">No sessions yet.</p>'}`;
}

function settingsView() {
  app.innerHTML = `
    <button class="btn ghost sm" data-go="home">← Home</button>
    <h1>Settings</h1>
    <div class="card"><ul class="list">
      <li class="row between"><span>Pull-up stage<br><span class="small muted">1 hang · 2 thick band · 3 thin band · 4 strict</span></span>
        <select id="stage">${[1, 2, 3, 4].map((n) => `<option ${n === settings.pullupStage ? 'selected' : ''}>${n}</option>`).join('')}</select></li>
      <li class="row between"><span>Rest between sets (s)</span><input type="number" id="rest" min="0" step="15" value="${settings.restSec}"></li>
      <li class="row between"><span>Voice</span><input type="checkbox" id="voice" ${settings.voice ? 'checked' : ''} style="width:26px;height:26px"></li>
      <li class="row between"><span>Coach talk<br><span class="small muted">Quiet: counts + form only · Chatty: tips and encouragement</span></span>
        <select id="talk">${['quiet', 'normal', 'chatty'].map((k) => `<option value="${k}" ${settings.talk === k ? 'selected' : ''}>${k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select></li>
      <li class="row between"><span>Coach voice</span>
        <select id="voiceName" style="max-width:55%"><option value="">Emma (natural, recorded)</option><option value="device:auto" ${settings.voiceName === 'device:auto' ? 'selected' : ''}>Phone voice (auto)</option>${englishVoices().map((v) => `<option value="${esc(v.name)}" ${settings.voiceName === v.name ? 'selected' : ''}>Phone: ${esc(v.name)}</option>`).join('')}</select></li>
      <li><button class="btn sm" id="testVoice">Test voice</button></li>
      <li class="row between"><span>Beeps</span><input type="checkbox" id="beep" ${settings.beep ? 'checked' : ''} style="width:26px;height:26px"></li>
      <li class="row between"><span>Pose model<br><span class="small muted">Full is more accurate, Lite is faster</span></span>
        <select id="model"><option value="lite" ${settings.model === 'lite' ? 'selected' : ''}>Lite</option><option value="full" ${settings.model === 'full' ? 'selected' : ''}>Full</option></select></li>
      <li class="row between"><span>Camera</span>
        <select id="facing"><option value="user" ${settings.facing === 'user' ? 'selected' : ''}>Front (selfie)</option><option value="environment" ${settings.facing === 'environment' ? 'selected' : ''}>Back</option></select></li>
    </ul></div>
    <h2>Watch</h2>
    <div class="card" id="watchSet"><p class="small muted">${W.available() ? 'Checking Health Connect…' : 'Install the RepCoach Android app to pull heart rate, calories and runs from your Galaxy Watch automatically. In the browser you can type them in after a session.'}</p></div>
    <h2>Sync to Claude</h2>
    <div class="card">
      <p class="small muted">Uploads your sessions and the last 7 days of watch and Samsung Health data to a private GitHub repo whenever you open the app or save a session, so Claude can read them. No copy-pasting.</p>
      <ul class="list">
        <li class="row between"><span>Repo</span><input type="text" id="syncRepo" value="${esc(settings.syncRepo || S.DEFAULT_REPO)}" style="width:60%"></li>
        <li class="row between"><span>Access key</span><input type="password" id="syncToken" placeholder="github_pat_…" value="${esc(settings.syncToken || '')}" style="width:60%" autocomplete="off"></li>
      </ul>
      <button class="btn primary block" id="syncBtn">Save and sync now</button>
      <p class="small" id="syncStatus">${settings.syncError ? `Last sync failed: ${esc(settings.syncError)}` : settings.lastSync ? `Last synced ${esc(fmtDate(settings.lastSync))} ${esc(new Date(settings.lastSync).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }))}` : 'Not set up yet.'}</p>
    </div>
    <h2>Data</h2>
    <button class="btn block" id="export">Export all sessions (JSON)</button>
    <button class="btn block" id="import" style="margin-top:8px">Import sessions (JSON)</button>
    <input type="file" id="importFile" accept="application/json,.json" hidden>
    <p class="hint">Data is stored only in ${W.available() ? 'this app' : 'this browser'} on this phone. Export it before clearing ${W.available() ? 'app' : 'browser'} data. Moving from the web version to the app: export there, import here.</p>`;
  const bind = (id, key, conv) => { document.getElementById(id).onchange = (e) => { settings[key] = conv(e.target.type === 'checkbox' ? e.target.checked : e.target.value); saveSettings(); }; };
  bind('stage', 'pullupStage', Number); bind('rest', 'restSec', (v) => Math.max(0, Number(v) || 0)); bind('voice', 'voice', Boolean); bind('talk', 'talk', String); bind('beep', 'beep', Boolean);
  document.getElementById('voiceName').onchange = (e) => { settings.voiceName = e.target.value || null; saveSettings(); pickVoice(); unlockAudio(); };
  document.getElementById('testVoice').onclick = () => { unlockAudio(); coach.say('Nice set. Watch your elbows next time.', { kind: 'count' }); }; bind('model', 'model', String); bind('facing', 'facing', String);
  document.getElementById('export').onclick = () => {
    const blob = new Blob([JSON.stringify({ version: APP_VERSION, exported: new Date().toISOString(), weights, log }, null, 2)], { type: 'application/json' });
    const name = `repcoach-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (W.available() && navigator.canShare?.({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  };
  const fileIn = document.getElementById('importFile');
  document.getElementById('import').onclick = () => fileIn.click();
  fileIn.onchange = async () => {
    try {
      const data = JSON.parse(await fileIn.files[0].text());
      const ids = new Set(log.map((x) => x.id)); let added = 0;
      for (const r of data.log || []) if (r && r.id && !ids.has(r.id)) { log.push(r); added++; }
      log.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      Object.assign(weights, data.weights || {});
      store.set('log', log); store.set('weights', weights);
      alert(`Imported ${added} session${added === 1 ? '' : 's'} and your dumbbell weights.`);
    } catch { alert('That file could not be read. Use a RepCoach export (.json).'); }
  };
  watchSettings(document.getElementById('watchSet'));
  document.getElementById('syncBtn').onclick = async () => {
    settings.syncRepo = document.getElementById('syncRepo').value.trim() || S.DEFAULT_REPO;
    settings.syncToken = document.getElementById('syncToken').value.trim();
    saveSettings();
    const st = document.getElementById('syncStatus');
    if (!settings.syncToken) { st.textContent = 'Sync is off (no key).'; return; }
    st.textContent = 'Syncing…';
    try { const n = await syncNow({ force: true }); st.textContent = `Synced (${n} file${n === 1 ? '' : 's'} updated).`; }
    catch (e) { st.textContent = `Sync failed: ${e?.message || e}`; }
  };
}

async function watchSettings(el) {
  if (!W.available()) return;
  const st = await W.status();
  const msg = {
    ok: 'Connected. After a session, tap “Pull from watch” on the summary. Runs: Home → Log a run. Sleep, resting HR and steps: Home → Watch day summary.',
    'no-permission': 'Not connected yet. Tap Connect and allow all (exercise, heart rate, sleep, steps, calories…). In Samsung Health also turn on Settings → Health Connect so the watch data is shared.',
    'no-health-connect': 'Health Connect is not available on this phone.',
  }[st] || '';
  el.innerHTML = `<p class="small">${esc(msg)}</p>${W.lastError ? `<p class="small muted">Details: ${esc(W.lastError)}</p>` : ''}<div class="row">
    ${st !== 'ok' ? '<button class="btn primary grow" id="wConnect">Connect</button>' : ''}
    <button class="btn ${st === 'ok' ? 'grow' : ''}" id="wOpen">Open Health Connect</button></div>`;
  const c = document.getElementById('wConnect');
  if (c) c.onclick = async () => { await W.connect(); watchSettings(el); };
  document.getElementById('wOpen').onclick = () => W.openSettings();
}

// ---------------- routing ----------------
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  const [view, arg] = b.dataset.go.split(':');
  ({ home, overview, summary, history, run: runView, day: dayView, settings: settingsView })[view]?.(arg);
});

home();
if (useRecorded()) V.use(RECORDED).catch(() => {});
Promise.all([W.init(), initNativeSpeech()]).then(([native]) => {
  if (native && !session && app.querySelector('[data-go="settings"]')) home();
  syncNow().catch(() => {});
  if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
});
// warm up the model in the background so the first set starts quickly
setTimeout(() => { getLandmarker().catch(() => {}); }, 1500);
