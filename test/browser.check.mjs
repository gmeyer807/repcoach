// Headless smoke test: loads the app, starts a session with a fake camera,
// checks the pose model loads and runs frames without errors. Screenshots to /tmp.
// Usage: node test/browser.check.mjs  (server on :8787, models in /tmp/mdl)
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const errors = [];
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, permissions: ['camera'], serviceWorkers: 'block' });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.route('https://storage.googleapis.com/**', (route) => {
  const name = route.request().url().split('/').pop();
  route.fulfill({ status: 200, contentType: 'application/octet-stream', body: fs.readFileSync('/tmp/mdl/' + name) });
});

await page.goto('http://localhost:8787/');
await page.waitForSelector('text=RepCoach');
await page.screenshot({ path: '/tmp/rc-home.png', fullPage: true });

// overview of Push
await page.click('[data-go="overview:push"] >> nth=-1');
await page.waitForSelector('#go');
await page.screenshot({ path: '/tmp/rc-overview.png', fullPage: true });
await page.click('#go');
await page.waitForSelector('#status');
// wait until the model is loaded and frames are processed
await page.waitForFunction(() => {
  const s = document.getElementById('status')?.textContent || '';
  return /Tracking|Step back|Turn so/.test(s) || /failed|blocked/i.test(s);
}, null, { timeout: 60000 });
await page.waitForTimeout(3000);
const status = await page.textContent('#status');
await page.screenshot({ path: '/tmp/rc-workout.png' });

// finish the set -> rest screen
await page.click('#done');
await page.waitForSelector('#clock');
await page.screenshot({ path: '/tmp/rc-rest.png' });
// end session -> summary
page.once('dialog', (d) => d.accept());
await page.click('#quit');
await page.waitForSelector('#sum');
const sum = await page.textContent('#sum');
await page.screenshot({ path: '/tmp/rc-summary.png', fullPage: true });

// manual exercise + settings pages render
await page.click('text=← Home');
await page.click('text=Settings');
await page.waitForSelector('#stage');
await page.click('text=← Home');
await page.click('[data-go="overview:pull"] >> nth=-1');
await page.waitForSelector('#go');

const swOk = 'blocked in test';
console.log(JSON.stringify({ status, summary: sum, serviceWorker: swOk, errors }, null, 2));
await browser.close();
