# Stage 10.0 — BijakLaras baseline

**Result:** 485/485 tests passed across 78/78 files. No application change was needed to establish this baseline. This is host evidence, not a listening test or a signed APK.

## Snapshot and method

- 2027-01-02 UTC · Linux · Node `v26.12.1` · npm `12.2.2` · package `bijak-laras@2.4.0` (not the Android release label).
- Fetched `origin/main` at [`e119e1ddb04b6a071e01c5a49e3854234d24f9f3`](https://github.com/ziyadizuhir-png/BijakLaras/commit/e119e1ddb04b6a071e01c5a49e3854234d24f9f3), the merged [PR #18](https://github.com/ziyadizuhir-png/BijakLaras/pull/18) through Patch 9.8. Created `stage/10.0-baseline` there in a separate clean worktree. No stage documents existed in the tested tree. Git status remained clean after the gates.
- Followed [AGENTS.md](../../AGENTS.md), [AGENT.md](../../AGENT.md), [README](../../README.md) and [project skills](../../.agents/skills/). For reproduction, use a fresh worktree at that SHA and run each row below in order. The Android target writes to `dist` after the web output; retain the web build separately if comparing artifacts.

## Actual local results

All commands exited 0 in an `&&` chain. Durations below are tool-reported, not controlled benchmark samples.

| Command | Observation |
|---|---|
| `npm ci` | 551 packages added; 558 audited; `found 0 vulnerabilities`. npm blocked `esbuild@0.25.12 (postinstall: node install.js)` under its install-script policy. No override. |
| `npm run typecheck` | `tsc --noEmit` passed without diagnostics. |
| `npm test` | Vitest 4.1.12, 485 passed, 0 failed, 78 files, 200.46 s. Node warned that `localStorage` was unavailable without `--localstorage-file`. |
| `npm run build` | Vite 6.4.6, 154 modules, 14.29 s. Entry JS 755.78 kB (233.87 kB gzip). Workbox `generateSW`: 20 entries, 935.96 KiB; service worker generated. |
| `npm run lint` | 0 errors, 10 `react-refresh/only-export-components` warnings in LarasScreen, PeakDipSheet, i18n/index and appStore. |
| `npm run build:android` | Android web assets built in 16.51 s. Entry JS 754.67 kB (233.46 kB gzip). No Gradle, signing or device run. |

Both Vite builds warned about minified chunks above 500 kB. Entry size is not total download, memory or latency. Service-worker generation does not demonstrate offline startup. The web build used `main`, not the independent deployed `pwa` branch.

## Evidence limits

Only BijakLaras gates ran. Upstream tests were read, not executed. No measured dropout rate, CPU or memory profile, true-peak margin, physical SPL, DAC output rate, phone recovery, listener repeatability or preference improvement is claimed. See [source comparison](RESEARCH.md), [proposed gates](ROADMAP.md) and [handoff](CHECKPOINT.md).
