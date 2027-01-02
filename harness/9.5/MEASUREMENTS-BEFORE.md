# Patch 9.5 — performance measurement (BEFORE)

Integration tip at measurement time: `a2d78c4018ced222a12d164fde4aad78dd8929dc`
(9.4 PR #23 squash-merged). Host has **no JDK, no Android SDK, no device**; every number
below is host/browser/simulation unless stated. Node 26.12.1, npm 12.2.2, vite 6.4.6.

## Gate baseline (reproduced, matches STATE.json 9.4)

| Gate | Result |
|---|---|
| `npm ci` | 469 packages, 35 s, 0 vulnerabilities |
| `npm run typecheck` | pass, 23 s |
| `npm test` | **478/478 tests in 76 files**, 94 s |
| `npm run build` | pass, 10.6 s |
| `npm run build:android` | pass |
| `npm audit` (full and `--omit=dev`) | **0 vulnerabilities** |
| Precache | 16 entries / 934.15 KiB |

### Build output

```
dist/assets/index-*.js            849.73 kB │ gzip 255.41 kB   <- single entry
dist/assets/index-*.css            47.90 kB │ gzip   8.72 kB
dist/assets/bandCount.worker-*.js  35.85 kB
dist/assets/web-*.js             0.84-8.73 kB (5 capacitor lazy stubs)
dist/assets/workbox-window.*       5.75 kB
```

Rollup warns `>500 kB` on the entry chunk (known as `I-003`).

## Startup (built app, headless Chromium, real navigation timing)

Served with `vite preview --strictPort`; the app's own service worker caches the shell.

| Condition | TTFB | DCL | Load | Requests | Transfer |
|---|---|---|---|---|---|
| Cold-ish (no SW) | 55 ms | **1054 ms** | 1055 ms | 8 | 289.3 kB |
| Warm run 1 (SW) | 60 ms | 364 ms | 364 ms | 6 | 0 |
| Warm run 2 (SW) | 13 ms | 308 ms | 308 ms | 6 | 0 |
| Warm run 3 (SW) | 9 ms | **279 ms** | 279 ms | 6 | 0 |

Entry JS transfer on first visit: **250 kB gzip**. Warm median DCL 308 ms.

## Memory (idle Tune screen)

`usedJSHeapSize` 9.7 MB / total 11.8 MB of a 1027 MB limit. 660 DOM elements.
Three closed `<dialog>` sheets remain mounted, each holding 11 DOM nodes of chrome with
zero content children.

## DSP kernel (synthetic 48 kHz, `scripts/stage6-benchmark.mjs`)

| Benchmark | median | p95 | n |
|---|---|---|---|
| `fitAutoEQ` | 70.52 ms | 115.22 ms | 10 |
| `fitAutoEQ.baselineOnly` | 22.03 ms | 60.99 ms | 10 |
| `consolidatePEQ` | **0.01 ms** | 0.06 ms | 30 |
| `quantizePEQForHardware` | 0.82 ms | 4.34 ms | 30 |
| `cascadeMagnitudeDb` (10 bands) | 0.23 ms | 0.47 ms | 50 |
| `computeFilterChainAutoPreamp` (10 bands) | 1.17 ms | 1.69 ms | 50 |
| `fitResidual` | 1.27 ms | 36.23 ms | 20 |

Interpretation: AutoEQ fit is a one-shot import action (70 ms once), and the per-keystroke
DSP path (`consolidatePEQ` 0.01 ms) is two orders of magnitude below a frame budget.
**DSP is not a per-interaction bottleneck.** No DSP change is justified by this data.

## Main thread / interaction

Real pointer drag across the Bass rail (60 trusted pointermoves at ~60 Hz):
`longtask` observer recorded **0 long tasks, 0 ms total blocking time**.
The drag committed correctly (aria-valuenow moved).

## Unnecessary React renders (instrumented throwaway build, not shipped)

A copy of the tree under `$TMPDIR` counted component entry renders during trusted input.

| Measurement | Result |
|---|---|
| 100 trusted ArrowRight commits on Bass | 292 renders of **LarasScreen**, **ConfirmPreviewSheet**, **PeakDipSheet**, **SettingsSheet** each |
| Per commit | ~2.92 renders per component per keystroke |

Root cause, read from source: `BottomSheet` renders `{open ? children : null}`
(`src/components/BottomSheet.tsx:132`), so a closed sheet's JSX is built and then
**discarded** on every store update. All three sheets plus the non-active tab screen are
mounted unconditionally in `src/App.tsx:59-65` and subscribe to the one large
`AppStoreContext` value (`src/store/appStore.tsx:2893`).

### Cost/benefit (why this is not a P1)

The same 200 synthetic commits cost **12.2 ms wall total (0.061 ms/commit)** in-page, and the
trusted-event path is dominated by harness/CDP round-trip latency, not by React. The waste is
real but sits far inside the 16.7 ms frame budget, which is consistent with the measured
0 long tasks during a drag. React's `useDeferredValue` already keeps the expensive PEQ
consolidation off the drag path.

**Conclusion:** the waste is worth removing because it is near-zero-risk and provably
removes work, but it must not be sold as a felt improvement. The real user-visible cost is
the **single eager 849 kB / 255 kB gzip entry** (I-003), which is 100 % of what a first-time
visitor must download and parse before first paint.
