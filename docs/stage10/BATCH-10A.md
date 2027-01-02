# Batch 10A — Verification checkpoint

Base: `6cea7a3d887182157aedeee28038d7e1c12e2947`.

## Acceptance gate summary

| Gate | Host / Software | Physical Android |
| --- | --- | --- |
| **10.1 — DSP regression & 96-case matrix** | **PASS (Host Automated)** | N/A (pure math/DSP) |
| **10.2 — Audio focus & diagnostics** | **PASS (Host Automated)** | **PHYSICAL VALIDATION PENDING** |
| **10.3 — Sample rate, recovery & route ordering** | **PASS (Host Automated)** | **PHYSICAL VALIDATION PENDING** |
| **10.4 — Headroom, transitions & worklet seq** | **PASS (Host Automated, sample-domain)** | **PHYSICAL VALIDATION PENDING** (no true-peak / SPL claim) |
| **Android CI (`build-apk`)** | Verified on PR #31 HEAD after push | Install/device smoke pending |

## 10.1 — DSP regression (**PASS — Host Automated**)

This subpatch did not change production DSP, routing or gain.

- **120 marker fixtures + sensitivity/rejection (`src/dsp/__tests__/markerRegression.test.ts`):** All 120 half-gain fixtures across 44.1, 48, 88.2 and 96 kHz passed (max edge error `5.4569682106375694e-12 Hz`, threshold `< 1e-5 Hz`), with identical forward/reverse direction decisions and accepted Q. Explicit 8 kHz sensitivity controls report raw Q, applied Q, and clamping separately (`7600/8400` → `8.258` / `8.3`, `7500/8500` → `6.601` / `6.6`, `7700/8300` → `11.018` / `10.0` clamped). All 10 invalid/rejection controls reject symmetrically in both directions.
- **28 automated cascade controls (`src/dsp/__tests__/cascadeControls.test.ts`):** All 28 pairs (4 rates × 7 ordered pairs: `stack`, `cancel`, `adjacent`, `broadStack`, `narrowStack`, `deepDip`, `mixed`) passed Schur-Cohn pole stability, independent `referenceDb` vs `cascadeMagnitudeDb` parity (max diff `1.91e-12 dB`, threshold `< 1e-9 dB`), preamp ceiling protection, overlap/cancellation classification, manual Layer B `-18 dB` bound rejection, and TXT/Poweramp round-trip parity (max `1.91e-12 dB`, threshold `< 1e-4 dB`).
  - *Observed numerical note (safe, unchanged):* On non-boosting pairs `cancel` (all 4 rates), `adjacent` (48/96 kHz), and `deepDip` (88.2/96 kHz), 1-ULP IEEE-754 Nyquist noise (`~4.8e-16` to `9.6e-16 dB`) conservatively triggers `-0.5 dB` preamp attenuation via `maxPeak <= 0`.
- **Layer 0/A/B separation & edge controls (`src/dsp/__tests__/dspAcceptanceMatrix.test.ts`):** Verified flat/identity (0 bands, 0 dB preamp), exact biquad inverse (`< 1e-11 dB` across 20–20,000 Hz), midband `PK(1000, +4 dB, Q=2)` (relative `1 kHz - 200 Hz` delta cancelled, `fitAutoEQ` passband `<= 5 kHz` spread `< 0.15 dB`, Joint Fit matches `buildIntendedTarget` with `rmseDb < 0.08`, `maxErrorDb < 0.15`, independent `referenceDb` max error `< 0.15 dB`), zero-median `PK(100, +4 dB, Q=2)` full-band inverse (`max - min < 0.15 dB` for both `fitAutoEQ` and Joint Fit), `tasteOnly`/`sweepOnly`/routing snapshot separation (zero duplicate neutral or local rack), adjacent `peakAudit` incremental drop, bandwidth-aware stale detection, `reSeatVerified` invalidation on parameter edits, sparse/truncated coverage (zero extrapolation correction; `low` My Sound confidence outside measured bounds), and wrong-rig fallback (`allocationStrategy !== 'joint'`).
- **96-case hardware-fit double replay (`src/dsp/__tests__/dspAcceptanceMatrix.test.ts`):** Replayed all 96 cases twice with cleared cache. Pass 1 and Pass 2 agreed identically on filters, strategy, and metrics (`<= 1e-6 dB`). Strategies per pass: `40 joint`, `32 hybrid`, `24 adaptive`. Joint Fit independence from Layer 0 verified on `40/40` successful Joint fits (identical `filters` and `preampDb` with empty `layer0Filters` and poisoned `+6 dB` `layer0Filters`). All biquads Schur-Cohn stable, all constraints satisfied, max sampled post-preamp peak `-0.5023 dB` (`<= -0.49 dB`), max TXT/Poweramp export error `3.06e-10 dB` (`< 1e-4 dB`).
- **Checkpoint gate:** `typecheck`, `lint`, and `test` passed (`83` files, `672` tests).

