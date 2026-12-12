# Garmin TCX HeartRate Merger

An **offline-first, zero-trust web application** (and legacy Python CLI) to merge passively recorded Garmin watch heart rate data with cycling-computer activities, aligning timestamps and interpolating missing values using a **Natural Cubic Spline** to export unified `.tcx` and `.gpx` files.

## Architecture & Privacy (Phases 1–3)

- **Offline-First PWA (`vite-plugin-pwa`):** Installable on desktop and mobile; runs completely without an internet connection after the initial load.
- **Zero-Trust Privacy:** Enforces a strict Content Security Policy (`connect-src 'none'`). Neither GPS tracks nor heart rate data ever leave your browser.
- **Web Worker Core Engine (`src/worker/`):**
  - **TCX Validator & Lossless XML Injector:** Parses `TrainingCenterDatabase/v2` across all `Lap` and `Track` hierarchies, injects `<HeartRateBpm>` in XSD-compliant order (after `<Cadence>`, before `<Extensions>`), and updates lap heart rate summaries (`AverageHeartRateBpm` / `MaximumHeartRateBpm`).
  - **O(n) Natural Cubic Spline Solver:** Dependency-free TypeScript implementation using the Thomas algorithm with physiological clamping (`30–230 BPM`) and automatic fallback to linear interpolation for `< 4` anchor points.
  - **TCX & GPX 1.1 Export:** Generates client-side Blobs (`updated_<filename>.tcx` and `updated_<filename>.gpx` with Garmin `TrackPointExtension/v1`).

Example heartrate data collected by the watch over a full day:
![HR passivly collected over full day](./images/daily_hr.png)

Heartrate mapped to the activity data and interpolated using Cubic Spline:
![HR in Activity](./images/hr_in_activity.png)

## Local Development (Web App)

```bash
npm install
npm run dev
```

Build production bundle for GitHub Pages (`/tcx-hr-merger/`):

```bash
npm run build
```

## Obtaining Garmin Watch Heart Rate Data (`dailyheartrate`)

1. Navigate to `https://connect.garmin.com/modern/heart-rate/2025-02-23/0` (replace with your activity date).
2. Open the browser developer console (`F12`), go to the **Network** tab, and reload the page.
3. Filter for `dailyheartrate`, select the request, and copy the response JSON (either the full object or the `heartRateValues` array).
4. Paste it directly into the **DevTools Paste** tab in the web app (or save it as `hr.json`).

## Legacy Python CLI (`legacy-python/`)

The original Python scripts remain preserved under `legacy-python/`:

```bash
cd legacy-python
python mergeHR2tcx.py activity_18356238873.tcx hr.json updated_activity_18356238873.tcx
```

Check out a quick run-down of the original workflow in this video: [YT: Merging passive Garmin HR data with tcx activity using Python](https://youtu.be/_WuE4nTh9CE)

## Acknowledgements

Thanks to [coreysiegel](https://github.com/coreysiegel/tcx-gpx-csv) for the original TCX to CSV conversion reference used in the legacy Python CLI.
