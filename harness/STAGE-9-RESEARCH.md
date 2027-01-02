# 9.0 — Headroom and shelf compatibility
Baseline f7c043384f41477091b184d2e53610805bba04c2. Synthetic digital tests only.

## Sources and decisions
- [RBJ, Audio EQ Cookbook, W3C Group Note](https://www.w3.org/TR/audio-eq-cookbook/) — the alpha equations imply 1/Q² = (A+1/A)(1/S−1)+2. S=1 means Q=1/√2. Keep biquad.ts coefficients, never substitute S for Q.
- [Web Audio 1.0, BiquadFilterNode](https://www.w3.org/TR/webaudio-1.0/#BiquadFilterNode) — shelf Q is unused there. Keep coefficient-based playback. A fixed-slope comparison is a hypothetical compatibility check, not evidence of any external player's behavior.
- [SciPy 1.18 freqz](https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.freqz.html) — evaluate numerator and denominator on the unit circle as an independent response check. Include endpoints explicitly. No external code copied.

## Reproduction and scope
At 32 kHz, each filter +10 dB, first at 15840 Hz, second PK Q10. Production grid and default preamp, then independent frequency grid 0:0.4:16000 Hz with cascadeMagnitudeDb:
- PK Q10 + PK 15836 Hz: −18.4 dB preamp, +0.234 dB residual.
- HSC Q1 + PK 15756 Hz: −10.6 dB preamp, +0.098 dB residual.
These are stress inputs, not evidence of generated presets or clipping on a phone. Stage 7 local refinement skips PK and Q≤1. Prefer bounded pole-local cascade probes over globally densifying 48 PPO or summing isolated maxima (excess attenuation). Check direct complex response in 9.1. No universal transient guarantee.

S6-03: exportAudit.readExports reads formatter output, not arbitrary user TXT/Poweramp imports. Preserve presets and the existing PK-only refit. Check whether the compatibility estimate misses high-Q lobes or evaluates above Nyquist. Keep the distinction between exported Q and fixed S explicit in 9.2.
