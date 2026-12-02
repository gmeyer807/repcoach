import * as E from './engine.js';

const APP_VERSION = '0.3.1';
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
  set(k, v) { try { localStorage.setItem('rc_' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};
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
function speak(text, { interrupt = false, level = 0 } = {}) {
  if (!settings.voice || !('speechSynthesis' in window) || !text) return;
  if (level > (TALK[settings.talk] ?? 2)) return;
  if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.05; u.lang = 'en-GB';
  speechSynthesis.speak(u);
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const PRAISE = ['Good', 'Nice', 'Solid', 'Great control', 'Good rep', 'Strong'];
let actx = null;
function unlockAudio() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { /* no audio */ }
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
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && session) keepAwake(true); });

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
  if (target) {
    const left = target - n;
    if (left === 1) extra = 'Last one';
    else if (left === 2) extra = 'Two more';
    else if (target >= 8 && n === Math.ceil(target / 2)) extra = 'Halfway';
  }
  if (!extra && clean && cleanStreak > 0 && cleanStreak % 3 === 0 && (TALK[settings.talk] ?? 2) >= 2) extra = pick(PRAISE);
  return extra && (TALK[settings.talk] ?? 2) >= 1 ? `${n}. ${extra}` : String(n);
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
        <p class="small muted">Carry your phone for pace. Stretch after: <a href="https://darebee.com/workouts/hamstring-stretch-workout.html" target="_blank" rel="noopener">Hamstring Stretch</a> · <a href="https://darebee.com/workouts/hip-flexors-workout.html" target="_blank" rel="noopener">Hip Flexors</a></p></div>`;
    }
    if (today === 'stretch') {
      return `<div class="card today"><div class="pill">Today</div><h1>Stretch (10–15 min)</h1>
        <p class="links"><a href="https://www.darebee.com/workouts/full-stretch-workout.html" target="_blank" rel="noopener">Full Stretch</a><a href="https://darebee.com/workouts/hip-opener-workout.html" target="_blank" rel="noopener">Hip Opener</a></p>
        <div class="strip">${E.STRETCH_IMAGES.stretch.map((u) => imgTag(u)).join('')}</div>
        <p class="small muted">Hold each stretch 30–60 s, strong but not painful.</p></div>`;
    }
    return `<div class="card today"><div class="pill">Today</div><h1>Rest day</h1><p class="muted">Eat well, sleep well. Optional easy run or walk.</p></div>`;
  };
  app.innerHTML = `
    <div class="row between"><div><h1>RepCoach</h1><div class="muted small">${esc(fmtDate(new Date()))}</div></div>
      <button class="btn ghost sm" data-go="settings">Settings</button></div>
    ${started ? '' : `<div class="banner">Your plan starts Monday 7 December. You can try any session now to test the camera.</div>`}
    ${todayCard()}
    <h2>All sessions</h2>
    ${Object.entries(E.ROUTINES).map(([id, r]) => `<button class="btn block" style="margin:6px 0;text-align:left" data-go="overview:${id}">${esc(r.name)}</button>`).join('')}
    <h2>Practice one exercise</h2>
    <div class="row"><select id="practice" class="grow">${Object.entries(E.EXERCISES).filter(([, x]) => x.mode !== 'manual').map(([id, x]) => `<option value="${id}">${esc(x.name)}</option>`).join('')}</select>
      <button class="btn" id="practiceGo">Go</button></div>
    <h2>History</h2>
    ${log.length ? log.slice().reverse().slice(0, 5).map((s) => `<div class="card"><div class="row between"><b>${esc(s.routineName)}</b><span class="muted small">${esc(new Date(s.date).toLocaleDateString('en-ZA'))}</span></div>
      <p class="small muted">${s.sets.length} sets</p><button class="btn sm" data-go="summary:${s.id}">View / share</button></div>`).join('') : '<p class="muted">No sessions yet.</p>'}
    ${log.length > 5 ? `<button class="btn ghost" data-go="history">All history</button>` : ''}
    <p class="muted small" style="margin-top:28px">v${APP_VERSION} · pose tracking runs on your phone; nothing is uploaded.</p>`;
  document.getElementById('practiceGo').onclick = () => {
    const id = document.getElementById('practice').value;
    startSession({ practice: id });
  };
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
  speak(practice ? `Practice ${sayName(exName(practice))}` : `Let's go. ${sayName(session.routineName)}. ${steps.length} sets today.`, { interrupt: true, level: 1 });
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
          <div class="set">${step.label ? esc(step.label) : `Set ${step.set} of ${step.sets}`} · target ${step.unit === 'sec' ? step.target + ' s' : target ? target + ' reps' : 'max (stop 1–2 before failure)'}${res.weight ? ` · ${res.weight} kg` : ''}</div>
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
  const amount = step.unit === 'sec' ? `${step.target} seconds` : target ? `${target} reps` : 'as many as you can, stop one or two before failure';
  const prev = session.steps[session.i - 1];
  const firstOfExercise = !prev || prev.ex !== step.ex || prev.block !== step.block;
  const faceText = E.FACE[step.ex] ? `${E.FACE[step.ex]} About 2 and a half to 3 metres away, whole body in the frame.` : '';
  if (!manual && faceText && (firstOfExercise || step.label)) { setCue(E.FACE[step.ex], ''); }
  if (!manual && faceText && firstOfExercise) speak(faceText, { interrupt: true });
  speak(`${step.label ? step.label : `Set ${step.set} of ${step.sets}`}. ${sayName(ex.name)}. ${amount}${res.weight ? `, ${res.weight} kilos` : ''}.`, { level: 1 });
  if (E.TIPS[step.ex] && (step.set === 1 || Math.random() < 0.5)) speak(pick(E.TIPS[step.ex]), { level: 2 });

  let finished = false;
  const finish = () => {
    if (finished) return; finished = true;
    stopLoop();
    const nFaults = Object.values(res.faults).reduce((a, b) => a + b, 0);
    const top = Object.entries(res.faults).sort((a, b) => b[1] - a[1])[0];
    const what = step.unit === 'sec' ? `${Math.round(res.holdSec)} seconds` : `${res.reps} reps`;
    beep('done');
    speak(`Set done. ${what}${nFaults && top ? `. Next time, watch the ${faultLabel(ex, top[0])}` : (res.reps || res.holdSec) && !manual ? ', clean set' : ''}.`, { level: 1 });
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
    const upd = (d) => { res.reps = Math.max(0, res.reps + d); $m.textContent = res.reps; if (d > 0) { beep('rep'); speak(repLine(res.reps, target, false, 0), { interrupt: true }); } if (target && res.reps >= target) setTimeout(finish, 800); };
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
  let seenOnce = false; let lastVisCue = -1e9; let sideMissingSince = null; let cleanStreak = 0;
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
      if (!ready) { requestAnimationFrame(tick); return; }
      if (norm && world) {
        lastSeen = t;
        if (!seenOnce) { seenOnce = true; speak('I can see you. Start when ready.', { level: 2 }); }
        const pose = new E.Pose(world, norm);
        if (counter) {
          const v = ex.metric(pose);
          $status.textContent = v == null ? 'Turn so the camera sees your working side' : `Tracking · ${Math.round(v)}`;
          if (v == null) { sideMissingSince ??= t; if (t - sideMissingSince > 3000 && t - lastVisCue > 10000) { lastVisCue = t; speak(`I can't see you clearly. ${faceText || 'Whole body in the frame.'}`, { level: 1 }); } }
          else sideMissingSince = null;
          const active = counter.state === 'out';
          const cue = monitor.update(pose, t, active);
          if (cue) { setCue(cue, 'warn'); speak(cue); }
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
            speak(repLine(res.reps, target, !faults.length && !ev.tooFast, cleanStreak), { interrupt: true });
            if (ev.tooFast) { res.fast++; if (t - lastFastCue > 6000) { lastFastCue = t; setCue(ex.fastCue || 'Slow down', 'warn'); speak(ex.fastCue || 'Slow down'); } }
            else if (faults.includes('chin')) { setCue('Get your chin over the bar', 'warn'); speak('Chin over the bar'); }
            else if (faults.includes('slow')) { setCue('Slower: 3 to 5 seconds down', 'warn'); speak('Slower, three to five seconds'); }
            else if (!faults.length) setCue('Good rep', 'good');
            if (target && res.reps >= target) { setCue('Set done', 'good'); setTimeout(finish, 1200); }
          } else if (ev?.type === 'partial') {
            res.partials++; cleanStreak = 0; beep('partial');
            if (t - lastPartialCue > 3000) { lastPartialCue = t; setCue(ex.partialCue || 'Full range', 'warn'); speak(ex.partialCue || 'Full range'); }
            monitor.endRep();
          }
        } else if (hold) {
          const inPos = ex.inPosition(pose);
          const ms = hold.update(inPos, t);
          const sec = Math.floor(ms / 1000);
          $count.textContent = sec;
          $status.textContent = inPos ? 'Holding' : 'Get into position';
          const cue = monitor.update(pose, t, inPos);
          if (cue) { setCue(cue, 'warn'); speak(cue); }
          if (sec !== lastSpokenSec && sec > 0 && (sec % 10 === 0 || (step.target - sec <= 3 && step.target - sec > 0))) { lastSpokenSec = sec; beep('tick'); speak(String(step.target - sec <= 3 ? step.target - sec : sec), { interrupt: true }); }
          res.holdSec = ms / 1000;
          if (step.target && sec >= step.target) { setTimeout(() => { monitor.endRep(); finish(); }, 300); return; }
        }
      } else {
        drawSkeleton(canvas, video, null);
        if (t - lastSeen > 1500) $status.textContent = 'Step back so your whole body is in view';
        if (t - lastSeen > 3000 && t - lastVisCue > 10000) { lastVisCue = t; speak(seenOnce ? "I can't see you. Step back into the frame." : `Get into position. ${faceText || 'Whole body in the frame.'}`, { level: 1 }); }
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
  speak(`Rest ${sec} seconds. Next, ${sayName(ex.name)}${nxt.label ? `, ${nxt.label}` : `, set ${nxt.set} of ${nxt.sets}`}.`, { level: 1 });
  const cur = session.steps[session.i - 1];
  if (E.FACE[nxt.ex] && (!cur || cur.ex !== nxt.ex)) speak(E.FACE[nxt.ex], { level: 1 });
  const go = () => { if (myLoop !== loopId) return; stopLoop(); runStep(); };
  document.getElementById('skip').onclick = go;
  document.getElementById('plus30').onclick = () => { left += 30; clock.textContent = left; };
  document.getElementById('quit').onclick = () => { stopLoop(); endSession(); };
  const iv = setInterval(() => {
    if (myLoop !== loopId) { clearInterval(iv); return; }
    left--; clock.textContent = Math.max(0, left);
    if (left === 30 && sec >= 45) speak(pick(['30 seconds. Shake it out and breathe.', '30 seconds left. Sip some water.', 'Halfway through your rest. Breathe deep.']), { level: 2 });
    if (left === 10) speak(`10 seconds. Get ready for ${sayName(ex.name)}.`, { level: 1 });
    if (left <= 3 && left > 0) { beep('tick'); speak(String(left), { interrupt: true, level: 1 }); }
    if (left <= 0) { clearInterval(iv); beep('go'); speak('Go', { interrupt: true }); go(); }
  }, 1000);
}

