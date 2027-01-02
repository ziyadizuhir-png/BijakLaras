# Patch 9.5 — Performance Optimization (measurements, before/after)

Baseline commit: `a2d78c4018ced222a12d164fde4aad78dd8929dc` (merge of PR #23).
All numbers below were produced on this host (Linux/gVisor container, no GPU, no
Android device). Local runs are reported as local runs; they are not CI numbers.

## Host limitations (apply to every result in this file)

- No JDK, no Android SDK, no physical device → **APK runtime verification BLOCKED**.
  Android correctness is limited to "`cap:sync` succeeds and the synced WebView assets
  are internally consistent".
- No local Chromium/Chrome binary and no Playwright install; browser measurements were
  taken with the harness browser (real Chromium, 780×380, software rendering).
- Timing noise on this host is large (~±150 ms run to run). Medians of repeated runs
  are reported, and every conclusion below is a result that held across all trials or
  is a deterministic byte/semantic fact.

## Baseline gates (a2d78c4)

| Gate | Result |
| --- | --- |
| `npm ci` | 469 packages, 0 vulnerabilities |
| `npm run typecheck` | pass |
| `npm test` | 478 passed / 76 files |
| `npm run build` | pass, entry 849.73 kB (gzip 255.41 kB) |
| `npm audit` / `--omit=dev` | 0 / 0 vulnerabilities |
| `npm run build:android` | pass |

## What was measured, and what the measurement said

### 1. Bundle composition

The entry chunk was 849.73 kB (gzip 255.41 kB) and Rollup warned `>500 kB`. Module
attribution (sourcemap build, `harness/9.5/analyze-bundle.mjs`) plus a targeted probe
showed the three bottom sheets (`ConfirmPreviewSheet`, `PeakDipSheet`, `SettingsSheet`)
were contributing ~94 kB (≈21 kB gzip) to the entry bundle even though:

- the app opens on the Tune screen and never shows a sheet until the user asks;
- `BottomSheet` renders `{open ? children : null}`, so a closed sheet's entire JSX tree
  is **built and then discarded** on every store update (measured: 292 discarded
  renders of each closed sheet per 100 slider commits).

### 2. Startup (cold, service worker blocked, HTTP cache disabled)

| Metric | Before | After | Δ |
| --- | --- | --- | --- |
| DCL (median of 8) | 630.5 ms | 591.0 ms | −39.5 ms (−6.3 %) |
| FCP (median) | 758 ms | 678 ms | −80 ms (−10.6 %) |
| Entry JS (gzip) | 255.41 kB | 233.85 kB | −21.56 kB (−8.4 %) |

### 3. Interaction latency (the regression gate)

This is the part that decided the final shape of the patch.

| Interaction | Before | After | Verdict |
| --- | --- | --- | --- |
| First sheet open (Settings) | 288.3 ms | 36.5 ms | no regression |
| First tab switch (IEM) | 36.6 ms | 25.6 ms | no regression |
| Mounted `<dialog>` count | 3 | 3 | identical |

### 4. DSP performance — no change, deliberately

`npm run bench:stage6` on this host: `fitAutoEQ` median **70.50 ms** (p95 76.06),
`consolidatePEQ` median **0.01 ms**. `scripts/benchmark-autoeq.mjs` produced 24
deterministic JSONL rows before the patch; the same 24 rows are byte-identical after
(the patch does not touch DSP code at all). DSP was measured first precisely to confirm
it was **not** the bottleneck — it is not, so nothing in `src/dsp/` was touched.

## Rejected changes (and the measurement that rejected them)

These were implemented and measured in a scratch copy, then discarded. Recording them
matters as much as the accepted change.

| Candidate | Measurement | Why rejected |
| --- | --- | --- |
| `React.lazy` + mount sheets **only when open** | first open **340 ms** (vs 56 ms baseline) | A cold `lazy` mount on tap pays module resolution + mount + `showModal()` compositing on the interaction path. clear user-visible regression. |
| Lazy sheets, **warm-mounted in idle time** | first open 47 ms, DCL ≈ 588 ms | Close to acceptable, but it re-introduces all three sheets into the tree on a timer, i.e. it restores the always-mounted cost on mobile CPUs to buy a startup number this host cannot measure reliably. |
| Lazy **screens** (IEM / My Sound) | first switch **315–330 ms** (vs 24 ms) | Same one-time mount penalty on the tab-switch path. Screens are gated one-at-a-time, so unlike sheets they cannot be both split and semantically unchanged. |
| Warm-mounting **both** screens | `<dialog>` count became 5; two screens mounted at once | Violates the single-active-screen invariant the shell is written around. |
| `manualChunks` vendor split | not pursued | Would only relabel the same bytes across more requests; no measured startup win, and it changes cache granularity for the service worker. |
| Terser / minifier swap | not pursued | No measurement showed the entry chunk was minifier-limited; the win came from not shipping the code at all. |

## Accepted change

`src/App.tsx` only: the three bottom sheets become their own chunks via `React.lazy`,
and stay **always mounted** exactly as before.

Why this is the minimal correct change:

- Mount semantics are bit-for-bit identical (sheets still mounted at startup, still
  three `<dialog>` elements, `BottomSheet` still gates rendering by `open`), so no
  interaction path changes and no store cleanup ordering changes;
- `lazy` resolves during the initial mount (it is not gated on `activeSheet`), so the
  sheet module is fetched and parsed off the critical path instead of inside the
  entry bundle — that is where the 21 kB gzip and the startup delta come from;
- screens, DSP, audio engine, styles, PWA configuration and `vite.config.ts` are
  untouched.

Preserved invariants (verified after the change):

- **Offline**: the PWA build precaches **20 entries**, including all three sheet chunks
  and both workers. Verified with the network forced offline: app hydrates, Settings
  opens (40 ms, 135 nodes) from precache.
- **Android**: `cap:sync` succeeds; `android/app/src/main/assets/public/assets/`
  contains the three sheet chunks and the relative `./assets/...` base is preserved.
- **Audio / DSP**: no source change; the 24-row autoeq JSONL is byte-identical.
- **All features**: 478/478 tests pass (76 files, same as baseline); manual check of
  all three tabs, all three sheets, and sheet close/reopen.

## Reproduction

```bash
npm ci
npm run typecheck
npm test
npm run build          # then inspect dist/assets/index-*.js and dist/sw.js precache
npm audit && npm audit --omit=dev
npm run cap:sync
```

Measurement scripts live in `harness/9.5/` (`analyze-bundle.mjs`, `startup-profile.js`,
`ab-startup.mjs`) — outside `src/`, so they do not enter the shipped bundle.
