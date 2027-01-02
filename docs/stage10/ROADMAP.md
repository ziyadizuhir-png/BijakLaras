# Stage 10: revised sequence for owner review

[Evidence](RESEARCH.md) · [96-case benchmark](BASELINE.md#results) · [handoff](CHECKPOINT.md). This supersedes the initial patch order. Nothing below is approved for implementation. Thresholds are proposed engineering gates, not audibility thresholds or measured improvements. Preserve the original behavior where evidence is inconclusive.

## Correctness and reliability first

| Patch | Decision and dependencies | Minimum acceptance evidence |
|---|---|---|
| 10.1 | Freeze DSP and layer references before changing fits. | Replay all 96 cases twice; match non-timing metrics within 1e-6 dB. Include flat, identity, sparse coverage, wrong rig, exact inverse, stacked, stale and sweep-only controls. Zero nonfinite or unstable sections. Every result names the actual strategy; successful Joint outputs independent of Layer 0. |
| 10.2 | Trace focus and interruption races using existing diagnostics. | Replay late grant after pause, replacement, denial, loss and unplug; duplicate and reordered callbacks start zero unintended players or sweeps. One grant per overlapping request group. Verify user-only export, clear, storage failure, no identifiers and ≤180 events. |
| 10.3 | Verify route recovery and rate changes after 10.1–2. | On physical Android record wired, USB, Bluetooth, speaker and unknown-route transitions, including route-only vs noisy. Zero automatic speaker resumes after unsafe interruption; one explicit Play recovers once. Test all four context rates synthetically plus source-rate mismatch, seek, suspend and recreation. Active graph and preview agree within 0.01 dB at supported probes; log unsupported cases, never infer DAC rate. |
| 10.4 | Protect transitions and headroom after 10.1–3. | Exercise worklet and fallback with boosts, impulse, bypass, rapid edits and sweep switching. No NaN, unstable steady-state poles or post-guard samples above configured ceiling + 1e-5 linear. Log reduction, peak discontinuity and settling vs pinned control; reject worse discontinuity or increased monitoring limits. No true-peak claim from samples. |

## Hardware fit and export

| Patch | Decision and dependencies | Minimum acceptance evidence |
|---|---|---|
| 10.5 | Define one backward-compatible capability profile after 10.1 and 10.4. | All previous presets, custom saves and frozen snapshots round-trip with identical responses. Test asymmetric shelves, fixed Q, step origins, frequency lists, absent preamp and contradictory bounds. Every infeasible profile is flagged; zero silent widening or stale cache hits. |
| 10.6 | Quantize and validate the actual export after 10.5. | Original 96 cases plus coarse projections: zero out-of-range accepted bands, including all 14 Q controls. Recompute preamp after serialization: sampled peak ≤ −0.49 dB for feasible active fits, otherwise flag. TXT/Poweramp model vs representable rounded output ≤1e-4 dB including gain. Show Wavelet normalized error separately, no new >0.01 dB regression vs paired control. |
| 10.7 | Evaluate constrained residual search, redundancy, correction strength and range after 10.6. | Compare on the same intent and rate, budget and safety limits. Keep defaults unless mean WRMS improves ≥5% or a slot is saved with ≤0.02 dB WRMS loss; in either case no paired local/max error increase >0.1 dB or loss of an exact protected band. Zero strength leaves A/B layers untouched. Show outside-range spill. Track median and p95 over ≥30 repeated runs on a named phone, reject >10% p95 regression. |
| 10.8 | Optional draft editing and overlays after 10.6; keep current UI if unneeded. | Golden tests for profile A/B, Solo/Mute/Lock, drag, numeric edit, undo/redo, cancel, interruption and restore. Zero changes to persisted state or exports before confirmation, locked bands unchanged and one undo per drag. Plot agrees with reference within 0.01 dB at common probes. No full refit per pointer move; test BM/EN touch and keyboard. |

## Calibration, then optional learning

| Patch | Decision and dependencies | Minimum acceptance evidence |
|---|---|---|
| 10.9 | Verify matching and repeatability after 10.3–7. | Identical chains match within 0.01 dB; silence has finite fallback. Compare content and fixed spectra to offline energy on the same excerpts. For a separately approved pilot, randomize sine, warble, narrowband and optional 1 kHz comparisons across ≥3 reseats per condition. Report median and spread in octaves/dB, skips, stops and time. No escalation or forced completion. One optional recheck maximum; no automatic removal, penalty or default change. |
| 10.10 | Optional preference simulation only after 10.9. | Equal trial budget on the three current axes. ≥1000 seeded sessions per fixed, tied, noisy and order-biased scenario. Require ≥10% lower median absolute error vs fixed comparisons on informative cases, no larger 95th-percentile error and ≥95% abstention on all-tie sessions. Otherwise stop this track. |
| 10.11 | Optional Smart Refine preview only if 10.10 passes and owner approves. | Same excerpt, randomized sides, ties and hidden reversed non-tie pair scored by candidate identity, never confused with catch/ABX. Zero duplicate evidence from repeats, zero changes to My Sound or exports on cancellation, explicit confirmation only. Report agreement, uncertainty and completion burden vs manual; default off without listener evidence. |
| 10.12 | Independent regression and release review after accepted work. | All local gates and Android CI green, zero unresolved safety/data regressions; verify Android and offline web, upgrade/restore, three tracks, rig isolation, 5/8/10-band preview vs parsed file and independent players. Record SHA, OS, route, misses, rollback, package ID, certificate, monotonic version and checksum. Missing physical evidence stays open. No publication, merge or Pages dispatch without separate authorization. |

Each accepted patch needs a pinned base, reproducible before/after evidence, [baseline gates](BASELINE.md), regression tests and an isolated revert path. Skip optional tracks rather than blocking independent verification. Keep React, TypeScript, Web Audio, Capacitor, IEF data, existing DSP and user profiles. No HID or Bluetooth writes. Defer Rust/WASM and feasibility work until every planned patch is complete.
