---
name: dsp-hptf
description: Audit or modify frequency response, IEM targets, HpTF restraint, PEQ math, My Sound, and export consistency.
---
# DSP and HpTF
Read src/dsp/{grid,parser,biquad,autoeq,layerA,layerB,consolidator,mysound,newIemAutoEq,formatter}.ts, src/dsp/targets/registry.ts and target metadata. Trace the exact active mode.
- Keep rig identity and measured coverage; no 5128/711 interchange or extrapolation masquerading as measured data. Preserve user-provided IEF final targets and legacy sessions.
- Check normalization, 48 PPO grid, RBJ digital response, shelf Q/S semantics, Nyquist/sample rate, overlapping filters, dip protection, combined high-frequency cap and headroom. Baseline existing numeric residuals before comparing changes.
- Test identity/no-op, flat, synthetic peak/null, sparse/truncated coverage, legacy sessions and constrained hardware 5/8/10-band cases. Compare realized response independently across frequency grid and multiple sample rates; include WRMS, max error, headroom and rounding. Do not claim physical HpTF accuracy from numerical fit alone.
- Verify preview / graph / export use the same cascade; exclude monitoring gain and Layer B from transferable preference. Keep rig and reference identity in confidence statistics.
- Use current constants, not previous app versions. For a DSP research-only request, provide evidence and metrics without altering production algorithms.
- Beta 5: test neutral Layer A against a non-flat residual, 1 kHz anchoring, coverage, and resonance grouping without filter transfer.
- Beta 5.1: personalTargets includes repeated active peak cuts across two or more distinct IEMs within 1/6 octave before smoothing. Keep dips and individual filters local. Check refits for overlap.
