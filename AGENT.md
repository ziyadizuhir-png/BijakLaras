# AGENT.md — Engineering, DSP & Design Rules for Bijak Laras

## 1. Project Identity & Core Philosophy
**Bijak Laras** is a local-first, smartphone-first Progressive Web App (PWA) for IEM and TWS personal sound preference discovery. Every tested IEM/TWS is first neutralized silently to **JM-1 (-1 dB/oct tilt, +2 dB bass shelf)**, fine-tuned by ear using **4 minimalist macro controls** (with no 7-band/10-band slider drawer), optionally refined via **Peak & Dip** (post-EQ resonance peak cutting & conservative dip balancing inspired by Owliophile/DMS workflows), and output immediately as a ready-to-use **Personal PEQ (hard max 10 bands)**. Across multiple IEMs, the app builds the user's personal target (**My Sound**).

### Non-Negotiable Principles
- **Local-First / Zero Cloud / Zero Telemetry:** All audio decoding, FFT Smart Listening, DSP math, AutoEQ solving, and IndexedDB storage run strictly on-device. Do not upload audio files or user profiles to external servers.
- **Jobs-Era Clarity & Focus:** Hide engineering complexity under the hood. One clear purpose per screen, blind-by-default listening ("Ears first, eyes second"), progressive disclosure only in diagnostics (**Peak & Dip**) and results (**Personal PEQ / My Sound**).
- **Strict 3-Layer Internal Separation:** Base Normalization (**Layer 0**), Personal Taste (**Layer A — 4 fixed controls**), and IEM-Specific **Peak & Dip** Fixes (**Layer B**) MUST remain separated in data schemas, audio routing toggles, and `My Sound` aggregation — and are ONLY merged at **PEQ consolidation / export time** (hard max 10 bands).
- **Shared Post-EQ Sweep Rule:** The **Peak & Dip** generator (sweep, warble, 1/3-octave narrowband noise, and neighbor reference tones) MUST feed into the exact same active tuning EQ bus (`Layer 0 + Layer A` [+ `Layer B`], or consolidated `<= 10`-band preview when active) used for music playback. Do NOT bypass tuning EQ during sweep testing.
- **Engine-Only Monitoring Volume:** The **Master Volume Slider** and per-IEM `listeningTrimDb` exist purely for consistent playback monitoring in `/src/audio/` and `/src/db/`. They MUST NOT enter `/src/dsp/`, `Auto-Preamp`, `My Sound` aggregation, or exported `Personal PEQ` / `Wavelet GraphicEQ` files.
- **No Fabricated Reference Data:** Do NOT invent raw numeric arrays and label them as genuine `JM-1 DF (5128)` or `IEC-711 DF` curves. Use explicit placeholder slots with custom `.txt` DF import until real target files are supplied.

---

## 2. Tech Stack & Directory Structure
- **Framework:** Vite + React 18+ + TypeScript (Strict Mode: `strict: true`, `noUncheckedIndexedAccess: true` or equivalent).
- **Styling:** Tailwind CSS with custom dark OLED CSS tokens (`@theme` / CSS variables).
- **Audio Engine:** Native Web Audio API (`AudioContext`, `BiquadFilterNode`, `GainNode`, `DynamicsCompressorNode` safety limiter, `OfflineAudioContext`).
- **Storage:** IndexedDB via `Dexie.js` (with full JSON backup/restore). Do NOT store FR curves, `listeningTrimDb`, or session history in `localStorage`.
- **Charting:** Lightweight high-DPI Canvas 2D log-frequency renderer (20 Hz–20 kHz), shown ONLY in **My Sound / Reveal / Inspector** views.
- **Testing:** `Vitest` for all pure TypeScript modules inside `/src/dsp/`.

