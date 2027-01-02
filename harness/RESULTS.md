# BijakLaras — Harness Results (Stage 1 baseline)

Host: Linux gvisor container, Node v26.12.1, npm 12.2.2, Chromium (browser-use).
All numbers below were produced on this host. No physical Android device was involved.

## Baseline commit

`093cb7ad74953b7ef81d0c644a58087a83462baf` (main, merge of PR #3 `fix/parser-koma`).

## Static checks

| Step | Command | Result | Time |
| --- | --- | --- | --- |
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | PASS, 0 errors | 41 s |
| Unit/integration tests | `npm test` (`vitest run`) | PASS 66 files / 375 tests, 0 failed, 0 skipped | 181.9 s |
| Production build (PWA) | `npm run build` | PASS `✓ built in 13.55s` | 26 s |
| Production build (Android target) | `BUILD_TARGET=android npx vite build` | PASS, relative `./` base | 17 s |
| Dependency audit (prod) | `npm audit --omit=dev` | 0 vulnerabilities (info/low/moderate/high/critical = 0) | — |
| Patch hygiene | `git diff --check` | clean | — |

The Stage 1 run passed. This does not rule out intermittent baseline failures.

## Stage 2 baseline recheck (`2d262be`, product tree unchanged from `093cb7a`)

- `npm run typecheck` passed (the command chain reached Vitest).
- `npm test`: 374 passed, 1 failed, 65/66 files passed, 287.63 s reported by Vitest. The sweep calibration test in `src/audio/__tests__/sweep_math.test.ts` exceeded 5,000 ms; no numerical assertion failure was reported. The test makes one Vitest assertion per sample (144,000 total) before checking RMS, peak, fades and determinism. The timeout occurred without any product or test changes.
- The chained web and Android-target builds did not run after that failure. The isolated sweep rerun passed 6/6 (calibration 4.221 s). Independent web and Android-target Vite builds both passed (15.38 s and 12.76 s Vite time). Android APK assembly and physical-device checks were not run. Audit workstreams additionally reported 10/10 focused DSP/preview tests and 20/20 focused audio/focus tests; their broader DSP/audio invocation timed out without a verdict.

## Build output (baseline)

```
dist/assets/index-06i9Ezvy.css            46.7 kB
dist/assets/index-ilOnnDeS.js            824.0 kB   (gzip 247 kB)
dist/assets/bandCount.worker-*.js         34.1 kB
dist/assets/smartLoopWorker-*.js           4.3 kB
dist/assets/web-*.js                 0.8–8.5 kB (Capacitor plugin chunks)
dist total                                 1.1 MB
PWA precache: 16 entries / 928.50 KiB
```

Rollup emits the standard `>500 kB chunk` warning for the entry bundle. This is a
warning, not a failure; splitting it is a Stage 5 candidate and must be justified by a
measured start-up improvement.

## Runtime measurements (built PWA served by `vite preview`, Chromium)

Cold navigation to `/BijakLaras/`:

| Metric | Value |
| --- | --- |
| TTFB | 179 ms |
| DOMContentLoaded | 690 ms median (801, 296, 690 ms across 3 runs) |
| load | 690 ms median |
| Requests on first paint | 5 |
| Transferred | 265,519 B |
| Decoded | 976,757 B |
| JS entry | 253 kB transferred / 824 kB decoded |

## DSP benchmark scripts (`scripts/benchmark-*.mjs`)

Input: synthetic two-IEM fixture `qa-synthetic.json` (bundled-rig FR curves only, no
personal data), 48 PPO.

| Script | Scope | Result | Time |
| --- | --- | --- | --- |
| `benchmark-autoeq.mjs` | 2 IEMs x {44.1, 48, 96, 192} kHz, baseline vs refined | PASS: refined RMS never worse than baseline, band count never grows; residual RMS 0.47–8.49 dB by region | 6 s |
| `benchmark-joint.mjs` | 2 IEMs x 4 rates x 8/10 bands, hybrid vs direct | PASS: joint RMS improves 0.231–0.35 vs 0.349 original on the sampled cases | 11 s |
| `benchmark-lbfgsb.mjs` | Python L-BFGS-B refinement | BLOCKED on this host: `numpy`/`scipy` not installed; host-only timing, not a required gate | 7 s (setup) |

`benchmark-lbfgsb.mjs` is an optional research benchmark. It is recorded as BLOCKED
(environment), not as a failing check.

## Repository inventory

| Item | Count |
| --- | --- |
| Tracked files | 267 |
| `src/` files | 172 |
| Source LOC (`src/`, excl. tests) | 29,989 |
| Test LOC (`src/**/__tests__`) | 8,518 |
| Test files | 66 |
| Largest modules | `src/dsp` (25 files), `src/audio` (20), `src/features` (12), `src/components` (11) |
| Android project | 60 files under `android/` |
| Project-local skills | `.agents/skills/{android-audio,audio-research,diagnostics-qa,dsp-hptf,release,ui-ux}` |

## CI workflows

| Workflow | Trigger | Gates |
| --- | --- | --- |
| `deploy.yml` | `workflow_dispatch`, `if: github.ref == 'refs/heads/main'`, checks out **`pwa`** | `npm ci`, `typecheck`, `test`, `build`, upload Pages artifact, `deploy-pages` |
| `android-apk.yml` | see file header | `npm ci`, `typecheck`, `test`, `npm run cap:sync`, disposable signing for PRs, permanent signing on main, `apksigner` verification, artifact upload + publish |

Note for later stages: `deploy.yml` intentionally builds the `pwa` branch, so PWA
deployment is unaffected by `main` (and therefore by the harness branches). The Android
workflow runs the same three gates, so a green `typecheck` + `test` here is a faithful
proxy for both CI jobs, minus the gradle step which cannot run on this host.

## Host limitations (recorded, not fabricated)

- No JDK / Android SDK: `npm run cap:sync` is possible, `gradlew assembleRelease` is not.
- No `gh` CLI: GitHub operations use the REST API with the stored credential.
- No `numpy` / `scipy`: Python L-BFGS-B benchmark cannot run.
- No physical Android device: audio playback, glitch, limiter and loudness observations
  remain unverified on hardware.

## Stage 3 — bug squashing results

Branch `stage/3-bugs`, cut from `maintenance/harness-v1` @ `ed93ee6`; squash-merged as
PR #9 at `6ed20a67099fa0eb9ce775633e5033cb32b42b0c` (28 files, +976/−148).

| Step | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | PASS (run after each fix) |
| Full suite | `npm test` | PASS **71 files / 399 tests** |
| Production build (PWA) | `npm run build` | PASS `✓ built in 13.20s`, precache 16 entries / 930.73 KiB |
| Production build (Android) | `npm run build:android` | PASS `✓ built in 12.94s` |

Baseline for comparison: 66 files / 375 tests. Stage 3 added 5 files / 24 tests, all of
which failed on the integration head before their patch.

New regression files: `src/store/__tests__/pendingWrites.test.ts`,
`src/store/__tests__/playbackFocus.test.ts`, `src/pwa/__tests__/updateFlow.test.ts`,
`src/native/__tests__/referenceTrackWrite.test.ts`, `src/audio/__tests__/playTap.test.ts`.
Extended: `src/db/__tests__/db_and_backup.test.ts` (16 → 19),
`src/native/__tests__/storage_mirror.test.ts` (3 → 6).

Two assertions in the existing migration/import tests changed meaning, deliberately:
`s.startingMode` and the legacy-JSON session now expect `'jm1'` instead of `'ief2025'`,
because that field is the exclusion marker (S3-13). Their curve-shape assertions
(`v1_4slider`, upgraded draft sliders) are unchanged.

## Not verified on this host

- Android APK assembly and `apksigner` verification: no JDK / Android SDK.
- Physical playback, focus handover, headphone unplug and limiter behaviour: no device.
- Real quota/private-mode failures: simulated with injected rejecting writes.
- Real PWA update/reload cycle: the decision function is unit-tested, the browser flow
  is not.
## Stage 4 — DSP checkpoint

Base `b46e2df`. Independent complex-response scan reproduced +7.4 dB after preamp at 32 kHz on the coarse regression grid; fixed scan passes at 32/44.1/48/96 kHz. Typecheck passed; full suite initially hit the known sweep timeout, then passed 405/405 in 72 files (164.69 s) after preserving all sample checks with one matcher per buffer. PWA and Android-target Vite builds passed (13.28 / 12.23 s). No APK or physical playback validation.
### Stage 4 closeout

Clean checkout `2d3df48`: npm ci, typecheck, 419 tests in 72 files, and PWA/Android-target Vite builds passed locally (14.89 s / 14.64 s). Production dependency audit: 0; full dependency audit: 5 moderate and 2 critical findings. No dependency versions changed. APK, physical audio and third-party player behavior remain unverified.
## Stage 5 — performance & accessibility

Branch `stage/5-perf`, cut from `maintenance/harness-v1` @ `dc1a11d`. Two evidence-backed fixes; no dependency or DSP-kernel change.

| Gate | Result |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm test` | PASS **72 files / 420 tests** (+1 regression) |
| `npm run build` (PWA) | PASS, entry 848.56 kB / 254.81 kB gzip, precache 16 / 932.15 KiB |

Fixes:
- `audioEngine.ensureContext()` awaited the in-flight graph init before returning the context (race let a second Play silently no-op on a half-built graph). Red-first.
- Four 40×40 round controls enlarged to the 44px minimum: sheet close, header gear, IEM add + detail chevron.

Not changed (no measured evidence): entry-bundle split (I-003) — deferred to Stage 6 with benchmarks; keyboard focus return — native `<dialog>` restores focus, no defect reproduced.

## Stage 6 — regression, stress and validation

Branch `stage/6-validation`, cut from `maintenance/harness-v1` @ `4cbc5d54`. Stage 6 was
**restarted**, not resumed: recovery found no Stage 6 branch on the remote, and the local
`stage/6-validation` ref carried zero commits (see `harness/stage6/README.md`).

| Gate | Baseline (`4cbc5d5`) | After Stage 6 |
| --- | --- | --- |
| `npm run typecheck` | PASS (41 s) | PASS |
| `npm test` | PASS 72 files / 420 tests (208 s) | PASS 75 files / 458 tests |
| `npm audit --omit=dev` | 0 vulnerabilities | 0 vulnerabilities |
| `npm audit` (full) | 2 critical, 5 moderate | 2 critical, 5 moderate (unchanged) |

New regression suites (38 tests): `src/dsp/__tests__/stage6_numerical_stress.test.ts` (9),
`src/dsp/__tests__/stage6_e2e_workflow.test.ts` (15),
`src/db/__tests__/stage6_backup_stress.test.ts` (14).

### DSP numerical simulations

- Analytic vs impulse-response DFT vs the independent analog-prototype evaluator agree to
  < 0.02 dB across a 324-filter × 4-rate sweep (0 mismatches); every filter strictly stable.
- Auto-preamp containment: 0 of 2592 extreme filter combinations exceed 0 dBFS after the
  preamp (164 did before the S6-01 fix, measured on the untouched tree). No filter becomes non-finite at fc above Nyquist;
  zero/NaN/Infinity gain is treated as unity.

### Stress, backup and workflow

- Backup is a fixed point: export → validate → restore → re-export is equal modulo
  `exportedAt`; restoring twice does not duplicate rows; a rejected payload never mutates
  the destination database; replace discards local-only rows while merge keeps them.
- A backup file is treated as a trust boundary: non-JSON, wrong app, unsupported schema,
  missing arrays, non-finite values, >10 bands, out-of-range gain/Q/fc and non-ascending
  curves are all rejected with the destination untouched. Duplicate ids are upserted
  (last wins), not duplicated.
- End-to-end (CSV text → parse → bundled target → AutoEQ → Layer A/B → consolidate →
  quantize → TXT/Poweramp/Wavelet export) is deterministic across repeats, belongs to the
  band/gain/Q envelope of every hardware preset, and is byte-identical after a
  backup/restore cycle. My Sound refuses cross-rig sessions and falls back to IEF 2025.

### Performance benchmarks (synthetic 48 kHz input, no personal data)

`node scripts/stage6-benchmark.mjs` (medians): `fitAutoEQ` 190 ms, `baselineOnly` 104 ms,
`consolidatePEQ` < 0.1 ms, `quantizePEQForHardware` 0.61 ms, `cascadeMagnitudeDb` 0.21 ms,
`computeFilterChainAutoPreamp` 0.49 ms, `fitResidual` 1.46 ms.
`node scripts/benchmark-autoeq.mjs` over 24 synthetic cases: refinement improved 24/24
(avg RMS 0.741 → 0.737 dB), band counts unchanged (4–6).

### Outstanding dependency findings

Full audit: 2 critical, 5 moderate — all in **dev tooling**, none in production deps: vitest
3.2.7 (tinypool RCE, @vitest/mocker path traversal; fix needs vitest 5.1.2, a major),
vite-plugin-pwa 2.0.0 → workbox-build/glob/minimatch (the suggested fix is a downgrade to
1.1.0, not acceptable), @capacitor/cli 8.7.2 → glob/minimatch. Recorded as S6-04 in
`ISSUES.md`; no dependency version was changed in Stage 6.

## Stage 7 — review and regression results

- Base `3fe308c7d910a5274a8e196df1e2f1f7d78fd2c4`: `npm run typecheck` passed; `npm test` passed 458 tests in 75 files.
- Product checkpoint `53b52eb5ebd802876faa907d23bc3e52888d544a`: `npm run typecheck` passed; `npm test` passed 467 tests in 76 files (+9); `npm run build` passed in 16.16 s, precaching 16 entries / 932.76 KiB. Entry JS: 848.44 kB / 255.00 kB gzip; Vite warned about the >500 kB chunk.
- Reviewed all six product/test files, including the new store test; `git diff --check` passed. These are local gates, not GitHub CI or physical-device results. No signed APK was built in Stage 7.

## Stage 8 — fresh release checks

Linux, Node 24.24.0, npm 11.21.3, JDK 21. Clean install, typecheck and all 467 tests in 76 files passed. Includes 19 database/backup, 14 backup stress, 6 native mirror and 10 release version tests. No personal backup was used.

- Web build passed, 16 precache entries (932.76 KiB).
- Android Vite build and Capacitor sync passed. The Android entry chunk was 847.30 kB (254.60 kB gzip). The >500 kB warning remains. No startup improvement claimed.
- npm audit --omit=dev reported zero findings. Full audit reported 2 critical and 5 moderate in development tooling. Track S6-04 separately and validate upgrades before changing the lockfile.
- S6-03 remains a compatibility decision for imported shelf Q values. Retain old presets. Test imported high-Q shelves and external players separately.

## Patch 9.0 — Astra
467/467, typecheck and PWA build passed. See STAGE-9-RESEARCH.md. Next 9.1. Check PR and squash SHA on origin before continuing. Keep main pending owner approval.

## Patch 9.1 — Astra
After #19, both 32 kHz regression cases failed first. Direct complex scan post-preamp +0.233 → −0.567 and +0.098 → −0.502 dB. 469/469 tests, typecheck, PWA and Android web builds passed. Next 9.2. Check PR and squash SHA on origin before continuing. Keep main pending owner approval.

## Patch 9.2 — Astra
After #20, 471/471, typecheck, PWA, Android web build and cap sync passed. Browser executable missing. Verify final Android run on #18. Next 9.3 persistence recovery, separate scope. Check PR and squash SHA on origin before continuing. Keep main pending owner approval.

## Patch 9.3 — ChatGPT
478/478 tests in 76 files; clean npm ci, typecheck, PWA build and cap sync passed. Bounded retries, missing-row detection, partial batch recovery and atomic rollback; see STAGE-9.3-PERSISTENCE.md. Next 9.4. Check PR and squash SHA on origin before continuing. Keep main pending owner approval.

## Patch 9.4 — ChatGPT
478/478 tests in 76 files; clean npm ci, typecheck, PWA and Android build/cap sync passed. Full and production npm audit both zero. Scoped glob override verified with all 16 precache entries and payload bytes unchanged. See STAGE-9.4-SECURITY.md. Next 9.5 performance. Check PR and squash SHA on origin before continuing. Keep main pending owner approval.

## Patch 9.5 — ChatGPT (performance, FINAL)

- Code-split the three bottom sheets (ConfirmPreview, Peak and Dip, Settings) into lazy chunks, always-mounted. Product change is `src/App.tsx` only (25 lines).
- Before/after (this host, medians, cache disabled / SW blocked): entry 849.73 -> 755.35 kB (gzip 255.41 -> 233.85 kB); DCL 630.5 -> 591 ms; FCP 758 -> 678 ms; first sheet open 288.3 -> 36.5 ms (no regression); first tab switch 36.6 -> 25.6 ms (no regression).
- Gates: 478/478 tests (76 files), typecheck, PWA build (20 precache entries), cap:sync, npm audit 0 (prod and full).
- Offline verified: app hydrates and Settings opens from precache with network forced offline.
- Rejected (measured): gating sheets to mount only when open (~340 ms first open), splitting the two screens (~330 ms first switch).
- PR #24 merged into maintenance/harness-v1 at ecdd10b46a0fcbd241a6b5f194788ededf787943. Final PR #18 (into main) now points at this head.
- STOP after Patch 9.5. Full record: harness/9.5/MEASUREMENTS-AFTER.md.

## Patch 9.6 — ChatGPT (code quality and regression)

- Established the first lint gate for this repo: flat `eslint.config.js` (ESLint 10, typescript-eslint 8, react-hooks 7, react-refresh 0.5) plus `npm run lint`. Rules are correctness-only — `rules-of-hooks`, `exhaustive-deps`, `no-unused-vars`, `no-explicit-any` — with no stylistic rules, so no working code was reformatted. `no-explicit-any` is off for test files only, because the backup stress tests deliberately build wrong-typed payloads to prove the parser rejects them; the exception is documented in the config.
- **Proven async defect fixed.** `loadAudioFile` started `persistReferenceTrack(file, null)` and attached a rejection handler only on the branch that had a decoded buffer. The stale-sequence guard and the no-buffer branch left it unhandled, so a failing native write escaped as an unhandled rejection with no user-visible signal and no diagnostics entry. The handler now attaches immediately and reports through `reportStorageError` on every path.
- Latent hook defects fixed: `captureActivePEQ` added to the value memo deps (it is `useCallback(..., [])`, so behaviour-neutral today and correct going forward) and `setSaveAsNeutralChoice` added to the `ConfirmPreviewSheet` effect deps (a `useState` setter, likewise stable).
- Dead code removed: `let x = <init>` initializers in `audioEngine.ts` (2 sites) and `consolidator.ts` (3 variables) that every branch of an exhaustive if/else overwrites, plus one in `usePwaStatus.ts`; unused loop index in `scripts/stage6-benchmark-fixture.mjs`. `IEMScreen.tsx` now types its sessions map as `SessionRecord[]` instead of `typeof state.sessions`.
- Regression test: `src/store/__tests__/referenceTrackPersist.test.ts` drives the no-buffer path with a rejecting native write and asserts the failure reaches `errorMessage`. Confirmed it fails without the fix and passes with it.
- Validation on a clean `npm ci`: lint 0 errors / 10 `react-refresh/only-export-components` warnings, typecheck pass, **479 tests in 77 files** (baseline 478 / 76), audit 0 vulnerabilities, build `index-Dz3GEPWT.js` 755.38 kB (gzip 233.89 kB — unchanged from 9.5), precache 20 entries, `cap:sync` pass.
- PR #26 squash-merged into `maintenance/harness-v1` at `f1435e7c85353533fa8212fef159b30c3c81edc1`. PR #18's `build-apk` workflow succeeded at that head; PR #18 remains open, clean and owner-gated for `main`.
- Not verified: Android on-device behaviour (no JDK, Android SDK or device on this host).
- STOP after Patch 9.6. Next: Patch 9.7 (GPT-6.2 Sol High).


## Patch 9.7 — independent audit

Baseline: integration `24a96e2`, with Patch 9.6 merge `f1435e7` in its ancestry. Reviewed stage history and targeted DSP/export, audio/playback, persistence and PWA paths. The existing direct complex-response scan independently checks the peak evaluator on the finite Nyquist fixtures, not arbitrary cascades. New decoded-buffer regression: before fix Vitest exited 1 with one unhandled `Disk full` rejection even though both assertions passed; after fix both cases passed without unhandled errors.

Clean `npm ci`, lint (0 errors, 10 existing warnings), typecheck, full Vitest (480/480 in 77 files), `npm audit` (0 reported), PWA build and `cap:sync` passed. Generated service worker contains 20 precache entries including all three lazy sheets. This is manifest verification, not a new browser-offline run.

## Patch 9.8 — final validation

485/485 tests in 78 files. Both audits 0, lint 0 errors and 10 existing warnings. Both builds, cap sync, offline Chromium and four-rate browser IIR checks passed. See [final report](FINAL_REPORT.md).
