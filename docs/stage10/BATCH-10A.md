# Batch 10A — Verification checkpoint

Base: `6cea7a3d887182157aedeee28038d7e1c12e2947`.

## 10.1 — DSP regression (**PASS — Host Automated**)

This subpatch did not change production DSP, routing or gain.

- **120 marker fixtures + sensitivity/rejection (`src/dsp/__tests__/markerRegression.test.ts`):** All 120 half-gain fixtures across 44.1, 48, 88.2 and 96 kHz passed (max edge error `5.4569682106375694e-12 Hz`, threshold `< 1e-5 Hz`), with identical forward/reverse direction decisions and accepted Q. Explicit 8 kHz sensitivity controls report raw Q, applied Q, and clamping separately (`7600/8400` → `8.258` / `8.3`, `7500/8500` → `6.601` / `6.6`, `7700/8300` → `11.018` / `10.0` clamped). All 10 invalid/rejection controls reject symmetrically in both directions.
- **28 automated cascade controls (`src/dsp/__tests__/cascadeControls.test.ts`):** All 28 pairs (4 rates × 7 ordered pairs: `stack`, `cancel`, `adjacent`, `broadStack`, `narrowStack`, `deepDip`, `mixed`) passed Schur-Cohn pole stability, independent `referenceDb` vs `cascadeMagnitudeDb` parity (max diff `1.91e-12 dB`, threshold `< 1e-9 dB`), preamp ceiling protection, overlap/cancellation classification, manual Layer B `-18 dB` bound rejection, and TXT/Poweramp round-trip parity (max `1.91e-12 dB`, threshold `< 1e-4 dB`).
  - *Observed numerical note (safe, unchanged):* On non-boosting pairs `cancel` (all 4 rates), `adjacent` (48/96 kHz), and `deepDip` (88.2/96 kHz), 1-ULP IEEE-754 Nyquist noise (`~4.8e-16` to `9.6e-16 dB`) conservatively triggers `-0.5 dB` preamp attenuation via `maxPeak <= 0`.
- **Layer 0/A/B separation & edge controls (`src/dsp/__tests__/dspAcceptanceMatrix.test.ts`):** Verified flat/identity (0 bands, 0 dB preamp), exact biquad inverse (`< 1e-11 dB` across 20–20,000 Hz), midband `PK(1000, +4 dB, Q=2)` (relative `1 kHz - 200 Hz` delta cancelled, `fitAutoEQ` passband `<= 5 kHz` spread `< 0.15 dB`, Joint Fit matches `buildIntendedTarget` with `rmseDb < 0.08`, `maxErrorDb < 0.15`, independent `referenceDb` max error `< 0.15 dB`), zero-median `PK(100, +4 dB, Q=2)` full-band inverse (`max - min < 0.15 dB` for both `fitAutoEQ` and Joint Fit), `tasteOnly`/`sweepOnly`/routing snapshot separation (zero duplicate neutral or local rack), adjacent `peakAudit` incremental drop, bandwidth-aware stale detection, `reSeatVerified` invalidation on parameter edits, sparse/truncated coverage (zero extrapolation correction; `low` My Sound confidence outside measured bounds), and wrong-rig fallback (`allocationStrategy !== 'joint'`).
- **96-case hardware-fit double replay (`src/dsp/__tests__/dspAcceptanceMatrix.test.ts`):** Replayed all 96 cases twice with cleared cache. Pass 1 and Pass 2 agreed identically on filters, strategy, and metrics (`<= 1e-6 dB`). Strategies per pass: `40 joint`, `32 hybrid`, `24 adaptive`. Joint Fit independence from Layer 0 verified on `40/40` successful Joint fits (identical `filters` and `preampDb` with empty `layer0Filters` and poisoned `+6 dB` `layer0Filters`). All biquads Schur-Cohn stable, all constraints satisfied, max sampled post-preamp peak `-0.5023 dB` (`<= -0.49 dB`), max TXT/Poweramp export error `3.06e-10 dB` (`< 1e-4 dB`).
- **Checkpoint gate:** `typecheck`, `lint`, and `test` passed (`83` files, `672` tests).

A separate mocked Android bridge regression verifies that a route-only callback neither releases nor re-requests an existing focus grant and does not invoke interruption handlers. This does not prove physical route behavior.

## 10.2 — Focus and interruption

Pending Play is tied to its focus generation. Replacement invalidates an earlier pending start, and a stale sweep grant no longer takes ownership of the rack. Typecheck and the combined focused run passed (29 tests across 5 files). These are host tests, not Android device results.

## 10.3 — Route recovery

A live Android route callback now takes precedence over a delayed initial snapshot. The mocked bridge checks callback ordering. Physical wired, USB, Bluetooth and speaker recovery remain unverified because this host has no Android device tooling. No DAC rate is inferred from the Web Audio context rate.

## 10.4 — Headroom transitions

Branch preamp attenuation is scheduled before coefficient updates that need more reserve; preamp release is delayed across the filter transition. Tests cover fallback and worklet scheduling. This is not a physical clipping or true-peak measurement.

Final local gates passed: typecheck, 624 tests in 81 files, lint (0 errors, 10 existing warnings), web build, Android web asset build and diff whitespace checks. Physical Android checks and GitHub CI remain unverified.

## Open acceptance evidence

- **10.1:** The cascade probes were diagnostic only; the local replay is not a committed automated acceptance gate for every layer/solver invariant.
- **10.2:** Mocked focus and interruption tests are not proof of callback behavior on physical Android.
- **10.3:** Physical route/noisy ordering and explicit recovery remain open. The full synthetic source-rate mismatch, seek, suspend, recreation and 0.01 dB active-graph/preview parity matrix is not established by the route regression.
- **10.4:** The scheduling regressions are not a rendered post-guard comparison against the pinned control. Gain reduction, peak discontinuity and settling remain unverified.
