# Stage 6 — Regression and Stress Testing

Branch `stage/6-validation`, cut from `maintenance/harness-v1` @ `4cbc5d5409826b614359cb51698e867f0f0a1775`.
Stage 6 was **restarted**, not resumed: recovery found no Stage 6 branch on the remote
and the local `stage/6-validation` ref carried zero commits.

## Gates

| Gate | Baseline `4cbc5d5` | This branch |
| --- | --- | --- |
| `npm run typecheck` | PASS | PASS |
| `npm test` | 72 files / 420 tests | **75 files / 458 tests** |
| `npm run build` (PWA) | PASS | PASS (precache 16 / 932.76 KiB) |
| `npm audit --omit=dev` | 0 | 0 |
| `npm audit` | 2 critical, 5 moderate | unchanged |

## Fix — S6-01: auto-preamp under-read shelf peaks

`computeFilterChainAutoPreamp` evaluated only the 20 Hz–20 kHz analysis grid plus each
band's exact centre. Both shelf geometries defeat that:

- a **low shelf at 20 Hz** reaches its full gain at DC, below the grid: `LSC fc=20 gain=12`
  reads 12.0 dB at 1 Hz but 6.0 dB at fc → preamp −6.5 dB, true post-preamp peak **+4.60 dB**;
- a **high-Q shelf near Nyquist** peaks between fc and Nyquist: `HSC fc=16000 gain=6 q=18`
  at 44.1 kHz reads 25.1 dB but returned −18 dB → post-preamp peak **+1.12 dB**.

Before: 164 of 2592 extreme combinations exceeded 0 dBFS after the preamp. This was latent
on the shipped path (the consolidator pins shelf Q to the RBJ neutral slope) and reachable
through **imported presets**.

The search now also probes both open ends of the digital band (1–15 Hz and 0.9–0.999·Nyquist)
and, for shelves above the neutral slope, sweeps fc/2..Nyquist. The probes can only raise
the detected peak, so the fix cannot return margin; margin, step rounding and the analytic
evaluation are unchanged. After: **0 of 2592** exceed 0 dBFS. No measurable suite cost
(consolidator suite: 1.29 s before and after).

## New regression tests (38)

| File | Tests | Covers |
| --- | --- | --- |
| `src/dsp/__tests__/stage6_numerical_stress.test.ts` | 9 | analytic vs impulse-response DFT vs analog reference; stability; headroom containment; step flooring |
| `src/dsp/__tests__/stage6_e2e_workflow.test.ts` | 15 | CSV → parse → target → AutoEQ → Layer A/B → consolidate → quantize → TXT/Poweramp/Wavelet; determinism; My Sound |
| `src/db/__tests__/stage6_backup_stress.test.ts` | 14 | round-trip fixed point; hostile-input trust boundary; restore atomicity; merge/replace; PEQ determinism |

## Documented, not fixed

- **S6-02** — residual 0.5 dB margin shortfall for out-of-envelope shelves (absolute
  clipping is prevented; the shipped path never produces these filters).
- **S6-03** — shelf Q is allowed up to 10 at import while the consolidator only emits
  ~0.707; this is what made S6-01 reachable.
- **S6-04** — 2 critical / 5 moderate dependency findings, all in dev tooling (vitest 3.2.7
  needs a major to 5.x; vite-plugin-pwa's suggested fix is a downgrade to 1.1.0). Production
  dependencies: 0 vulnerabilities. No dependency version changed.

## Benchmarks (synthetic input, no personal data)

`node scripts/stage6-benchmark.mjs` — medians at 48 kHz: `fitAutoEQ` 190 ms,
`baselineOnly` 104 ms, `consolidatePEQ` < 0.1 ms, `quantizePEQForHardware` 0.61 ms,
`cascadeMagnitudeDb` 0.21 ms, `computeFilterChainAutoPreamp` 0.49 ms, `fitResidual` 1.46 ms.
`scripts/benchmark-autoeq.mjs` over 24 synthetic cases: refinement improved 24/24
(avg RMS 0.741 → 0.737 dB), band counts unchanged.

## Not verified on this host

Android APK assembly, physical playback/limiter behaviour, real PWA update cycle — no
JDK/Android SDK/device, same as prior stages.
