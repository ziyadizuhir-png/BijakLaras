## Stage 8 — owner review

Stage 7 merged via #16 at 1e0c978e. [Stage 8 report](FINAL_REPORT.md) records local validation. Resolve the current integration SHA and PR state from GitHub. Confirm the main-targeting APK check on that head, preserve the permanent signing configuration and wait for owner approval. Older handoffs below are historical.

## Stage 8 handoff — DeepSeek V4.1 Flash 1214

Resolve the live integration tip with `git ls-remote origin refs/heads/maintenance/harness-v1`; do not branch from the Stage 7 product commit or the old Stage 6 SHA. Verify the Stage 7 PR is squash-merged and read `MASTER.md`, `STATE.json`, `ISSUES.md` and `RESULTS.md` from that integration tree.

Preserve all three Stage 7 fixes (shelf peak search, sweep channel levels, PWA write barrier). Re-run release gates on the verified integration tip: clean dependency install, typecheck, full tests, PWA and Android-target builds; verify CI and try native APK assembly with the existing signing identity if the prerequisites are available. Record blockers and distinguish digital simulation from real-device checks. Keep S6-02/03 compatibility limits and S6-04 development-tool findings visible. Prepare the final production PR into `main` for owner approval; do not merge it. Do not touch beta branches.

---

## Stage 6 checkpoint (regression and stress)

Branch `stage/6-validation` from `maintenance/harness-v1` @ `4cbc5d54`. 75 files / 458
tests pass; typecheck clean; prod dependency audit 0.

Fixed: **S6-01** — `computeFilterChainAutoPreamp` under-read shelf peaks (a low shelf's
full gain is at DC, below the 20 Hz analysis grid; a high-Q shelf peaks between fc and
Nyquist), handing headroom back so 164 of 2592 extreme combinations exceeded 0 dBFS. The
search now also probes both open ends of the digital band and sweeps fc/2..Nyquist for
shelves above the neutral slope. Margin, step and analytic evaluation unchanged; 0 of 2592
now exceed 0 dBFS. Evidenced by `src/dsp/__tests__/stage6_numerical_stress.test.ts`.

Documented, not fixed: S6-02 (residual 0.5 dB margin shortfall for out-of-envelope
shelves), S6-03 (shelf Q allowed up to 10 at import while the consolidator only emits
~0.707 — this is what made S6-01 reachable), S6-04 (2 critical / 5 moderate dev-tooling
dependency findings, no safe in-major fix).

Benchmarks: `node scripts/stage6-benchmark.mjs` (synthetic, no personal data) and
`node scripts/stage6-benchmark-fixture.mjs <out.json>` for `scripts/benchmark-autoeq.mjs`.

Next: **Stage 7 — GPT-6.2 Sol High, independent review.** Do not re-open the Stage 6
fixes without new evidence. Read `harness/ISSUES.md` §Stage 6 before changing the preamp.

---

# Handoff — after Stage 3

