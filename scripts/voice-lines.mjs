// Lists every sentence the voice coach can say, for pre-recording. Run: node scripts/voice-lines.mjs > voice-lines.json
// Static lines are pulled from app.js string pools; templated lines are expanded here over exercises/routines.
// Anything missed still works at runtime: the app falls back to the phone's voice for unrecorded sentences.
import fs from 'node:fs';
import * as E from '../engine.js';
import { sentences, keyOf } from '../voice.js';

const out = new Set();
const add = (t) => { for (const s of sentences(t)) if (keyOf(s)) out.add(s); };

// 1) every plain string literal inside coach.vary([...]) pools and coach.say('...') / PRAISE in app.js
const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const lit = /(['"])((?:\\.|(?!\1).)*?)\1/g;
for (const m of app.matchAll(/coach\.vary\(\[([^\]]*)\]/g)) for (const l of m[1].matchAll(lit)) if (!l[2].includes('${')) add(l[2].replace(/\\'/g, "'"));
for (const m of app.matchAll(/coach\.say\((['"])((?:\\.|(?!\1).)*?)\1/g)) add(m[2].replace(/\\'/g, "'"));
for (const m of app.matchAll(/:\s*(['"])((?:\\.|(?!\1).)*?)\1\s*,\s*\{\s*kind/g)) add(m[2].replace(/\\'/g, "'"));
const praise = app.match(/const PRAISE = \[([^\]]*)\]/)[1];
const PRAISE = [...praise.matchAll(lit)].map((l) => l[2].replace(/\\'/g, "'"));
PRAISE.forEach(add);

// 2) counting: words to twenty, digits beyond (that is what num() produces), with rep extras
const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const num = (n) => NUM[n] || String(n);
for (let n = 1; n <= 40; n++) {
  add(`${num(n)}.`);
  add(`${num(n)}, last one.`); add(`${num(n)}, two more.`);
  for (const p of PRAISE) add(`${num(n)}, ${p.toLowerCase().replace('.', '')}.`);
}
for (let s = 10; s <= 180; s += 10) add(`${num(s)}.`);
for (let n = 1; n <= 8; n++) { add(`Set ${num(n)}.`); add(`Set ${num(n)}, same again.`); }

// 3) exercise and routine templates
const exName = (id) => E.EXERCISES[id]?.name || id;
const spoken = (id) => E.SPOKEN[id] || exName(id);
const sayName = (n) => String(n).replace(' / ', ' or ').replace(/\(.*?\)/g, '');
for (const r of Object.values(E.ROUTINES)) {
  const n = sayName(r.name);
  add(`${n} day. Let's get to work.`); add(`Alright, ${n.toLowerCase()} today. Let's go.`); add(`${n}. Ready when you are.`);
}
const faults = new Set(['chin height', 'lowering speed']);
for (const id of Object.keys(E.EXERCISES)) {
  const x = E.EXERCISES[id];
  add(`${spoken(id)}. Let's see your form.`);
  add(`Rest up. ${spoken(id)} next.`); add(`Take a breather. ${spoken(id)} coming up.`); add(`Rest. Then ${spoken(id).toLowerCase()}.`);
  if (x.partialCue) add(x.partialCue);
  for (const c of x.checks || []) { add(c.say || c.cue); faults.add(c.label); }
  for (const t of E.TIPS[id] || []) add(t);
  if (E.FACE[id]) { add(E.FACE[id]); add(`I can't quite see your arms. ${E.FACE[id]}`); add(`I can't quite see your side. ${E.FACE[id]}`); add(`I can't see you yet. ${E.FACE[id]}`); }
}
add("I can't quite see your arms."); add("I can't quite see your side."); add("I can't see you yet. Get your whole body in the frame.");
for (const f of faults) add(`Watch the ${f} next set.`);
add('Full range.'); add('Try to get the full range next time.'); add('Watch your elbows next time.');

process.stdout.write(JSON.stringify([...out].sort((a, b) => keyOf(a).localeCompare(keyOf(b))), null, 1));
console.error(`${out.size} sentences`);