```text
src/
├── dsp/
│   ├── targets/
│   │   ├── targetBuilder.ts  # JM-1 modifier (-1 tilt, +2 dB bass shelf) & custom DF parser
│   │   ├── registry.ts       # Rig-isolated DF slots (placeholder flag until real .txt supplied)
│   │   └── README.md         # Placement and format guide for JM-1 DF (5128) & IEC-711 DF files
│   ├── grid.ts               # 48 PPO log grid (20 Hz–20 kHz), interpolation, smoothing, preamp, midband RMS
│   ├── parser.ts             # Squiglink/REW/AutoEq .txt/.csv parser (BOM stripping, sorting, dedupe, validation)
│   ├── biquad.ts             # Exact RBJ Audio EQ Cookbook magnitude/coeffs math (PK, LSC, HSC)
│   ├── layerA.ts             # 4 fixed macro controls, detent snap, filter expansion, stale sweep check
│   ├── layerB.ts             # Asymmetric Peak & Dip rules, hard cap 10, double-boost guidance
│   ├── autoeq.ts             # Layer 0 solver (full fit <= 5 kHz, HpTF restraint > 5.5 kHz) & My Sound fitter
│   ├── consolidator.ts       # Hybrid <= 10-band PEQ consolidator (exact Layer B + joint tonal fit)
│   ├── formatter.ts          # AutoEq PEQ .txt & Wavelet 127-band GraphicEQ .txt formatters
│   ├── mysound.ts            # Realized-curve aggregator, IEM-level dedupe, Confidence Band engine
│   └── index.ts              # Public DSP barrel exports
├── audio/                    # Shared Web Audio EQ bus (music + post-EQ sweep/warble/neighbor), 10-band preview, track loudness trim, auto-preamp, A/B loudness match, log Master Volume GainNode, hard safety limiter, FFT Smart Loop
├── db/                       # Dexie.js IndexedDB schema (incl. per-IEM listeningTrimDb), migrations & JSON export/import
├── components/               # Mobile thumb-zone sliders, SlimVolumeBar, BottomSheet, BlindABGate, PersonalPEQCard, LogFRCanvas, BottomNav (3 tabs)
├── features/                 # Laras (Tune), IEM Collection & Result Sheet, My Sound & Export, Peak & Dip Sheet, Settings Sheet
└── types/                    # Strict TypeScript interfaces & i18n dictionary (default Bahasa Melayu)
```

*Pure-TS rule:* Every file inside `src/dsp/` MUST stay pure TypeScript with zero imports from React, DOM, `window`, or Web Audio API.

---

## 3. Hard DSP & Psychoacoustic Rules (DO NOT VIOLATE)

### A. Frequency Grid & Normalization
- Normalize all imported FR curves and targets onto a shared logarithmic grid: **20 Hz to 20,000 Hz at 48 Points Per Octave (PPO)** (`f_i = 20 * 2^(i / 48)`, explicitly including `20000` Hz) via log-frequency linear interpolation.
- Clamp endpoints outside the measured range and record `extrapolatedLow` / `extrapolatedHigh`.
- Align curves to **1,000 Hz = 0 dB** before subtraction, AutoEQ fitting, or aggregation.

### B. Base Neutral Target (`JM-1 -1 Tilt, +2 dB Bass`)
- Default modifier formula (re-normalized to 0 dB at 1 kHz):
  - `Tilt(f) = -1.0 * log2(f / 1000)` (-1.0 dB/octave)
  - `BassShelf(f)` = RBJ Low Shelf magnitude (`Fc = 105 Hz`, `Q = 0.707`, `Gain = +2.0 dB`)
  - `BaseTarget(f) = ReferenceDF(f) + Tilt(f) + BassShelf(f)`
- **Rig Isolation Guardrail:**
  - Every IEM/TWS entry stores `rigType: 'BK-5128' | 'IEC-711' | 'OTHER'`.
  - Use native **JM-1 DF (5128)** for `BK-5128` data.
  - Do NOT blindly apply raw 5128 JM-1 DF to `IEC-711` measurements without compensation; use an `IEC-711` neutral DF reference (or user-imported `.txt` DF) with the same `-1 dB/oct tilt` and `+2 dB bass shelf`.
  - Keep `My Sound` aggregations isolated by `rigType`.

### C. Biquad Convention (`biquad.ts`)
- Implement exact **Robert Bristow-Johnson (RBJ)** Audio EQ Cookbook coefficients/magnitude responses for `PK`, `LSC`, and `HSC` at configurable `sampleRate` (default `48000 Hz`).
- Map shelf `Q` consistently with AutoEq/RBJ (`S` derived from `Q` so `Q = 0.7071` matches `S = 1.0`, supporting `Q = 0.5` for Layer A tilt shelves). Document any Web Audio `BiquadFilterNode` shelf `Q` conversion requirement inline for Phase 2 compatibility.