A separate mocked Android bridge regression verifies that a route-only callback neither releases nor re-requests an existing focus grant and does not invoke interruption handlers. This does not prove physical route behavior.

## 10.2 — Focus and interruption (**PASS — Host Automated** / **PHYSICAL VALIDATION PENDING**)

- **Fixes applied:**
  - `src/native/audioGuard.ts`: when a late `granted === true` arrives after `abandonNativeAudioFocus()` with `active === null`, release the orphaned native grant via `AudioGuard.abandonAudioFocus()` (never abandoning when a newer `active.id !== id` owns focus).
  - `src/store/appStore.tsx`: track `pendingPlaySeqRef.current = focusSeq` inside `ensureMusicPlaying()` so a user `togglePlayPause()` cancels an in-flight `externalPlayRequest`; clear `pendingPlaySeqRef.current = null` wherever `playbackFocusSeqRef.current++` invalidates a pending request (`handleInterruption`, `stopSweep`, `pauseMusic`, `setActiveSheet`, `selectIem`, `loadAudioFile`, `startSweep`, `applyBackupRestore`, `resetAllAppData`).
- **Automated host regressions (`84` files, `690` tests passed; `typecheck` & `lint` 0 errors):**
  - `src/native/__tests__/focus.test.ts` (21 tests): 3 overlapping requests share 1 native call, reordered late grants preserve req 2 without re-abandoning, orphaned late grant (`active === null`) releases native focus, denial clears `active` and increments `requestId`, duplicate/reordered `audioFocusLost` + `audioBecomingNoisy` handled once.
  - `src/store/__tests__/appStoreAudioFocus.test.ts` (16 tests): `externalPlayRequest` cancelled by `togglePlayPause()` (reproduced hang before fix), delayed grants after pause/denial/permanent loss/transient loss/unplug start zero playback, sweep denial/delayed grant starts zero tone and engages zero lock, duplicate/reordered interruptions stop once with zero auto-resume and single explicit recovery.
  - `src/diagnostics/__tests__/log.test.ts` (4 tests) & `src/diagnostics/__tests__/diagnosticPanel.test.ts` (1 test): bounded `<= 180` events, storage-failure resilience, zero PII, user-initiated export only (never on mount/open).
- **Physical Android status — PHYSICAL VALIDATION PENDING:** ADB is installed (`/opt/android-sdk/platform-tools/adb`), `adb devices -l` reports `0` attached devices. Reproducible ADB test procedure:
  1. `adb devices -l`
  2. `adb install -r <signed-release.apk>`
  3. `adb logcat -c && adb logcat -s AudioGuard:D chromium:I`
  4. Test wired, USB DAC, Bluetooth, and speaker plug/unplug during music and Peak & Dip sweep; verify route-only callback keeps focus vs unplug (`ACTION_AUDIO_BECOMING_NOISY`) stops playback & sweep.
  5. Trigger incoming call / competing media focus loss (transient & permanent); verify zero auto-resume and single explicit Play recovery.
  6. Export diagnostics via **Settings → Diagnostics → Export log** (no song/profile PII) and retrieve via `adb pull /sdcard/Download/BijakLaras/`.

## 10.3 — Sample rate, recovery and route ordering (**PASS — Host Automated** / **PHYSICAL VALIDATION PENDING**)

