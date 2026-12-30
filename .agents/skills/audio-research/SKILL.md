---
name: audio-research
description: Investigate blind tests, adaptive tuning, full-band loudness, sweep, local resonance and psychoacoustic methods before algorithm changes.
---
# Research before implementation
Start with actual implementation in src/audio, src/dsp and src/store. Establish current behavior with source paths, reproducible tests and baseline results. Research exact upstream source/license/commit when available; cite literature by author/title/year/DOI or URL. Separate observation, inference and proposed experiment.
- Compare Unveil EQ (https://github.com/EduardR02/unveil-eq), eqbyear (https://github.com/DMS3tv/eqbyear), Owliophile, AutoEq (https://github.com/jaakkopasanen/AutoEq), modernGraphTool (https://github.com/potatosalad775/modernGraphTool), freqgraph (https://freqgraph.com/), PEQDB and relevant Headphones.com/Crinacle research/reference discussions. Do not treat forum posts or an unverified URL as validated science.
- Compare blind ordering, stimulus selection, full-band vs band-limited loudness, K-weighting vs unweighted RMS, adaptive stopping/repeatability, no-difference handling, correction after choice, gain/Q and preamp. No punitive blind-test weighting. Compare full signal path, not just UI.
- Examine sine/warble/noise envelopes, level and fade, sweep trajectory, neighbor reference, local bandwidth, reseat repeatability and correction overlap. Preserve safety, never infer physical SPL from digital gain.
- Research the AES study "The Preferred In-Ear Headphone Target Curve Based on Method of Adjustments"; verify sample and parameters against primary paper before quoting. Compare existing vocal 2 kHz versus experimental 2.5 and 3 kHz holding bass 85 Hz and treble 4.8 kHz fixed. Compare consistency, preference repeatability, time, and residuals; do not change defaults without results and approval.
- For proposed multi-track selection (up to 10 user files), evaluate memory, excerpt quality, manually selectable fallback and repeatability; do not claim this exists without inspection. Use user-supplied music or original synthetic test signals, no copyrighted audio fetched externally.
- Deliver a concise keep/change/reject or research-next table with tradeoffs, evidence level, cost and missing verification.