### D. 3-Layer EQ Architecture
1. **Layer 0 — Silent Base Normalization (`RawFR -> BaseTarget`):**
   - Full AutoEQ fitting across **20 Hz–5,000 Hz** (`max Q = 4.0`, individual gain capped `-10.0 dB` to `+6.0 dB`, default max `8` filters).
   - Transition band **5,000–5,500 Hz**: smoothly reduce `maxQ` and weighting.
   - **HpTF Cutoff (> 5.5 kHz):** Smooth the error curve with Gaussian log-smoothing (~0.75–1.0 octave) and allow ONLY broad low-Q restraint (`Q <= 1.2`, max `±2.5 dB`) so the solver avoids inverting coupler resonance artifacts or tip-dependent ear-canal peaks/nulls.
   - Runs automatically under the hood upon FR import (UI displays only a quiet `Asas JM-1` badge).
2. **Layer A — Macro Taste (4 FIXED Controls ONLY — NO 7-band mode):**
   - `bass` (`Ringan` ↔ `Padat`): RBJ Low Shelf, `Fc = 105 Hz`, `Q = 0.707`, range `-4.0` to `+6.0 dB`.
   - `tilt` (`Hangat` ↔ `Terang`): Balanced dual-shelf tilt pair: Low Shelf (`Fc = 400 Hz`, `Q = 0.5`, `Gain = -x`) + High Shelf (`Fc = 2500 Hz`, `Q = 0.5`, `Gain = +x`), `x` range `-3.0` to `+3.0 dB`.
   - `vocal` (`Santai` ↔ `Dekat`): RBJ Peaking, `Fc = 2500 Hz`, `Q = 1.0`, range `-3.5` to `+3.5 dB`.
   - `air` (`Lembut` ↔ `Terbuka`): RBJ High Shelf, `Fc = 8000 Hz`, `Q = 0.707`, range `-4.5` to `+4.5 dB`.
   - Subtle snap-to-zero detent (`|v| < 0.15 -> 0`) with optional short haptic tick (`navigator.vibrate?.(8)`).
   - Smooth real-time updates with `setTargetAtTime(..., 0.02)` so playback stays continuous without clicks.