- **Fixes applied (`src/audio/audioEngine.ts`):**
  - Added `lastConsolidationRate` tracking so sample-rate changes invalidate the consolidation cache even when `preview10Band === false`.
  - Added `teardownGraphForRecreation()` (snapshots `playOffsetSec` before stopping, disposes racks, revokes `workletBlobUrl`, resets cached consolidation and node refs, does **not** increment `playRequest`) and reused it from `dispose()`.
  - Updated `ensureContext()` to resume both `'suspended'` and `'interrupted'`, tear down and recreate on `'closed'` (guarded with `this.ctx === ctx`), and clean up partial state if `initializeGraph()` throws.
  - Preserved `decoded.sampleRate || ctx.sampleRate` in `loadAudioFile()` metadata when decoder output rate differs from context rate.
- **Multi-rate active two-rack vs preview parity (`src/audio/__tests__/sampleRateRecovery.test.ts`, 17 tests; threshold `< 0.01 dB`):**
  - `44,100 Hz`: two-rack full max `4.84e-7 dB` (worklet) / `3.10e-7 dB` (fallback); max across full + `standard10` / `protocolMicro8` / `tws5pk`: `4.84e-7 dB` (worklet) / `4.32e-7 dB` (fallback); Branch A vs `standard10` diff `0.00527 dB`; TXT/Poweramp `6.12e-12 dB`.
  - `48,000 Hz`: two-rack full max `5.86e-7 dB` (worklet) / `2.40e-7 dB` (fallback); max across all: `6.05e-7 dB` (worklet) / `4.98e-7 dB` (fallback); Branch A vs `standard10` diff `0.00527 dB`; TXT/Poweramp `9.17e-12 dB`.
  - `88,200 Hz`: two-rack full max `4.94e-7 dB` (worklet) / `3.62e-7 dB` (fallback); max across all: `5.57e-7 dB` (worklet) / `3.62e-7 dB` (fallback); Branch A vs `standard10` diff `0.00527 dB`; TXT/Poweramp `4.17e-11 dB`.
  - `96,000 Hz`: two-rack full max `4.07e-7 dB` (worklet) / `3.00e-7 dB` (fallback); max across all: `5.43e-7 dB` (worklet) / `5.55e-7 dB` (fallback); Branch A vs `standard10` diff `0.00527 dB`; TXT/Poweramp `1.54e-10 dB`.
  - Probe centres `>= rate / 2` reject explicitly. `captureActivePEQ()` and `captureMusicPath()` verified without inferring physical DAC sample rate from Web Audio context rate.
- **Mismatched rates, seek, context lifecycle & explicit recovery:**
  - Verified all 6 `(sourceRate, contextRate)` pairs `(44.1/48, 44.1/96, 48/44.1, 96/44.1, 96/48, 48/88.2 kHz)` keep metadata/loop/spectrum on `sourceRate` and EQ/status on `contextRate`.
  - Verified clamped `seek()` (NaN ignored, MediaSession updated), `'suspended'` and `'interrupted'` resume, `'closed'` recreation (`48 kHz -> closed -> 96 kHz` revoking blob URL, recomputing consolidation, preserving offset), partial-init cleanup on throw, and single-tap explicit Play recovery after `unplug-speaker`, `permanent-loss`, `transient-loss`, and `unknown-route` (zero auto-resume).
- **Physical Android status — PHYSICAL VALIDATION PENDING:** Live Android route callback ordering is covered by mocked bridge tests. Physical wired, USB DAC, Bluetooth, and speaker recovery remain unverified on hardware (0 ADB devices attached). No physical DAC sample rate is inferred from Web Audio.

## 10.4 — Headroom transitions (**PASS — Host Automated, sample-domain** / **PHYSICAL VALIDATION PENDING**)

- **Fixes applied:**
  - `src/audio/rbjEqWorklet.ts`: added monotonic `this.lastSeq = -1` tracking in `BijakLarasRbjEqProcessor` to reject stale/out-of-order `setCoeffs` messages (`msg.seq <= this.lastSeq`).
  - `src/audio/audioEngine.ts`: `createWorkletRack()` attaches monotonic `seq: ++updateSeq` to every posted `setCoeffs` message.