function endSession() {
  stopCamera(); keepAwake(false);
  const s = session; session = null;
  if (!s) { home(); return; }
  const rec = { id: s.id, date: s.date, routineId: s.routineId, routineName: s.routineName, week: s.week, sets: s.results };
  if (rec.sets.length && !s.practice) { log.push(rec); store.set('log', log); }
  const totalReps = rec.sets.reduce((a, x) => a + (x.reps || 0), 0);
  speak(rec.sets.length ? `Session complete. ${rec.sets.length} sets and ${totalReps} reps. Nice work, see you next session.` : 'Session ended.', { level: 1 });
  summary(rec, s.practice);
}

function summary(rec, practice = false) {
  if (typeof rec === 'string') rec = log.find((x) => x.id === rec);
  if (!rec) { home(); return; }
  const text = E.sessionSummary(rec);
  app.innerHTML = `
    <button class="btn ghost sm" data-go="home">← Home</button>
    <h1>${practice ? 'Practice done' : 'Session saved'}</h1>
    <p class="muted small">Send this to Claude to update your training log.</p>
    <pre class="summary" id="sum">${esc(text)}</pre>
    <label class="muted small">Add a note (how it felt, any pain, sleep):</label>
    <textarea id="note" placeholder="e.g. back felt fine, slept 6 h">${esc(rec.note || '')}</textarea>
    <div class="row" style="margin-top:10px">
      <button class="btn primary grow" id="share">Share / copy</button>
      ${practice ? '' : '<button class="btn" id="del">Delete</button>'}
    </div>`;
  const note = document.getElementById('note');
  note.oninput = () => { rec.note = note.value; document.getElementById('sum').textContent = E.sessionSummary(rec); if (!practice) store.set('log', log); };
  document.getElementById('share').onclick = async () => {
    const t = E.sessionSummary(rec);
    try {
      if (navigator.share) await navigator.share({ text: t });
      else { await navigator.clipboard.writeText(t); alert('Copied'); }
    } catch { try { await navigator.clipboard.writeText(t); alert('Copied'); } catch { /* ignore */ } }
  };
  const del = document.getElementById('del');
  if (del) del.onclick = () => { if (confirm('Delete this session?')) { const i = log.findIndex((x) => x.id === rec.id); if (i >= 0) log.splice(i, 1); store.set('log', log); home(); } };
}