3. **Layer B — Asymmetric `Peak & Dip` Fixes (Post-EQ):**
   - On-demand bottom sheet (optional, never mandatory). Default sweep range: **4 kHz–12 kHz** (optional toggle inside sheet to unlock `20 Hz–16 kHz`, displaying a gentle warning near 2–4 kHz so users do not flatten natural pinna gain).
   - **Tone Generator Modes:**
     - `Warble` *(default)*: ±5–8% FM warble tone, helps reduce standing waves and ear fatigue.
     - `1/3 Oct`: pink-weighted 1/3-octave narrowband noise, helpful for spotting broader dips/peaks naturally.
     - `Sine`: pure sine wave option for pinpointing razor-narrow high-frequency peaks.
   - **Local Neighbor Comparison (`Banding Jiran`):** 1-tap toggle/hold alternating the current scrubber frequency against an adjacent reference (`±1/2 octave`, toggleable with `1 kHz`), helping users detect genuine local peaks/dips rather than equal-loudness shifts.
   - **Post-EQ Routing Requirement:** Route sweep, warble, narrowband noise, and neighbor reference signals through the **active tuning EQ (`Layer 0 + Layer A`)** plus active `Layer B` filters on the shared EQ bus. In `Pratonton PEQ 10-Band` mode, route them through the consolidated `<= 10`-band chain instead. Display a subtle status pill inside the sheet (`EQ Talaan Aktif`).
   - **Asymmetric Peak vs Dip Filter Bounds (Owliophile/DMS Discipline):**
     - **Peak (`kind: 'peak'` — Potong):** Negative-gain peaking filter (`PK`), default `Gain = -3.0 dB`, slider range `-8.0` to `-1.0 dB`, `Q` range `3.0` to `10.0` (default `6.0`).
     - **Dip (`kind: 'dip'` — Isi Konservatif):** Positive-gain peaking filter (`PK`), default `Gain = +2.0 dB`, conservative cap `+1.0` to `+4.0 dB`, wider `Q` range `2.0` to `5.0` (default `3.0`). Show a brief inline caution: avoid boosting deep/narrow acoustic nulls; keep dips only if clearly beneficial on real music.
   - **Double-Boost Guidance:** If Layer A `air` is already `>= +2.0 dB` and the user attempts to add a `dip` boost (`PK` positive gain) above `6,000 Hz`, show a subtle, non-blocking 1-line hint: *"Treble (`Air`) sudah dinaikkan — untuk cerahkan keseluruhan treble, laras di tab `Laras`. Gunakan `Isi Dip` hanya untuk lekuk setempat yang jelas kosong pada muzik."*
   - **Combined Boost Cap Notice:** Warn softly (`headroomWarning = true`) when combined `Layer 0 + Layer A + Layer B` positive gain pushes `Auto-Preamp` below `-6.0 dB`, so users can reconsider aggressive `Dip` boosts that consume headroom.
   - **Layer B-Only A/B Toggle (Music Verification):** Inside `Peak & Dip`, switching `Sebelum vs Selepas` (and checking with real music) bypasses **Layer B only** (or the currently selected Peak/Dip filter) while keeping `Layer 0 + Layer A` enabled.
   - **Stale Sweep Indicator:** Store a snapshot of `Layer A` alongside Layer B filters (`tunedAtLayerA`). If the user returns to `Laras` and modifies any Layer A slider by `>= 1.0 dB`, display a gentle hint on `Peak & Dip` suggesting a quick re-check.
   - **Band Cap on Layer B:** Soft guidance at `<= 3–4` combined filters (prioritize peaks first; gentle notice if `> 4` because fewer tonal slots remain), **hard cap at 10 filters max** (reject adding an 11th filter until one is removed).
   - **CRITICAL:** BOTH Peak and Dip filters in Layer B MUST be excluded from `My Sound` calculations.

### E. Shared Audio Graph, Master Volume & Headroom Safety (`/src/audio/`)
- Single shared signal chain for BOTH music playback and the `Peak & Dip` generator:
  - `Input Bus (Music OR Sweep/Warble/Noise/Neighbor)` -> `Source Trim (Music: optional RMS/LUFS Track Loudness Trim ~ -18 to -20 dBFS RMS | Sweep: -28 dBFS RMS with 50ms fade-in/out + optional safe sweep offset)` -> `Auto-Preamp (-max(0, maxPositiveGain) - 0.5 dB)` -> `Active Tonal EQ (Layer 0 + Layer A, or consolidated m bands)` -> `Layer B Peak & Dip EQ` -> `A/B Loudness Match (~±0.5 dB midband)` -> `Master Volume (GainNode, log scale)` -> `Hard Safety Limiter (~ -0.5 dBFS)` -> `Destination`.
- **Auto-Preamp Calculation:** Derive from the combined peak gain of active `Layer 0 + Layer A + Layer B` filters (`0.0 dB` if combined response is `<= 0 dB` everywhere) so boosted Layer A or Layer B `Dip` bands avoid clipping or sudden sweep spikes.
- **A/B Loudness Matching:** Equalize perceived midband loudness (`200 Hz–4,000 Hz` RMS estimate) within about `±0.5 dB` when toggling A/B comparisons.
- **Master Volume Slider (Engine-Only, Never in Math/Export):**
  - Place a dedicated `masterGain` node AFTER `A/B Loudness Match` and BEFORE the `Hard Safety Limiter` (`~ -0.5 dBFS`).
  - Map the slider logarithmically (`-40 dB` to `0 dB`, leftmost = mute) with linear amplitude conversion `Math.pow(10, db / 20)` and smooth ramping (`setTargetAtTime(..., 0.02)`).
  - Do NOT include `masterGain` or per-IEM `listeningTrimDb` in `/src/dsp/`, `Auto-Preamp`, `My Sound` aggregation, or exported `Personal PEQ` / `Wavelet GraphicEQ` files.
  - Persist optional per-IEM `listeningTrimDb` in IndexedDB (`db/`) to help users keep perceived volume consistent across IEMs of differing sensitivity (assuming fixed OS/DAC hardware volume during testing).
  - Optional: provide a subtle, bounded `Paras Sweep` offset inside `Peak & Dip` if low `Master Volume` settings make the `-28 dBFS` test signal too quiet, still routed through `Hard Safety Limiter`.
  - **Track Loudness Trim:** Optionally analyze loaded local audio files via `OfflineAudioContext` to estimate average RMS / LUFS and normalize track playback toward a steady digital target (e.g., `-18` to `-20 dBFS RMS`), preventing `6–12 dB` master-level jumps between songs.
  - **No Automatic ISO 226 / Fletcher-Munson Compensation:** Do NOT inject dynamic loudness curves based on `masterGain`. Web browsers cannot read physical DAC output power, hardware volume, or IEM sensitivity, so dynamic compensation would risk skewing `PersonalDelta` and `My Sound`.