- **Rendered sample-domain comparison vs pinned `6cea7a3` baseline (`src/audio/__tests__/headroomRendered.test.ts`, 15 tests):**
  - Production protection parameters verified unchanged: limiter `-0.5 dB` threshold, `0` knee, `20:1` ratio, `2 ms` attack, `60 ms` release; WaveShaper `4096`-point curve, `oversample = 'none'`; sweep ceiling `-3.0 dBFS`.
  - Measured `stackedBoost` (`flat -> +12 dB`, `2x PK 1 kHz +6 dB`, preamp `-12.5 dB`, `0.85`-peak multi-tone):
    - `44.1 kHz` worklet: current peak `0.8500`, GR `0.00 dB`, disc `0.1462`, settle `31.25 ms` vs baseline peak `0.9441`, GR `-1.55 dB`, disc `0.2013`, settle `128.68 ms`.
    - `44.1 kHz` fallback: current peak `0.8500`, GR `0.00 dB`, disc `0.1462`, settle `12.22 ms` vs baseline peak `0.9441`, GR `-1.45 dB`, disc `0.2014`, settle `128.68 ms`.
    - `48 kHz` worklet: current peak `0.8500`, GR `0.00 dB`, disc `0.1327`, settle `29.98 ms` vs baseline peak `0.9441`, GR `-1.55 dB`, disc `0.1882`, settle `127.12 ms`.
    - `48 kHz` fallback: current peak `0.8500`, GR `0.00 dB`, disc `0.1327`, settle `10.65 ms` vs baseline peak `0.9441`, GR `-1.45 dB`, disc `0.1859`, settle `127.12 ms`.
    - `96 kHz` worklet: current peak `0.8500`, GR `0.00 dB`, disc `0.0672`, settle `29.99 ms` vs baseline peak `0.9441`, GR `-1.54 dB`, disc `0.0944`, settle `127.12 ms`.
    - `96 kHz` fallback: current peak `0.8500`, GR `0.00 dB`, disc `0.0672`, settle `10.65 ms` vs baseline peak `0.9441`, GR `-1.45 dB`, disc `0.0933`, settle `127.12 ms`.
  - Measured `tunedToRaw` (`48 kHz`): worklet current peak `0.8500`, GR `0.00 dB`, disc `0.1313`, settle `125.79 ms` vs baseline peak `0.8769`, GR `0.00 dB`, disc `0.1323`, settle `98.46 ms`; fallback current peak `0.8500`, GR `0.00 dB`, disc `0.1313`, settle `125.79 ms` vs baseline peak `0.9441`, GR `0.00 dB`, disc `0.1443`, settle `98.46 ms`.
  - Rapid edits/reversals & mid-fade switches (`44.1 / 48 / 96 kHz`, worklet & fallback): all finite, post-guard peak `0.8500 <= CEILING_LINEAR + 1e-5`, GR `0.00 dB`, discontinuity strictly below baseline (`0.1327` vs `0.1522–0.1706` at `48 kHz`).
  - Stale `seq: 1` after `seq: 2` explicitly rejected by `BijakLarasRbjEqProcessor` (output stays boosted `> 1.9x` at 1 kHz).
  - Sweep path (`+12 dB` offset on `-28 dBFS` tone): post-guard peak `0.2229 <= SWEEP_CEILING_LINEAR + 1e-5` (`0.7079`), GR `0.00 dB`; `visibilitychange` (`hidden = true`) and `pagehide` stop `BijakLarasSweepGenerator` (`0` active sources).
  - *Caveat:* Sample-domain rendered evidence only; no inter-sample true-peak or physical SPL validation is claimed.

## Open acceptance evidence (physical hardware only)

All automated host/software acceptance gates for **10.1–10.4** are complete and passing. Remaining open items require a physical Android device (ADB installed at `/opt/android-sdk/platform-tools/adb`, `0` devices attached):

- **10.2:** Real Android `AudioManager` focus callbacks, incoming calls / competing media focus loss, `ACTION_AUDIO_BECOMING_NOISY`, and user-initiated diagnostic export via the ADB procedure in section 10.2.
- **10.3:** Physical wired, USB DAC, Bluetooth, and speaker route transitions and explicit single-tap recovery on target hardware (Samsung Galaxy S24 Ultra, FiiO JM21, Bluetooth IEMs, USB DACs).
- **10.4:** Physical analog clipping / inter-sample true-peak / SPL checks on hardware output chains (cannot be inferred from sample-domain software renders).
