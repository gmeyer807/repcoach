// Run: node test/sync.test.mjs
import assert from 'node:assert/strict';
import { buildFiles, upload, localDate } from '../sync.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

const now = Date.parse('2026-12-04T18:00:00Z');
const base = { log: [{ id: 'a', date: '2026-12-04T10:00:00Z', sets: [] }], weights: { row: 7.5 }, version: '0.7.0', nowMs: now };

await test('builds sessions, day files and a readable summary', () => {
  const f = buildFiles({ ...base, days: [{ date: '2026-12-04', text: 'Watch day – Fri', data: { steps: 9000 } }],
    summaries: [{ date: '2026-12-04T10:00:00Z', text: 'RepCoach – Run' }, { date: '2026-11-01T10:00:00Z', text: 'old one' }] });
  assert.deepEqual(Object.keys(f).sort(), ['days/2026-12-04.json', 'latest.md', 'sessions.json']);
  assert.equal(JSON.parse(f['sessions.json']).weights.row, 7.5);
  assert.equal(JSON.parse(f['days/2026-12-04.json']).data.steps, 9000);
  assert.match(f['latest.md'], /Watch day – Fri/);
  assert.match(f['latest.md'], /RepCoach – Run/);
  assert.doesNotMatch(f['latest.md'], /old one/);
});

await test('local date string', () => { assert.match(localDate(now), /^2026-12-0[45]$/); });

// mock GitHub contents API
function mockGitHub(existing = {}, status = 200) {
  const store = { ...existing }; const calls = [];
  const fetchFn = async (url, opts = {}) => {
    const path = decodeURIComponent(url.split('/contents/')[1]);
    calls.push([opts.method || 'GET', path]);
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    if ((opts.method || 'GET') === 'GET') {
      if (!(path in store)) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ sha: 'sha-' + path, content: Buffer.from(store[path]).toString('base64') }) };
    }
    const body = JSON.parse(opts.body);
    if (path in store) assert.equal(body.sha, 'sha-' + path);
    store[path] = Buffer.from(body.content, 'base64').toString('utf8');
    return { ok: true, status: 201, json: async () => ({}) };
  };
  return { fetchFn, store, calls };
}

await test('uploads new files and skips unchanged ones (ignoring the sync time)', async () => {
  const f1 = buildFiles({ ...base });
  const gh = mockGitHub();
  assert.equal(await upload('me/data', 't', f1, gh.fetchFn), 2);
  const f2 = buildFiles({ ...base, nowMs: now + 3600000 });
  assert.equal(await upload('me/data', 't', f2, gh.fetchFn), 0);
  const f3 = buildFiles({ ...base, weights: { row: 10 }, nowMs: now + 7200000 });
  assert.equal(await upload('me/data', 't', f3, gh.fetchFn), 1);
  assert.equal(JSON.parse(gh.store['sessions.json']).weights.row, 10);
});

await test('unicode survives the round trip', async () => {
  const gh = mockGitHub();
  await upload('me/data', 't', { 'latest.md': 'Watch day – Fri · 6:20/km ✓' }, gh.fetchFn);
  assert.equal(gh.store['latest.md'], 'Watch day – Fri · 6:20/km ✓');
});

await test('clear error for a bad key', async () => {
  await assert.rejects(upload('me/data', 't', { 'a.json': '{}' }, mockGitHub({}, 401).fetchFn), /refused the key/);
});

console.log(`\n${passed} passed`);