### F. Personal PEQ Output & Strict 10-Band Hybrid Consolidator (`consolidator.ts`)
- **Mandatory Per-IEM Deliverable:** Every tested IEM — even IEM #1 before `My Sound` exists — MUST generate and store a **Personal PEQ** (`bands.length <= 10`) immediately upon saving/confirming the test, accessible in the IEM Detail / Result sheet AND inside **Peak & Dip**.
- **Hard 10-Band Ceiling:** Every exported or displayed PEQ preset MUST satisfy `bands.length <= 10` (`0` bands with `Preamp: 0.0 dB` if flat). Do NOT emit 11+ filters.
- **Hybrid Slot Allocation (Preserves Both Peak Notches & Dip Fills):**
  1. **Mode `'full'` (`Laras + Peak/Dip`, default whenever Layer B exists):**
     - Reserve exact verbatim slots for active Layer B filters (`k = activeB.length`, clamped `<= 10`, preserving exact `fc`, `gain`, and `q` for both `peak` and `dip`).
     - Compute remaining tonal budget `m = 10 - k`.
     - If `m > 0`, fit `m` biquad filters jointly to `H_tonal(f) = H_Layer0(f) + H_LayerA(f)` using `LSC` / `PK` / `HSC` with hardware-safe bounds (`Fc` 20–16000 Hz, `Q` 0.35–5.0, `Gain` -12 to +10 dB). Omit tonal filters if `max|H_tonal| < 0.15 dB`.
     - Concatenate `[...fittedTonalBands, ...exactLayerBBands]`. Total bands MUST be `<= 10`.
     - If `k === 10`, output the 10 Layer B filters and set `tonalSlotsExhausted = true` with a concise notice that tonal EQ slots are full (0 remaining).
  2. **Mode `'tasteOnly'` (`Laras Sahaja`):** Fit `H_Layer0(f) + H_LayerA(f)` into `<= 10` bands (ignore Layer B).
  3. **Mode `'sweepOnly'` (`Peak/Dip Sahaja`):** Output active Layer B filters verbatim (`<= 10` bands). When `Layer A` is non-zero or `Layer 0` is active, set `dialedOnTunedCurve = true` and show a brief note that these Peak/Dip cuts and fills were dialed on top of the tuned curve (`Penuh` is the exact match).
- **Preamp Recalculation:** Compute `Preamp` directly from the **actual consolidated filter sum including all Dip boosts and excluding Master Volume** (`preampDb = resultFilters.length === 0 ? 0 : roundTo1Decimal(computeAutoPreamp(consolidatedResp, 0.5))`). Set `headroomWarning = preampDb < -6.0`.
- **In-App 10-Band Preview:** Clean audition toggle inside the IEM Result / Personal PEQ sheet (`Enjin Penuh` vs `Pratonton PEQ 10-Band`) routed through real Web Audio nodes (loudness-matched) for both music and sweep playback.
- **AutoEq `.txt` Exact Syntax (`formatter.ts`):**
  ```text
  Preamp: -4.2 dB
  Filter 1: ON LSC Fc 105 Hz Gain 3.2 dB Q 0.71
  Filter 2: ON PK Fc 2500 Hz Gain -1.8 dB Q 1.00
  Filter 3: ON PK Fc 7800 Hz Gain -3.5 dB Q 6.00
  Filter 4: ON PK Fc 9400 Hz Gain 2.0 dB Q 3.00
  ```
  If flat (`0` bands), output `Preamp: 0.0 dB` with no empty filter lines. Include 1-tap **Salin PEQ** (clipboard), **Muat Turun `.txt`**, and **Wavelet GraphicEQ `.txt`** (127-band curve from the exact selected mode, peak shifted `<= 0.0 dB`).

