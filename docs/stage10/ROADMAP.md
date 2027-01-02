# Stage 10 — proposed patches 10.1–10.12

**Plan only.** [10.0 baseline](BASELINE.md) → [source evidence](RESEARCH.md) → owner review. Each row is a separate decision, not approval to implement. If a suspected defect cannot be reproduced, retain evidence and tests rather than changing working behavior.

## Audio reliability and diagnostics

| Patch | Question and smallest proposed step | Acceptance evidence before proceeding |
|---|---|---|
| 10.1 | Can we reconstruct an interruption? Audit the existing event trail before adding any fields. Distinguish route hint, noisy signal, focus grant/loss and context state. | Replay synthetic event sequences including duplicate and out-of-order callbacks. Check the 180-event bound, redaction, user-only export, clear, and storage failure. No identifiers or media. |
| 10.2 | Can a late grant restart audio after pause, replacement, unplug or focus loss? Exercise the real store with controlled bridge timing. | A stale grant cannot start playback or sweep; concurrent requests share focus, denial stays paused, release occurs only when idle. Verify OS controls and web fallback. |
| 10.3 | Does recovery preserve user intent when outputs change? Trace wired, USB, Bluetooth and speaker transitions, including route-only notifications and unknown routes. | On devices, record event order, positions and actual destination. Stop on unsafe interruption, never auto-resume onto speaker. Explicit Play must reacquire focus and recover once. No route forcing. |
| 10.4 | Does the active context rate agree with EQ, graph and export assumptions? Trace initial load, seek, background, resume and context recreation. | Compare synthetic response and preamp at 44.1/48/96 kHz, including source/context mismatch and near Nyquist. Identify any unsupported cases. Do not infer DAC rate from Web Audio. |
| 10.5 | Are rapid filter edits, bypass and branch switches safe under load? Extend existing worklet, IIR and output-chain checks before tuning anything. | Sweep synthetic transients and overlapping boosts through both paths. Record finite output, peak before/after guard, reduction, discontinuities and settling; compare steady state to realized PEQ. No raised limits or hidden monitoring gain in export. |

## Calibration and optional Smart Refine

| Patch | Question and smallest proposed step | Acceptance evidence before proceeding |
|---|---|---|
| 10.6 | Can users reproduce a Peak & Dip mark? Evaluate an optional repeat after reseating, distinct from the current manual badge. | Compare centre spread in octaves and gain spread in dB, before/after reseat. Keep original marks, permit skip and flag stale context. No additional automatic boost or clinical interpretation. |
| 10.7 | Can a questionable observation be checked without biasing My Sound? Test bounded repeat prompts against synthetic isolated slips, repeatable narrow peaks and ties. | Record false flags and missed slips. Keep repeatability, coverage and A/B evidence separate. No deletion, automatic correction, extra independent IEM or session penalty. |
| 10.8 | Would adaptive selection beat a fixed comparison budget? Only if approved, design an independent simulation using the three existing Layer A ranges. | Compare fixed vs adaptive with known synthetic optima, boundaries, correlated controls, lapses and all-tie runs. Report per-axis absolute error, interval coverage, trials and stopping reason. Predeclare success criteria; abandon if no advantage. |
| 10.9 | Should Smart Refine be offered? Only after 10.8 passes, trial a default-off, cancellable preview on the same excerpt and shared EQ bus. | Randomized sides, forced Auto matching, audition gates, no-difference and skip. Freeze on interruption. Restore trim, prior mode and tuning on every exit; require explicit acceptance. Ordinary Tune, A/B and ABX remain independent. |
| 10.10 | Does a hidden reversed pair reveal order effects? Compare the same non-tie pair with swapped labels, not a catch trial. | Compare by candidate identity, never count the repeat as independent evidence. Inconsistent, tied or unavailable repeats give neutral guidance. Hard trial cap; no inferred confidence from all ties. Counterbalance order in a consented listening pilot before enabling. |

## Validation and release

| Patch | Question and smallest proposed step | Acceptance evidence before proceeding |
|---|---|---|
| 10.11 | Is the candidate safe across platforms and upgrades? Run clean local gates and CI, test on physical Android and offline web. | Record build SHA, OS, route, steps and failures. Check interrupted playback, sweep, BM/EN mobile UI, old backups, three tracks, rig separation, 5/8/10-band preview vs file vs external player. No equivalence claim from mocks. Defer optional features without evidence. |
| 10.12 | Owner release decision, not an automatic publish. Review unresolved issues and rollback plan before authorizing any release-producing merge. | Verify workflow, package ID, signing identity, monotonic versionCode, version labels, checksum and upgrade with data intact. Verify actual Release assets after authorization. No Pages dispatch or PWA backport by default. |

For each approved patch, pin the base and compare against the last accepted tree. Run the [baseline commands](BASELINE.md) and targeted regressions; separate observed results from proposed thresholds. Preserve the TypeScript/Web Audio architecture, existing IEF references, Layer 0/A/B separation and backup compatibility. Roll back the isolated patch or keep the experiment off if any safety, privacy or data invariant fails. The optional track can be omitted without blocking validation of independent reliability work.
