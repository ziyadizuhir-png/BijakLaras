# Third-Party Notices & Attributions

Bijak Laras source code is licensed under the MIT License (see `LICENSE`).
The following reference acoustic data and DSP design inspirations carry separate attributions:

## 1. In-Ear Fidelity — IEF Preference 2025 Target Curves
- **Files:**
  - `src/dsp/targets/ief-preference-2025-5128.txt` (B&K 5128 DF + IEF Preference 2025 adjustments)
  - `src/dsp/targets/ief-preference-2025-711.txt` (IEC 60318-4 / 711 IEF Preference 2025 target)
- **Source:** In-Ear Fidelity / Hangout.Audio (`crinacle`, graph.hangout.audio).
- **Notice:** These published frequency-response target curves are included purely as non-commercial reference acoustic targets for personal IEM tuning. They are **not** redistributed under the MIT License; all rights to the In-Ear Fidelity name and published target specifications remain with their respective owners.

## 2. Open-Source DSP & Web Audio Reference Implementations
- **RBJ Audio EQ Cookbook** (Robert Bristow-Johnson) — standard biquad filter coefficient formulas (`src/dsp/biquad.ts`, `src/audio/rbjEqWorklet.ts`).
- **ITU-R BS.1770-4** — K-weighting pre-filter + RLB loudness weighting (`src/dsp/weighting.ts`, `src/audio/math.ts`).
- **AutoEq** (Jaakko Pasanen, MIT License) — frequency weighting and treble smoothing concepts for PEQ fitting (`src/dsp/consolidator.ts`).
- **modernGraphTool** (`potatosalad775/modernGraphTool`) & **unveil-eq** (`EduardR02/unveil-eq`) — architectural inspiration for exact biquad-chain auto-preamp evaluation, periodic band-limited pink noise wavetables, integer sample-frame playback alignment, and blind ABX testing ergonomics.
