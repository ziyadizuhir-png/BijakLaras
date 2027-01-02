# Batch 10A — Verification checkpoint

Base: `6cea7a3d887182157aedeee28038d7e1c12e2947`.

## 10.1 — DSP regression

This subpatch did not change production DSP, routing or gain.

- `npm test -- markerRegression`: the regression matrix covers 120 synthetic half-gain fixtures across 44.1, 48, 88.2 and 96 kHz. The test compares edge positions against independent response math and requires the same acceptance and accepted Q in either mark direction. It does not require subjective marks to invert the filter exactly.
- The local replay of the [marker and cascade controls](BASELINE.md#marker-and-cascade-extension) reported maximum edge error `5.4569682106375694e-12 Hz`. All 28 cascade probes ran as diagnostics, not pass/fail gates.
- Both replays of the [96-case matrix](BASELINE.md#reproduction-recipe) agreed exactly on reported non-timing values. Actual strategies per pass: 24 adaptive, 40 joint, 32 hybrid.
- `npm run typecheck` passed. Full `npm test`: 605 passed across 79 files, including the new matrix. A focused run covering the matrix, routing, focus, sweep and headroom passed 180 tests across 10 files.

A separate mocked Android bridge regression verifies that a route-only callback neither releases nor re-requests an existing focus grant and does not invoke interruption handlers. Typecheck and 126 focused tests passed after this addition. This does not prove physical route behavior.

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
