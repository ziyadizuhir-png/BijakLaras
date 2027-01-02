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

In the initial baseline only BijakLaras code ran. The later extension separately ran the eqbyear JS suite. No measured dropout rate, CPU or memory profile, true-peak margin, physical SPL, DAC output rate, phone recovery, listener repeatability or preference improvement is claimed. See [source comparison](RESEARCH.md), [proposed gates](ROADMAP.md) and [handoff](CHECKPOINT.md).
## Supplement: paired hardware-fit experiment

**Finding: keep both paths.** 96 full-mode consolidations ran twice, with identical recorded non-timing metrics. Joint requested beat engine matching on weighted error in 21 of 48 pairs, lost 19, tied 8 (tolerance 1e-8 dB). All eight ties were adaptive fallbacks on the five-slot A fixture. Comparing only built-in scores would mix references; [the product audit](../../src/dsp/peqAudit.ts#L16) intentionally changes reference when the strategy changes.

**Scope.** Same host, `e7637aae9767dc366ba6be2f6cb95e98b8cc4547` on PR #30; changes from the base above were documents only. Standalone Node probe outside the repository imported unmodified TypeScript. The targeted Vitest rerun passed 48/48 in eight suites: DSP `fitMatrix`, `joint`, `jointFeasibility`, `exportAccuracy`, `consolidator_formatter`; audio `jointRouting`, `blind_loudness_scope`, `sweep_generator`. These are a subset, not additional baseline tests. No competing app was benchmarked.

### Reproduction recipe

1. For each fixture use `createLogGrid()` (20–20000 Hz, 48 points/octave), zero target, full coverage, no extrapolation, same synthetic BK-5128 tag on both curves. This is not a rig measurement or an IEF target. Raw dB = sum of `a × exp(-0.5 × (log2(f/c)/s)²)` with `(c Hz, a dB, s octaves)`:
   - A: `(80,4,.75) (320,-3,.45) (2000,4,.30) (6217,9,.068) (8200,-14,.045)`.
   - B: `(50,-5,.65) (500,3,.45) (1850,5,.19) (2120,-7,.09) (3400,-12,.05) (4700,5,.12) (9500,8,.08)`.
2. For each rate compute `fitAutoEQ(raw,target,{sampleRate})` once. Layer A bass/vocal/treble = `3/2/-2`. Two enabled Layer B PKs: peak −4 dB Q10 at 6217 Hz (A) or 2000 Hz (B); dip +1 dB Q2 at 3300 Hz. `consolidatePEQ` with and without `{joint:{raw,target}}`, same Layer 0, `full`, custom 5/8/10 slots, PK or PK+LSC/HSC, −12…+10 dB, Q 0.35…10, preamp step 0.1 dB. Clear consolidation cache per call. Time that call only, Joint requested first; one timed sample per cell in pass 1. Excludes initial AutoEQ, validation, UI and I/O. JIT, order and host load confound timings.
3. Compare the finalized filters using independent [prewarped reference math](../../src/dsp/reference.ts) at 192 points/octave against log-linear interpolation of the **same** [intended total](../../src/dsp/intended.ts#L13) at each rate, not raw inverse FR. Ideal here is protected intent, not an unexposed continuous solver optimum. The evaluation grid is denser but shares nodes and target preparation. For shape residual `e` before preamp report `sqrt(mean(e²))`, `sqrt(sum(w e²)/sum(w))` with [product weights](../../src/dsp/consolidator.ts#L52) and `max(abs(e))`, in dB. Averages below are means of per-fit scores. Lower is closer to intent, not necessarily better sounding.
4. Check each normalized denominator with `abs(a2)<1` and `1±a1+a2>0`. Check finite metrics, count, type, gain, Q, 20–20000 Hz. Sample peak gain including preamp at centres, evaluation frequencies and 768 points/octave from 1 Hz to 0.499999 × rate. Parse actual formatters with [auditExport](../../src/dsp/exportAudit.ts#L48); compare TXT/Poweramp including preamp, Wavelet by normalized shape within its grid. Repeat a separate stress projection with [quantizePEQForHardware](../../src/dsp/formatter.ts#L116), steps 10 Hz / 0.5 dB / 0.1 Q / 1 dB preamp.

### Results

| Group (other factors pooled) | n | Mean RMS | Mean WRMS | Worst absolute | Median ms | Max ms |
|---|---:|---:|---:|---:|---:|---:|
| Joint requested | 48 | 0.612 | 0.606 | 5.638 | 78.1 | 273.9 |
| Engine match | 48 | 0.533 | 0.522 | 3.639 | 58.7 | 160.9 |
| 5 slots | 32 | 0.888 | 0.845 | 5.638 | 76.1 | 273.9 |
| 8 slots | 32 | 0.479 | 0.492 | 3.639 | 62.7 | 190.8 |
| 10 slots | 32 | 0.350 | 0.355 | 3.531 | 78.1 | 269.5 |
| PK only | 48 | 0.637 | 0.605 | 5.638 | 73.1 | 273.9 |
| PK + shelves allowed | 48 | 0.508 | 0.523 | 5.369 | 71.7 | 210.6 |
| 44100 Hz | 24 | 0.568 | 0.554 | 5.638 | 88.6 | 248.2 |
| 48000 Hz | 24 | 0.576 | 0.567 | 5.637 | 78.5 | 273.9 |
| 88200 Hz | 24 | 0.572 | 0.567 | 5.632 | 73.1 | 177.8 |
| 96000 Hz | 24 | 0.573 | 0.568 | 5.632 | 50.8 | 99.8 |
| A | 48 | 0.335 | 0.308 | 2.882 | 90.4 | 273.9 |
| B | 48 | 0.809 | 0.820 | 5.638 | 53.6 | 106.3 |

Mean WRMS in dB by cell across A and B, **Joint requested / engine match**:

| Slots / filters | 44.1 kHz | 48 kHz | 88.2 kHz | 96 kHz |
|---|---:|---:|---:|---:|
| 5 PK | 1.057 / 0.886 | 1.055 / 0.883 | 1.044 / 0.873 | 1.036 / 0.866 |
| 5 PK+LS/HS | 0.884 / 0.566 | 0.885 / 0.564 | 0.888 / 0.571 | 0.892 / 0.573 |
| 8 PK | 0.518 / 0.519 | 0.514 / 0.513 | 0.509 / 0.512 | 0.510 / 0.507 |
| 8 PK+LS/HS | 0.460 / 0.412 | 0.465 / 0.502 | 0.466 / 0.484 | 0.489 / 0.486 |
| 10 PK | 0.334 / 0.360 | 0.320 / 0.347 | 0.317 / 0.349 | 0.317 / 0.370 |
| 10 PK+LS/HS | 0.303 / 0.347 | 0.416 / 0.342 | 0.440 / 0.354 | 0.417 / 0.349 |

- **EXISTING:** 96/96 default-resolution outputs met the tested constraints and static pole tests. Joint ran in 40/48 requests; removing Layer 0 did not change those 40 filter lists. Engine match used hybrid 32 times and adaptive 16. Both exact local tuples survived all 40 actual Joint outputs, but neither survived unchanged in 20/24 adaptive outputs. This is not equivalent to losing their acoustic effect. Judge the local residual separately.
- **IMPROVE:** worst absolute residual 5.638 dB (B, 44.1 kHz, Joint, five PKs). Mean WRMS at five slots was 0.968 vs 0.723 dB, versus 0.358 vs 0.352 at ten. Allowing shelves reduced WRMS in 39/48 paired comparisons. Do not infer that every device supports the modeled shelf Q convention.
- **EXISTING:** preamp −9.4 to −3.4 dB; highest sampled post-preamp gain −0.5009 dB. Max TXT and Poweramp model discrepancy each < 3.1e-10 dB. Wavelet reconstruction differed by up to 0.832 dB, a normalized 127-point approximation, not an equivalent parametric preset. These are local parsers, not player or firmware measurements.
- **IMPROVE:** stress rounding moved shape by up to 1.174 dB vs the finalized PEQ. Recomputed preamp kept sampled gain ≤ −0.5041 dB, yet **14/96** projections returned Q=0.30 below the test minimum 0.35. Isolated control: PK 1000 Hz +3 dB Q0.35 with step 0.1 also returns 0.3. The helper rounds `value/step` in binary floating point, uses a generic Q floor of 0.1 and does not accept the profile minimum. No production caller found; this is a composition hazard, **not** 14 failures of currently shipped export.
- **UNVERIFIED:** continuous maxima, transients, device arithmetic, audibility and mobile cost. Medians above a 16.7 ms display frame on this host argue against synchronous refits on every drag event, not proof of phone lag. Two synthetic inputs cannot rank solvers for a population.

## Marker and cascade extension

**One isolated host pass, Node 26.12.1, starting at `653c2eea14e413afdf993f3f1238e7f647ca1a6c`.** No application delta from the original base. `npm test --` with the `.test.ts` stems `sweep_generator`, `sweep_math`, `peakAccuracy`, `biquad_layerA_layerB`, `jointRouting`, `previewAccuracy`, `previewSelection`, `exportAccuracy`, `audio_engine_integrity`, `gainAudit`: **63/63 in 10 files**. These overlap earlier suites. Separately, `node --permission --allow-fs-read=. tests/dsp.test.mjs` in [eqbyear](https://github.com/DMS3tv/eqbyear/blob/8ea63862f20baada42fcaeb75097be28b64bb930/tests/dsp.test.mjs#L54) passed **44/44 checks**, including axis, magnitude, marks and single-boost preamp. Only that upstream JS suite ran. No JVM, Android, native FluidEQ host or hardware test.

### What the numbers establish

For a peaking filter, width is measured between **half-gain in dB** crossings, not always at −3 dB. A +6 dB peak uses +3 dB, a −18 dB notch-shaped PK uses −9 dB. This is not the definition of a listener's onset/end marks. See Bristow-Johnson, [Audio EQ Cookbook, §2](https://www.w3.org/TR/2021/NOTE-audio-eq-cookbook-20210608/), W3C 2021. A digital half-gain pair for an isolated RBJ PK also obeys `uL × uH = u0²` and `Q = u0 / (uH − uL)` with `u = tan(πf / Fs)`. Use this as an oracle for known synthetic edges, not a reason to force perceptual marks to be symmetric.

- **120 marker fixtures.** At each of 44.1/48/88.2/96 kHz, use 1/6/12 kHz centres, Q 1/3/5/10/16, +6 and −18 dB. Bisect each side of the centre for 65 steps on [independent reference magnitude](../../src/dsp/reference.ts#L5) between 1 Hz and 0.49999 × rate. **All edge comparisons passed** against [peakAudit](../../src/dsp/layerB.ts#L926) within 1e−5 Hz. Reversing the marks preserved acceptance and final Q (including absent Q on rejection). This checks forward edge math and direction, **not** exact inversion by the three-point estimator. Existing [regression](../../src/dsp/__tests__/peakAccuracy.test.ts#L6) also checks incremental gain with an adjacent band.
- Record raw Q, bounds, final Q and rejection separately from the eqbyear heuristic. Stress each mark independently by −0.01, 0 or +0.01 octave. Also probe coincident, misplaced and too-close marks. These are deterministic sensitivity probes, not trials or confidence intervals. No aggregate ranking or repeated-run claim for this extension.
- **Worked sensitivity control:** 8 kHz top at 48 kHz, moving both edges just 100 Hz changes estimated peak Q substantially. The table evaluates the source equations; final includes rounding and bounds. Identical top and width do not determine the gain to be corrected.

| Start / end Hz | BijakLaras raw Q | Peak Q applied by estimator | eqbyear / port Q |
|---|---:|---:|---:|
| 7600 / 8400 | 8.258 | 8.3 | 10 |
| 7500 / 8500 | 6.601 | 6.6 | 8 |
| 7700 / 8300 | 11.018 | 10 (limited) | 10 (limited) |

At 0.1 octave/s an illustrative 250 ms marking delay moves a rising target by 30 cents (about 140 Hz at 8 kHz). A common delay shifts the centre; unequal delays also change width. This is arithmetic, not measured latency. The [Web Audio target time constant](https://www.w3.org/TR/webaudio-1.0/#dom-audioparam-settargetattime) is not the total output delay.

### Overlap and export controls

**28 cascade probes:** same four rates; ordered `(Hz,dB,Q)` pairs below. Evaluate enabled PKs using default-grid automatic preamp, 768 points/octave over 20 Hz–20 kHz plus centres, reference vs production dB, local TXT/Poweramp reparse with preamp, and the second band's overlap classification. Compare eqbyear graph only at 48 kHz. The deep input models a defect, not an allowed manual −18 dB correction.

| Control | Pair | Interpretation |
|---|---|---|
| Stack / cancel | `(1000,+3,3)` twice or with `(1000,−3,3)` | Centre +6 or 0 dB before preamp. Largest single boost alone leaves +3 dB in the stack. |
| Adjacent | `(6000,−4,10)` + `(6500,−4,10)` | Check incremental response, not just the nearest band. |
| Broad / narrow | `(3000,+4,2)` + `(3500,+4,2)`; `(12000,+4,5)` + `(12200,+3,5)` | Search between centres for summed boost. |
| Deep dip | `(6000,−18,5)` + `(6000,+2,5)` | Centre remains −16 dB. This is not a recommendation to fill the remaining depth. |
| Mixed | `(6000,−4,10)` + `(6200,+2,4)` | Partial opposition is not necessarily a duplicated correction. |

Only marker edge and reversal invariants were asserted in the isolated probe. Cascade calculations were diagnostic, not new pass/fail gates. For measured serialization tolerances see the [earlier paired benchmark](#results). Neither experiment measures transient overshoot, clicks, listener repeatability, device response or SPL. Do not treat digital agreement as evidence of hearing safety.