### G. Blind A/B Verification Gate
- Before saving a session to `My Sound`, present a **randomized Blind A/B Gate** (`Pilihan A` vs `Pilihan B` randomly masking `JM-1 Base` vs `Tuned` — 3 quick trials or fast confirm):
  - Consistently selecting `Tuned` (`>= 2/3`) saves with `qualityWeight = 1.0`.
  - Selecting `JM-1 Base` offers saving pure neutral (`Layer A = 0`) as an authentic preference datapoint (`qualityWeight = 1.0`).
  - Skipping blind verification saves with lower weight (`qualityWeight = 0.5`).

### H. "My Sound" Aggregation & Confidence Engine (`mysound.ts`)
- Compute truthful realized curves (do NOT average raw sliders alone, and do NOT weight by `listeningTrimDb`):
  - `EffectiveFR(f) = normalize1kHz(RawFR(f) + H_Layer0(f) + H_LayerA(f))` — excludes Layer B.
  - `PersonalDelta(f) = EffectiveFR(f) - BaseTarget(f)`
- **IEM-Level Deduplication:** Each unique `iemId` contributes **1 consolidated confirmed profile** (latest `confirmedAt`). Testing 1 IEM 50 times must not outweigh other IEMs.
- **Confidence Band** per frequency within the same `rigType`:
  - `'high'`: `N >= 3` IEMs and weighted `sigma(f) <= 2.0 dB`
  - `'medium'`: `N >= 2` IEMs and weighted `sigma(f) <= 3.5 dB`
  - `'low'`: `N < 2` or weighted `sigma(f) > 3.5 dB`
- `mySound = normalize1kHz(baseTarget + meanDelta)`.
- **New IEM AutoEQ:** Dampen corrections where confidence is low (`computeDampenedTarget`: e.g., `0.6` for medium, `0.25` or `0.0` for low when `N < 2`), preserve `> 5.5 kHz` safety caps, and pass through the same `<= 10`-band Personal PEQ consolidator.

### I. Backup/Restore
- Single local JSON export/import of entire IndexedDB state (IEM FRs, rigs, `listeningTrimDb`, Layer 0/A/B Peak & Dip state, `tunedAtLayerA` snapshots, generated Personal PEQs, My Sound history).

---

## 4. Dark OLED Mobile-First UI/UX Rules (Apple Jobs-Era Discipline)
- **Strict Dark Palette:**
  - Canvas `#000000` | Surface 1 `#121316` | Surface 2 `#1C1E22`
  - Hairline border `rgba(255,255,255,0.08)`
  - Primary text `#F5F5F7` | Muted text `#8E929B`
  - Single primary accent `#0A84FF` | Caution `#FF9F0A` (sparse, e.g. Peak cut pill / headroom warning) | Verified `#30D158` (sparse)