function history() {
  app.innerHTML = `<button class="btn ghost sm" data-go="home">← Home</button><h1>History</h1>
    ${log.slice().reverse().map((s) => `<div class="card"><div class="row between"><b>${esc(s.routineName)}</b><span class="muted small">${esc(new Date(s.date).toLocaleDateString('en-ZA'))}</span></div>
      <button class="btn sm" data-go="summary:${s.id}">View / share</button></div>`).join('') || '<p class="muted">No sessions yet.</p>'}`;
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
      <li class="row between"><span>Beeps</span><input type="checkbox" id="beep" ${settings.beep ? 'checked' : ''} style="width:26px;height:26px"></li>
      <li class="row between"><span>Pose model<br><span class="small muted">Full is more accurate, Lite is faster</span></span>
        <select id="model"><option value="lite" ${settings.model === 'lite' ? 'selected' : ''}>Lite</option><option value="full" ${settings.model === 'full' ? 'selected' : ''}>Full</option></select></li>
      <li class="row between"><span>Camera</span>
        <select id="facing"><option value="user" ${settings.facing === 'user' ? 'selected' : ''}>Front (selfie)</option><option value="environment" ${settings.facing === 'environment' ? 'selected' : ''}>Back</option></select></li>
    </ul></div>
    <button class="btn block" id="export">Export all sessions (JSON)</button>
    <p class="hint">Data is stored only in this browser on this phone. Export it before clearing browser data.</p>`;
  const bind = (id, key, conv) => { document.getElementById(id).onchange = (e) => { settings[key] = conv(e.target.type === 'checkbox' ? e.target.checked : e.target.value); saveSettings(); }; };
  bind('stage', 'pullupStage', Number); bind('rest', 'restSec', (v) => Math.max(0, Number(v) || 0)); bind('voice', 'voice', Boolean); bind('talk', 'talk', String); bind('beep', 'beep', Boolean); bind('model', 'model', String); bind('facing', 'facing', String);
  document.getElementById('export').onclick = () => {
    const blob = new Blob([JSON.stringify({ version: APP_VERSION, exported: new Date().toISOString(), weights, log }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `repcoach-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  };
}

// ---------------- routing ----------------
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  const [view, arg] = b.dataset.go.split(':');
  ({ home, overview, summary, history, settings: settingsView })[view]?.(arg);
});

home();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// warm up the model in the background so the first set starts quickly
setTimeout(() => { getLandmarker().catch(() => {}); }, 1500);
