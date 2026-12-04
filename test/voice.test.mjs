// Run: node test/voice.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { keyOf, sentences } from '../voice.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

test('sentence split and keys', () => {
  assert.deepEqual(sentences('Good set. Watch the swinging next set.'), ['Good set.', 'Watch the swinging next set.']);
  assert.equal(keyOf("Five, that's it."), "five that's it");
  assert.equal(keyOf('Rest. Then chest press.'), 'rest then chest press');
  assert.equal(keyOf('Legs & core day.'), 'legs core day');
});

test('Emma covers every listed coach sentence', () => {
  const p = new URL('../voice/bf_emma/manifest.json', import.meta.url);
  if (!fs.existsSync(p)) { console.log('     (no recorded voice yet, skipped)'); return; }
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  const lines = JSON.parse(fs.readFileSync(new URL('../voice/lines.json', import.meta.url), 'utf8'));
  const missing = lines.filter((l) => !m.clips[keyOf(l)]);
  assert.deepEqual(missing, []);
  for (const f of Object.values(m.clips)) assert.ok(fs.existsSync(new URL(`../voice/bf_emma/${f}`, import.meta.url)), f);
});

console.log(`\n${passed} passed`);
