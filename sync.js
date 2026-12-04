// Sync to a private GitHub repo so Claude can read your training data without copy-pasting.
// Uses a fine-grained personal access token limited to that one repo (Contents: read and write).
// Files written: sessions.json (all sessions + dumbbell weights), days/YYYY-MM-DD.json (watch day data),
// and latest.md (a readable summary of the last 7 days). Pure builders are tested in node.

export const DEFAULT_REPO = 'gmeyer807/repcoach-data';

/** YYYY-MM-DD in local time. */
export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Build the files to upload. `days` = [{ date: 'YYYY-MM-DD', text, data }] newest first (may be empty on the web).
 * `summaries` = [{ date, text }] session summary texts, newest first.
 */
export function buildFiles({ log, weights, days = [], summaries = [], version, nowMs }) {
  const files = {};
  files['sessions.json'] = JSON.stringify({ version, synced: new Date(nowMs).toISOString(), weights, log }, null, 2);
  for (const d of days) files[`days/${d.date}.json`] = JSON.stringify({ date: d.date, synced: new Date(nowMs).toISOString(), text: d.text, data: d.data }, null, 2);
  const weekAgo = nowMs - 7 * 864e5;
  const recent = summaries.filter((s) => Date.parse(s.date) >= weekAgo);
  const md = [`# RepCoach – last 7 days`, ``, `Synced ${new Date(nowMs).toISOString()} (app v${version}).`, ``];
  if (days.length) { md.push('## Watch days', ''); for (const d of days) md.push('```', d.text, '```', ''); }
  md.push('## Sessions', '');
  if (recent.length) for (const s of recent) md.push('```', s.text, '```', ''); else md.push('No sessions in the last 7 days.', '');
  files['latest.md'] = md.join('\n');
  return files;
}

const b64 = (s) => { const bytes = new TextEncoder().encode(s); let bin = ''; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };

/** Upload files to repo (owner/name) with token. Unchanged files are skipped. Returns count written. */
export async function upload(repo, token, files, fetchFn = fetch) {
  const api = `https://api.github.com/repos/${repo}/contents/`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  let written = 0;
  for (const [path, content] of Object.entries(files)) {
    const url = api + path.split('/').map(encodeURIComponent).join('/');
    let sha;
    const head = await fetchFn(url, { headers, cache: 'no-store' });
    if (head.ok) {
      const cur = await head.json(); sha = cur.sha;
      const old = cur.content ? new TextDecoder().decode(Uint8Array.from(atob(cur.content.replace(/\n/g, '')), (c) => c.charCodeAt(0))) : null;
      const strip = (t) => t && t.replace(/"synced": "[^"]*"|Synced [^ ]+/g, '');
      if (old !== null && strip(old) === strip(content)) continue;
    } else if (head.status === 401 || head.status === 403) throw new Error('GitHub refused the key. Check it has Contents: read and write on this repo.');
    else if (head.status !== 404) throw new Error(`GitHub error ${head.status}`);
    const put = await fetchFn(url, { method: 'PUT', headers, body: JSON.stringify({ message: `sync ${path}`, content: b64(content), ...(sha ? { sha } : {}) }) });
    if (!put.ok) {
      if (put.status === 404) throw new Error(`Repo ${repo} not found, or the key has no access to it.`);
      throw new Error(`GitHub error ${put.status} writing ${path}`);
    }
    written++;
  }
  return written;
}

/** Read one file from the repo (raw text), or null when it doesn't exist. */
export async function fetchFile(repo, token, path, fetchFn = fetch) {
  const url = `https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  const r = await fetchFn(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub error ${r.status}`);
  return r.text();
}
