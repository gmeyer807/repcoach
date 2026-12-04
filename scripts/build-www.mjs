// Copies the web app into www/ for the Android build (Capacitor webDir). Run: npm run build
import fs from 'node:fs';
const FILES = ['index.html', 'styles.css', 'app.js', 'engine.js', 'watch.js', 'sync.js', 'voice.js', 'voice', 'manifest.webmanifest', 'sw.js', 'icons', 'vendor'];
fs.rmSync('www', { recursive: true, force: true });
fs.mkdirSync('www');
for (const f of FILES) fs.cpSync(f, `www/${f}`, { recursive: true });
console.log('www/ ready');
