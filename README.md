# RepCoach

Camera rep counter and form coach for my home training plan (Darebee Push, Pull, Legs: Express + extras).
Runs entirely in the phone browser: MediaPipe Pose Landmarker tracks 33 body landmarks, `engine.js`
turns joint angles into rep counts, partial-rep and tempo feedback, and per-exercise form checks, spoken aloud.

**Install:** open the GitHub Pages link in Chrome on Android → menu → *Add to Home screen / Install app*.
First run needs internet to download the pose model (~6 MB); after that it is cached.

## Files
- `engine.js` – geometry, `RepCounter`, `HoldTimer`, `FormMonitor`, exercise library, routines, session summary (pure JS, tested in node)
- `app.js` – UI, camera, MediaPipe loop, voice cues, rest timer, local log
- `sw.js` – offline cache; `vendor/` – `@mediapipe/tasks-vision` 1.2.3 (Apache-2.0)
- `test/engine.test.mjs` – `node test/engine.test.mjs`

## Tuning
Each exercise in `EXERCISES` has a metric, start/end thresholds (degrees) and checks. Adjust thresholds there.
Pose source is isolated behind `Pose`, so a mesh model or multi-camera fusion can replace MediaPipe later.

Data stays on the phone (localStorage). Use *Share / copy* after a session to send the summary to Claude.
