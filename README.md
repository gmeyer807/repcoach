# RepCoach

Camera rep counter and form coach for my home training plan (Darebee Push, Pull, Legs: Express + extras).
Runs entirely in the phone browser: MediaPipe Pose Landmarker tracks 33 body landmarks, `engine.js`
turns joint angles into rep counts, partial-rep and tempo feedback, and per-exercise form checks, spoken aloud.

**Install:** open the GitHub Pages link in Chrome on Android → menu → *Add to Home screen / Install app*.
First run needs internet to download the pose model (~6 MB); after that it is cached.

## Android app (watch data)
The same web app is wrapped with Capacitor (`android/`) so it can read Galaxy Watch data through Health Connect
(watch → Samsung Health → Health Connect → RepCoach): heart rate, calories and duration for each session, and
runs with distance and pace, plus a daily summary: sleep and stages, resting heart rate, steps, calories, SpO2. The Android app uses native text-to-speech (the WebView has no speechSynthesis).

**Install:** every push builds `RepCoach.apk` (GitHub Actions) and attaches it to the release `android-<branch>`.
Open that release on the phone, download the APK and install it (allow "Install unknown apps" for your browser once).
New builds install over the old one and keep your data (fixed signing key in `android/app/repcoach-debug.keystore`).

**One-time setup:** Samsung Health → Settings → Health Connect → allow sharing (exercise, heart rate, calories, distance).
Then RepCoach → Settings → Watch → Connect.

**Sync to Claude:** Settings → Sync to Claude uploads `sessions.json`, `days/YYYY-MM-DD.json` (watch day data for today and
yesterday) and `latest.md` to a private repo (default `gmeyer807/repcoach-data`) on app open, on resume and after saving.
Needs a fine-grained token with access to only that repo, Contents: read and write.

**Moving from the web version:** web Settings → Export, then app Settings → Import.

Build locally: `npm ci && npm run android`, then open `android/` in Android Studio.

## Coach voice
The coach speaks with **Emma**, a free Kokoro TTS voice (Apache-2.0), pre-recorded sentence by sentence into
`voice/bf_emma/` (Opus clips, ~5 MB). `voice.js` plays the sentences of a line back-to-back on the Web Audio clock,
so multi-sentence lines sound like one take. Unrecorded sentences fall back to the phone's voice.
After changing what the coach says, re-record:
`node scripts/voice-lines.mjs > voice/lines.json && python3 scripts/make-voice.py bf_emma voice/lines.json kokoro-v1.0.onnx voices-v1.0.bin`
(model files: github.com/thewh1teagle/kokoro-onnx releases). `npm test` fails if a listed sentence has no clip.

## Files
- `engine.js` – geometry, `RepCounter`, `HoldTimer`, `FormMonitor`, exercise library, routines, session summary (pure JS, tested in node)
- `app.js` – UI, camera, MediaPipe loop, voice cues, rest timer, local log
- `watch.js` – Health Connect bridge (@capgo/capacitor-health): workout matching, day summary (sleep, resting HR, steps, calories); pure helpers tested in node
- `sync.js` – GitHub sync + reading Claude's daily `coach/YYYY-MM-DD.json` for the Today dashboard
- `sw.js` – offline cache; `vendor/` – `@mediapipe/tasks-vision` 1.2.3 (Apache-2.0)
- `test/` – `npm test`

## Tuning
Each exercise in `EXERCISES` has a metric, start/end thresholds (degrees) and checks. Adjust thresholds there.
Pose source is isolated behind `Pose`, so a mesh model or multi-camera fusion can replace MediaPipe later.

Data stays on the phone (localStorage). Use *Share / copy* after a session to send the summary to Claude.