- **Typography:** `-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif`. Tight display tracking (`-0.02em`), crisp weight contrast. Reserve `tabular-nums` for `Personal PEQ` / `My Sound` / `Peak & Dip` views only.
- **Smartphone Viewport & Thumb Zone:**
  - App shell uses `h-[100dvh] overflow-hidden` with `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)`.
  - `index.html` sets `viewport-fit=cover`, `theme-color="#000000"`, and dark background on `html/body` to avoid white flash.
  - **Bottom 3-Tab Navigation Only:** `Laras` · `IEM` · `My Sound` (blurred dark bar `backdrop-blur-xl bg-[#0B0C0F]/80`). Settings sit behind one clean top-right gear icon.
  - **Laras (Tune) Layout:** Passive top 35% (IEM name, subtle `Asas JM-1` pill, track info, slim `2–3px` `Master Volume` slider with speaker icons underneath the progress bar/title, Smart Loop pills). Active bottom 65% (4 thick thumb-friendly sliders, `min-h-[60px]`, `48px` touch hit target, `touch-action: none` on slider drag rails, subtle bottom `Semak Peak & Dip` link + primary `Sahkan Bunyi` button). Keep the volume bar visually subordinate to the 4 tuning sliders so users do not confuse it with `Bass`.
  - **Peak & Dip Sheet:** Accessible slim `Master Volume` slider (plus optional safe `Paras Sweep` offset), clean thumb scrubber, 3-pill tone toggle (`Warble` | `1/3 Oct` | `Sine`), `Banding Jiran` button, dual tactile actions (`Potong Peak` and `Isi Dip`), `Sebelum vs Selepas` music check toggle, concise pill list of active cuts/fills (`<= 10`), inline double-boost hint when relevant, and headroom/preamp badge when a Dip boost lowers preamp below `-6.0 dB`.
  - **Personal PEQ Card (in IEM Result / Detail & Peak & Dip Sheet):** Crisp dark card showing band counter pill (`7/10 Band` or `10/10 Band`), Preamp, optional segmented switcher (`Penuh` | `Laras` | `Peak/Dip` — rendered ONLY when Layer B filters exist), `Pratonton PEQ 10-Band` toggle, compact row table with subtle `Peak`/`Dip` tags, and 1-tap `Salin PEQ` / `Eksport .txt`.
- **Blind-by-Default Rule:** Zero FR graphs, zero dB readouts (including on the `Master Volume` bar), zero Hz/Q/PEQ tables on the main `Laras` screen during active tuning.
- **Language:** Natural **Bahasa Melayu** UI (keeping clear audio terms like *JM-1, PEQ, Peak, Dip, Bass, Vokal, Air, AutoEQ, Preamp, Gain, Q, Warble, Sine*) stored in a clean i18n dictionary.

---

## 5. Execution Standards for AI Agent
1. **Pure Math First:** Build and test `/src/dsp/` (including `consolidator.ts` enforcing `bands.length <= 10` across all 3 modes, preserving both narrow Peak cuts and conservative Dip boosts, and recalculating Preamp accurately after boosts) with `vitest run` before assembling React views.
2. **Verify Shared Routing & Engine-Only Volume:** Ensure the `Peak & Dip` generator (warble, 1/3-octave noise, sine, neighbor reference) runs through active `Layer 0 + Layer A` (plus `Layer B` toggles), `Auto-Preamp` protects boosted Dip and Layer A bands, `Layer B`-only bypass works accurately, and `Master Volume` (`-40 dB` to `0 dB` log, mute at left) sits strictly before the hard limiter without leaking into exported PEQ or `My Sound`.
3. **No Mocked DSP:** Implement genuine RBJ biquad math, log interpolation, FFT Smart Loop segmentation, RMS track loudness normalization, AutoEQ fitting, and joint residual optimization.
4. **No Feature Creep:** Do NOT add a 7-band/10-band graphic slider drawer, dynamic ISO 226 loudness curves, or cloud integrations. Keep the 4-control tuning philosophy intact.
5. **Custom Target Flexibility:** Allow users to inspect or replace the built-in `JM-1 DF` reference `.txt` inside the Settings sheet.
6. **Build Checks:** After each phase, run `npm run typecheck`, `npm test`, and `npm run build` and confirm all pass before advancing.

- **User-Provided JM-1 Target:** Use the exact JM-1 target file provided by the user in `src/dsp/targets/` (loaded via Vite `?raw`, `isPlaceholder: false` for its matching `rigType`). Distinguish `targetKind: 'raw_df'` (apply `-1.0 dB/oct tilt` + `+2.0 dB` bass shelf at `105 Hz`, `Q 0.707`) from `targetKind: 'final_base_target'` (use as-is after `1 kHz = 0 dB` normalization — do NOT apply tilt/bass twice). Keep unmatched `rigType` slots isolated and flagged as needing a matching reference file.