Stage 4 (GPT-6.2 Sol, High): read [the DSP queue](STAGE-2-AUDIT.md#stage-4-dsp-queue) and
`ISSUES.md` S3-01/S3-13, then re-verify every DSP claim against the integration head
before patching. Nothing in `/src/dsp/` was modified in Stage 3 except the `source`
argument on `validateLayerBFilterBounds()` (S3-01), so all Stage 2 DSP findings are still
open. Start with the 32 kHz headroom/preamp case, which had numerical evidence. Branch from
`6ed20a6`, not from the Stage 2 head.

Do not re-open S3-02…S3-14 without new evidence; each has a red-first regression test.

## Verified state

- Integration branch: `maintenance/harness-v1`.
- Stage 3 branch: `stage/3-bugs`, 9 commits, squash-merged as PR #9 → integration head
  `6ed20a67099fa0eb9ce775633e5033cb32b42b0c`.
- `npm run typecheck` clean, `npm test` 71 files / 399 tests green, both Vite builds green.
- Product surface touched: `src/db/*`, `src/native/*`, `src/pwa/*`, `src/store/*`,
  `src/audio/playTap.ts`, `src/i18n/{ms,en}.ts`.
- No dependency, workflow, Android project or DSP kernel change.

## For Stage 5 (performance / UX)

The audit's open items are still open: `audioEngine.play()` resolving before the worklet
graph is ready, the 40×40 CSS px sheet close button against the project's 44×44 minimum,
and the 844 kB entry chunk. Each needs a measurement before a patch.

## Historical handoff (Stage 2) follows.

---

# Handoff — after Stage 2

Stage 3 (DeepSeek V4 Pro): branch from the verified remote integration head, read [the prioritized audit queue](STAGE-2-AUDIT.md), and start with the P1 storage/backup cases. Reproduce before patching, especially the shared PWA/native write ordering. Keep DSP changes for Stage 4. The sweep timeout predates all product edits; see RESULTS.md. The historical Stage 1 handoff follows.

## State

- Integration branch: `maintenance/harness-v1`, created from `main` @ `093cb7ad74953b7ef81d0c644a58087a83462baf`.
- Stage 1 branch: `stage/1-baseline`.
- Stage 1 changed documentation only (`harness/`). No product code, no test, no dependency,
  no workflow, no Android or native file was touched.
- Baseline is fully green: see `RESULTS.md`.

## For Stage 2 (GPT-6.2 Sol, High — comprehensive audit and patch queue)

Read in this order: `AGENTS.md`, `AGENT.md`, `README.md`, `.agents/skills/*/SKILL.md`
(especially `dsp-hptf`, `audio-research`, `diagnostics-qa`, `ui-ux`, `android-audio`),
then `src/dsp`, `src/audio`, `src/store/appStore.tsx`, `src/db`, `src/features`.

Ground rules already established:

1. Never weaken a test or change an expected value to make a suite pass.
2. Reproduce before fixing. Record evidence strings, not impressions.
3. Priority order: correctness, stability, audio fidelity, data integrity, UX,
   performance, maintainability.
4. Do not touch the `pwa` or native beta branches.

Open leads from Stage 1 (`ISSUES.md`):

- `I-001` merge restore vs. local monitoring trim — a candidate fix exists in the local
  branch `fix/reliability-093cb7a` (`9c980d9`); it must be re-derived and re-verified on
  the integration branch, not cherry-picked blind.
- `I-002` JM-1 provenance loss during migration — needs a proven reproduction before any
  change; a fix could alter existing My Sound curves, which is a compatibility risk.
- `I-004` no linter — do not add one without owner approval.
- `I-003` bundle size — only with measured start-up evidence in Stage 5.

Suggested audit entry points that Stage 1 did not have budget to prove:

- `src/store/appStore.tsx` (~3k lines): hydration ordering, `flushPendingWrites` races,
  `mirrorDatabaseToNativeStorage` fire-and-forget calls, pessimistic state updates.
- `src/audio/audioEngine.ts`: `AudioContext` lifecycle, worklet URL revocation, node
  disconnect on rapid re-unlock, limiter/clipping behaviour.
- `src/dsp/`: solver termination and NaN guards at the import boundary, filter Q/gain
  clamps, 10-band consolidation invariants, export/preview parity.
- `src/db/backup.ts`, `src/native/storageMirror.ts`: merge/replace semantics, corrupt
  payload rejection, mirror write ordering.
- Accessibility and touch targets in `src/components`, `src/features` at 360×640.

## For Stage 3+ (bug squashing)

- Branch from `maintenance/harness-v1`; one logical patch per commit; regression test
  first where practical.
- Gates for every patch: `npm run typecheck`, `npm test`, and `npm run build` for anything
  that touches bundling, workers or PWA.
- Commit message style used in this repository: `type(scope): lowercase summary` plus a
  body explaining the root cause and the measured before/after. See `git log`.
- Do not claim Android or audio-by-ear validation from this host. It has no JDK, no
  Android SDK and no device.

## Useful commands

```bash
npm ci                    # clean install if node_modules is missing
npm run typecheck         # tsc --noEmit, ~41 s
npm test                  # vitest run, 375 tests, ~3 min
npm run build             # PWA build into dist/
BUILD_TARGET=android npx vite build
node scripts/benchmark-autoeq.mjs <backup.json>
node scripts/benchmark-joint.mjs <backup.json>
```

Benchmark fixtures must contain only FR curves (bundled-rig measurements), never personal
names, notes or session preferences.
## Stage 4 checkpoint

Headroom uses the renderer-clamped Fc; PEQ audit/graph stops at Nyquist, and Wavelet retains its fixed grid with endpoint extension. TXT/Poweramp retain requested Fc; hardware behavior at low rates remains unverified. Live Joint Fit audits now use solver intent while serialization audits still check the realized cascade. The FR parser preserves padded CSV and optional phase columns, rejects missing required fields and processing overflow, and the grid rejects non-finite parameters.

Clean checkout `2d3df48`: npm ci, typecheck, 419 tests in 72 files, and PWA/Android-target Vite builds passed locally (14.89 s / 14.64 s). Production dependency audit: 0; full dependency audit: 5 moderate and 2 critical findings. No dependency versions changed. APK, physical audio and third-party player behavior remain unverified.

Stage 5 (DeepSeek V4 Pro): fetch `origin/maintenance/harness-v1` and verify it includes squash PR #12. Measure worklet readiness, the 44 px touch-target requirement at 360×640 and keyboard focus return, and bundle/launch performance with offline precache parity before changing them. Keep real-device and signed APK validation for later stages; triage unchanged dependency findings separately. Do not revisit resolved Stage 4 audit items without new evidence.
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
Code-split the three bottom sheets into lazy chunks; entry 849.73 -> 755.35 kB (gzip 255.41 -> 233.85 kB), DCL 630.5 -> 591 ms, FCP 758 -> 678 ms, no first-open or first-switch regression. 478/478 tests, typecheck, PWA build, cap:sync, npm audit 0. Offline precache 20 entries incl. all three sheet chunks (verified offline). PR #24 merged at ecdd10b. STOP after Patch 9.5 — no further work. See harness/9.5/MEASUREMENTS-AFTER.md.

## Patch 9.6 — ChatGPT (code quality and regression)
Established the repo's first lint gate: flat `eslint.config.js` (ESLint 10, typescript-eslint 8, react-hooks 7, react-refresh 0.5) with a correctness-only rule set — `rules-of-hooks`, `exhaustive-deps`, `no-unused-vars`, `no-explicit-any` — and `npm run lint`. No stylistic rules were added, so existing formatting and structure are untouched. `no-explicit-any` is off for test files only, because the backup stress tests deliberately construct wrong-typed payloads to prove the parser rejects them.

The audit found one proven async defect. `loadAudioFile` starts `persistReferenceTrack(file, null)` but only attached a rejection handler on the branch that had a decoded buffer; the stale-sequence guard and the no-buffer branch left it unhandled, so a failing native write escaped as an unhandled rejection with no user-visible signal and no diagnostics entry. The handler now attaches immediately and reports through `reportStorageError` on every path. Alongside it: the missing `captureActivePEQ` dependency on the value memo (stable `useCallback(..., [])`, so behaviour-neutral today and correct going forward), the missing `setSaveAsNeutralChoice` dependency in `ConfirmPreviewSheet`, dead `let x = <init>` initializers in `audioEngine.ts` and `consolidator.ts` that every branch overwrites, a `SessionRecord` map type in `IEMScreen`, a dead initializer in `usePwaStatus`, and an unused loop index in the stage6 fixture.

Regression coverage: `src/store/__tests__/referenceTrackPersist.test.ts` drives the no-buffer path with a rejecting native write and asserts the failure reaches `errorMessage`. Verified it fails without the fix and passes with it. Do not delete it as redundant — it is the only test covering that branch.

Validation on a clean `npm ci`: lint 0 errors / 10 `react-refresh/only-export-components` warnings, typecheck pass, 479 tests in 77 files (baseline 478 / 76), audit 0 vulnerabilities, build `index-Dz3GEPWT.js` 755.38 kB (gzip 233.89 kB, unchanged from 9.5), precache 20 entries, cap:sync pass. No UI redesign, schema change, DSP algorithm change or backup format change. Android on-device verification remains BLOCKED — this host has no JDK, Android SDK or device. Do not report APK runtime behaviour as verified.

PR #26 squash-merged into `maintenance/harness-v1` at `f1435e7c85353533fa8212fef159b30c3c81edc1`. PR #18's `build-apk` workflow succeeded at that head. STOP after Patch 9.6.

## Handoff — Patch 9.7 (GPT-6.2 Sol High)
Before starting, fetch `origin/maintenance/harness-v1` and confirm it contains `f1435e7`. Reuse the existing credential store; never request another token and never put one in the remote URL, `curl` argv, shell history or a committed file. Never force-push and never merge into `main` — PR #18 stays owner-gated.

Keep the 9.6 lint gate green: `npm run lint` must stay at 0 errors. The 10 `react-refresh/only-export-components` warnings are accepted debt, not a to-do for a formatting sweep; only restructure a file if a real bug requires it. Do not add stylistic rules or lower the existing ones, and do not widen the test-scope `no-explicit-any` exception beyond `**/__tests__/**` and `**/*.test.*`.

Unverified areas left for 9.7, in priority order. First, the five dead value exports found by the 9.6 scan remain in place — `CIRCULAR_UNVERIFIED_WEIGHT_FACTOR` (`src/dsp/mysound.ts`), `DOUBLE_BOOST_AIR_THRESHOLD_DB` (`src/dsp/layerB.ts`), `SKIPPED_SAVE_WEIGHT` (`src/audio/blindAB.ts`), `deleteSetting` and `listSessionsByIEM` (`src/db/repositories.ts`). They were deliberately kept because removing documented policy constants is a judgement call, not a mechanical cleanup; decide whether they are documentation or rot before touching them. Second, the async audit was grep- and spot-read driven, not exhaustive: worker lifecycles, `AudioWorklet` teardown and the longer playback paths were reviewed but not traced under fault injection. Third, a `manualChunks` vendor split without `lazy()` was never measured and could still shrink the entry without interaction cost.


## Patch 9.7 — independent audit

Astra: fetch `origin/maintenance/harness-v1` and confirm Patch 9.7 is present. Read the 9.7 entries in `ISSUES.md` and `RESULTS.md`. Prioritize physical Android route/focus/USB DAC and external PEQ playback checks; APK CI does not substitute for these. If testing native persistence next, fault-inject overlapping replacement and same-name imports before changing ordering. Leave PR #18 owner-gated; do not merge to `main`. Stop at this checkpoint until the owner resumes.

## Patch 9.8 — final validation

Owner authorized release on green checks. Verify PR #18 and its main build on GitHub before attempting any additional release. Hardware checks remain open. See [final report](FINAL_REPORT.md).
