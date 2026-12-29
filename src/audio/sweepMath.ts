/**
 * Pure TypeScript synthesis & safety math for Post-EQ Peak & Dip test signals:
 *  - Warble tone (FM ±6% default)
 *  - Pink-weighted 1/3-octave narrowband noise (Paul Kellet pink + cascaded RBJ bandpass)
 *  - Pure sine wave
 *  - Banding Jiran (neighbor reference frequency: ±1/2 octave or 1 kHz)
 *  - Strict -28 dBFS RMS calibration, -1.0 dBFS peak guard, and 50 ms raised-cosine fades
 *
 * Zero DOM or Web Audio runtime dependencies — directly unit-testable in Vitest.
 */

import { fftRadix2 } from './smartLoopMath.ts';

export type SweepToneMode = 'sine' | 'warble' | 'thirdOctNoise';
export type SweepChannelMode = 'stereo' | 'left' | 'right';
export type NeighborMode = 'lowerHalfOct' | 'upperHalfOct' | 'ref1k';
export type NeighborAbcPhase = 'A' | 'B' | 'C' | 'gap';

export interface NeighborAbcFreqs {
  aHz: number;
  bHz: number;
  cHz: number;
  usedMarkers: boolean;
}

export const DEFAULT_SWEEP_BASE_DBFS = -28;
export const DEFAULT_SWEEP_MAX_PEAK_DBFS = -1.0;
export const DEFAULT_SWEEP_FADE_MS = 50;

export const SWEEP_OFFSET_MIN_DB = 0;
export const SWEEP_OFFSET_MAX_DB = 12;

export const SWEEP_MIN_FC = 20;
export const SWEEP_MAX_FC = 16000;

export const SWEEP_DEFAULT_MIN_FC = 4000;
export const SWEEP_DEFAULT_MAX_FC = 12000;

const SIXTH_OCTAVE_RATIO = Math.pow(2, 1 / 6);

/**
 * Converts a dBFS value to linear amplitude.
 */
export function dbfsToLinear(dbfs: number): number {
  if (!Number.isFinite(dbfs)) return 0;
  return Math.pow(10, dbfs / 20);
}

/**
 * RBJ digital frequency-warped bandwidth-to-Q conversion:
 *   1 / Q = 2 * sinh((ln(2) / 2) * BW * (w0 / sin(w0)))
 */
export function bwOctavesToDigitalQ(
  fcHz: number,
  bwOctaves: number,
  sampleRate: number = 48000,
): number {
  if (!Number.isFinite(fcHz) || fcHz <= 0 || !Number.isFinite(bwOctaves) || bwOctaves <= 0) {
    return 1.0;
  }
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const safeFc = Math.min(Math.max(fcHz, 1), safeSr * 0.49);
  const w0 = (2 * Math.PI * safeFc) / safeSr;
  const sinW0 = Math.sin(w0);
  const warp = sinW0 > 1e-12 ? w0 / sinW0 : 1.0;
  const invQ = 2 * Math.sinh((Math.LN2 / 2) * bwOctaves * warp);
  if (!Number.isFinite(invQ) || invQ <= 1e-12) {
    return 100;
  }
  return 1 / invQ;
}

/**
 * Computes root-mean-square (RMS) amplitude of a PCM buffer.
 */
export function computeRms(samples: Float32Array): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const s = samples[i] ?? 0;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / n);
}

/**
 * Computes RMS level in dBFS of a PCM buffer.
 */
export function computeRmsDb(samples: Float32Array): number {
  const rms = computeRms(samples);
  return rms <= 1e-12 ? -Infinity : 20 * Math.log10(rms);
}

/**
 * Computes the peak absolute amplitude in dBFS of a PCM buffer.
 */
export function computePeakDb(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i] ?? 0);
    if (a > peak) peak = a;
  }
  return peak <= 1e-12 ? -Infinity : 20 * Math.log10(peak);
}

/**
 * Clamps optional Paras Sweep offset strictly to the safe bounded range [0, +12 dB].
 */
export function clampSweepOffsetDb(offsetDb: number): number {
  if (!Number.isFinite(offsetDb)) return 0;
  return Math.min(Math.max(offsetDb, SWEEP_OFFSET_MIN_DB), SWEEP_OFFSET_MAX_DB);
}

/**
 * Computes Banding Jiran `A -> B -> C` reference frequencies:
 *  - A: `0.95 * fLow` (fallback `fc * 2^(-1/6)` when markers are not set)
 *  - B: `fc` (center peak/dip frequency)
 *  - C: `1.05 * fHigh` (fallback `fc * 2^(+1/6)` when markers are not set)
 * All frequencies are clamped cleanly to `[20, 16000]` Hz.
 */
export function computeAbcNeighborFreqs(
  fcHz: number,
  startHz?: number | null,
  endHz?: number | null,
  q?: number | null,
): NeighborAbcFreqs {
  const clampedFc = Math.min(Math.max(fcHz, SWEEP_MIN_FC), SWEEP_MAX_FC);

  const hasFiniteBounds =
    startHz !== undefined &&
    startHz !== null &&
    endHz !== undefined &&
    endHz !== null &&
    Number.isFinite(startHz) &&
    Number.isFinite(endHz) &&
    startHz >= SWEEP_MIN_FC &&
    startHz <= SWEEP_MAX_FC &&
    endHz >= SWEEP_MIN_FC &&
    endHz <= SWEEP_MAX_FC &&
    Math.abs(startHz - endHz) > 1e-6;

  if (hasFiniteBounds) {
    const fLow = Math.min(startHz, endHz);
    const fHigh = Math.max(startHz, endHz);
    const bwOctaves = Math.log2(fHigh / fLow);
    const bracketsCenter = fLow < clampedFc && clampedFc < fHigh;
    const validBandwidth =
      Number.isFinite(bwOctaves) && bwOctaves >= 0.03 && bwOctaves <= 2.0;

    if (bracketsCenter && validBandwidth) {
      const rawA = Math.min(SWEEP_MAX_FC, Math.max(SWEEP_MIN_FC, fLow * 0.95));
      const rawC = Math.min(SWEEP_MAX_FC, Math.max(SWEEP_MIN_FC, fHigh * 1.05));
      const aHz = Math.round(rawA);
      const bHz = Math.round(clampedFc);
      const cHz = Math.round(rawC);
      if (aHz < bHz && bHz < cHz) {
        return {
          aHz,
          bHz,
          cHz,
          usedMarkers: true,
        };
      }
    }
  }

  // Fallback: scale neighbor ratio to resonance bandwidth when Q is known, otherwise ±1/6 octave
  let ratio = SIXTH_OCTAVE_RATIO;
  if (q !== undefined && q !== null && Number.isFinite(q) && q > 0) {
    const bwOct = (2 * Math.asinh(1 / (2 * Math.max(0.5, q)))) / Math.LN2;
    const halfBwRatio = Math.pow(2, bwOct / 2) * 1.05;
    // Keep neighbors close enough to remain perceptually comparable while outside the main peak
    ratio = Math.min(Math.pow(2, 1 / 3), Math.max(Math.pow(2, 1 / 8), halfBwRatio));
  }

  const aHz = Math.max(SWEEP_MIN_FC, clampedFc / ratio);
  const cHz = Math.min(SWEEP_MAX_FC, clampedFc * ratio);
  return {
    aHz: Math.round(aHz),
    bHz: Math.round(clampedFc),
    cHz: Math.round(cHz),
    usedMarkers: false,
  };
}

/**
 * Computes the local neighbor reference frequency (legacy ±1/2 octave helper preserved for tests):
 *  - `'lowerHalfOct'`: fc / sqrt(2), clamped to [20, 16000] (flips upper if fc already at 20 Hz floor)
 *  - `'upperHalfOct'`: fc * sqrt(2), clamped to [20, 16000] (flips lower if fc already near 16 kHz ceiling)
 *  - `'ref1k'`: 1000 Hz
 */
export function computeNeighborFreq(fcHz: number, mode: NeighborMode): number {
  if (mode === 'ref1k') {
    return 1000;
  }

  const clampedFc = Math.min(Math.max(fcHz, SWEEP_MIN_FC), SWEEP_MAX_FC);

  if (mode === 'lowerHalfOct') {
    if (clampedFc <= SWEEP_MIN_FC * 1.05) {
      return Math.min(SWEEP_MAX_FC, clampedFc * Math.SQRT2);
    }
    return Math.max(SWEEP_MIN_FC, clampedFc / Math.SQRT2);
  }

  // mode === 'upperHalfOct'
  if (clampedFc >= SWEEP_MAX_FC * 0.96) {
    return Math.max(SWEEP_MIN_FC, clampedFc / Math.SQRT2);
  }
  return Math.min(SWEEP_MAX_FC, clampedFc * Math.SQRT2);
}

/**
 * Applies a raised-cosine (Hann) fade-in and fade-out of `fadeMs` (default 50 ms)
 * so buffer endpoints start and end cleanly at exact 0.0.
 */
export function applyEdgeFade(
  samples: Float32Array,
  sampleRate: number,
  fadeMs: number = DEFAULT_SWEEP_FADE_MS,
): Float32Array {
  const out = new Float32Array(samples);
  const n = out.length;
  if (n <= 1 || fadeMs <= 0 || sampleRate <= 0) {
    return out;
  }

  const requestedSamples = Math.round((sampleRate * fadeMs) / 1000);
  const fadeSamples = Math.min(Math.floor(n / 2), Math.max(2, requestedSamples));
  const denom = fadeSamples - 1;

  for (let i = 0; i < fadeSamples; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / denom));
    out[i] = (out[i] ?? 0) * w;
    out[n - 1 - i] = (out[n - 1 - i] ?? 0) * w;
  }

  return out;
}

/**
 * Scales a PCM buffer to `targetRmsDb` while strictly capping sample peaks at `maxPeakDb` (-1.0 dBFS).
 */
export function normalizeBufferToRmsDb(
  samples: Float32Array,
  targetRmsDb: number,
  maxPeakDb: number = DEFAULT_SWEEP_MAX_PEAK_DBFS,
): Float32Array {
  const out = new Float32Array(samples.length);
  const currentRms = computeRms(samples);
  if (currentRms <= 1e-12) {
    return out;
  }

  let currentPeak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i] ?? 0);
    if (a > currentPeak) currentPeak = a;
  }

  const targetRmsLin = dbfsToLinear(targetRmsDb);
  const maxPeakLin = dbfsToLinear(maxPeakDb);

  let scale = targetRmsLin / currentRms;
  if (currentPeak * scale > maxPeakLin && currentPeak > 0) {
    scale = maxPeakLin / currentPeak;
  }

  for (let i = 0; i < samples.length; i++) {
    out[i] = (samples[i] ?? 0) * scale;
  }

  return out;
}

/**
 * Deterministic Mulberry32 PRNG returning values in [-1, 1].
 */
function createSeededNoise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return u * 2 - 1;
  };
}

export interface BpfCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * RBJ constant-0-dB-peak-gain 2nd-order bandpass filter coefficients.
 */
export function computeRbjBandpass(fcHz: number, q: number, sampleRate: number): BpfCoeffs {
  const safeFc = Math.min(Math.max(fcHz, 20), sampleRate * 0.46);
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(q, 0.1));
  const a0 = 1 + alpha;

  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Exact digital power response |H(e^{j*w})|^2 of a single RBJ bandpass stage at `freqHz`.
 */
export function computeRbjBandpassMagSq(
  coeffs: BpfCoeffs,
  freqHz: number,
  sampleRate: number,
): number {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = 2 * cosW * cosW - 1;
  const sin2W = 2 * sinW * cosW;

  const numRe = coeffs.b0 + coeffs.b1 * cosW + coeffs.b2 * cos2W;
  const numIm = -(coeffs.b1 * sinW + coeffs.b2 * sin2W);
  const denRe = 1 + coeffs.a1 * cosW + coeffs.a2 * cos2W;
  const denIm = -(coeffs.a1 * sinW + coeffs.a2 * sin2W);

  const numSq = numRe * numRe + numIm * numIm;
  const denSq = denRe * denRe + denIm * denIm;
  return denSq > 1e-30 ? numSq / denSq : 0;
}

/**
 * Measures the exact combined -3 dB digital bandwidth (in octaves) of 2 identical
 * cascaded RBJ bandpass stages with per-stage `qPerStage` centered at `fcHz`.
 * For 2 cascaded stages, combined power is |H1|^4, so the -3 dB points occur at
 * |H1|^4 = 0.5 (i.e. |H1|^2 = 1 / sqrt(2), -1.505 dB per stage).
 */
export function measureTwoStageBandpassBandwidthOctaves(
  fcHz: number,
  qPerStage: number,
  sampleRate: number,
): number {
  const safeFc = Math.min(Math.max(fcHz, 20), sampleRate * 0.46);
  const coeffs = computeRbjBandpass(safeFc, qPerStage, sampleRate);
  const halfPowerSingleStage = Math.SQRT1_2; // |H1|^2 = 1/sqrt(2) => |H1|^4 = 0.5 (-3 dB)
  const nyquist = sampleRate * 0.5;

  // Binary search lower -3 dB frequency in (0, safeFc)
  let loMin = 1e-3;
  let loMax = safeFc;
  for (let iter = 0; iter < 48; iter++) {
    const mid = 0.5 * (loMin + loMax);
    if (computeRbjBandpassMagSq(coeffs, mid, sampleRate) < halfPowerSingleStage) {
      loMin = mid;
    } else {
      loMax = mid;
    }
  }
  const fLow = 0.5 * (loMin + loMax);

  // Binary search upper -3 dB frequency in (safeFc, nyquist)
  let hiMin = safeFc;
  let hiMax = nyquist - 1e-3;
  for (let iter = 0; iter < 48; iter++) {
    const mid = 0.5 * (hiMin + hiMax);
    if (computeRbjBandpassMagSq(coeffs, mid, sampleRate) > halfPowerSingleStage) {
      hiMin = mid;
    } else {
      hiMax = mid;
    }
  }
  const fHigh = 0.5 * (hiMin + hiMax);

  return Math.log2(fHigh / fLow);
}

/**
 * Solves the exact per-stage Q for 2 identical cascaded RBJ bandpass filters so their
 * combined digital -3 dB bandwidth matches `targetBwOctaves` (e.g. 1/3 octave = 0.3333 oct)
 * accurately across 2 kHz..16 kHz at 44.1 kHz, 48 kHz, and 96 kHz sample rates.
 */
export function solveTwoStageBandpassStageQ(
  fcHz: number,
  targetBwOctaves: number = 1 / 3,
  sampleRate: number = 48000,
): number {
  const safeFc = Math.min(Math.max(fcHz, 20), sampleRate * 0.46);
  // Seed from digital-warped single-stage Q scaled by the 2nd-order cascade factor sqrt(sqrt(2)-1)
  const q1Digital = bwOctavesToDigitalQ(safeFc, targetBwOctaves, sampleRate);
  const seed = Math.max(0.2, q1Digital * Math.sqrt(Math.SQRT2 - 1));

  // Bracket target bandwidth (bandwidth decreases monotonically as Q increases)
  let qLow = Math.max(0.15, seed * 0.4);
  let qHigh = Math.max(seed * 2.5, qLow + 1.0);

  while (measureTwoStageBandpassBandwidthOctaves(safeFc, qLow, sampleRate) < targetBwOctaves && qLow > 0.1) {
    qLow *= 0.5;
  }
  while (measureTwoStageBandpassBandwidthOctaves(safeFc, qHigh, sampleRate) > targetBwOctaves && qHigh < 200) {
    qHigh *= 2.0;
  }

  for (let iter = 0; iter < 40; iter++) {
    const qMid = 0.5 * (qLow + qHigh);
    const bw = measureTwoStageBandpassBandwidthOctaves(safeFc, qMid, sampleRate);
    if (bw > targetBwOctaves) {
      qLow = qMid;
    } else {
      qHigh = qMid;
    }
  }

  return 0.5 * (qLow + qHigh);
}

/**
 * Generates pink-weighted 1/3-octave narrowband noise centered at `fcHz`:
 *   deterministic PRNG -> Paul Kellet pinking filter (-3 dB/oct)
 *   -> 2 cascaded RBJ 2nd-order bandpass stages calibrated against the exact digital
 *      combined -3 dB bandwidth (1/3 octave across 44.1 / 48 / 96 kHz)
 *   -> DC removal -> 50 ms raised-cosine fade -> strict -28 dBFS RMS normalization (peak <= -1 dBFS).
 */
export function generatePinkNarrowbandNoise(
  fcHz: number,
  sampleRate: number,
  durationSec: number,
  seed: number = 1337,
  fadeMs: number = DEFAULT_SWEEP_FADE_MS,
): Float32Array {
  const numSamples = Math.max(1, Math.round(sampleRate * durationSec));
  const warmup = Math.min(4096, Math.max(512, Math.round(sampleRate * 0.08)));
  const totalSamples = numSamples + warmup;

  const nextWhite = createSeededNoise(seed);

  // Calibrate exact per-stage Q for 2-stage digital RBJ bandpass cascade = 1/3 octave (-3 dB)
  const qPerStage = solveTwoStageBandpassStageQ(fcHz, 1 / 3, sampleRate);
  const bpf = computeRbjBandpass(fcHz, qPerStage, sampleRate);

  // Paul Kellet pinking filter state
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  // Cascaded Direct Form II Transposed bandpass states (2 stages)
  let s1z1 = 0;
  let s1z2 = 0;
  let s2z1 = 0;
  let s2z2 = 0;

  const raw = new Float32Array(numSamples);
  let meanSum = 0;

  for (let i = 0; i < totalSamples; i++) {
    const white = nextWhite();

    // Paul Kellet pink filter (-3 dB/oct approximation accurate to ±0.05 dB)
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;

    // Stage 1 BPF
    const y1 = bpf.b0 * pink + s1z1;
    s1z1 = bpf.b1 * pink - bpf.a1 * y1 + s1z2;
    s1z2 = bpf.b2 * pink - bpf.a2 * y1;

    // Stage 2 BPF
    const y2 = bpf.b0 * y1 + s2z1;
    s2z1 = bpf.b1 * y1 - bpf.a1 * y2 + s2z2;
    s2z2 = bpf.b2 * y1 - bpf.a2 * y2;

    if (i >= warmup) {
      const idx = i - warmup;
      raw[idx] = y2;
      meanSum += y2;
    }
  }

  // Remove residual DC offset
  const dc = meanSum / numSamples;
  for (let i = 0; i < numSamples; i++) {
    raw[i] = (raw[i] ?? 0) - dc;
  }

  const faded = applyEdgeFade(raw, sampleRate, fadeMs);
  return normalizeBufferToRmsDb(faded, DEFAULT_SWEEP_BASE_DBFS, DEFAULT_SWEEP_MAX_PEAK_DBFS);
}

/**
 * Generates a phase-continuous FM warble tone:
 *   f(t) = fcHz * (1 + depthRatio * sin(2*pi * rateHz * t))
 * Normalized strictly to -28 dBFS RMS with 50 ms raised-cosine edge fades.
 */
export function generateWarbleTone(
  fcHz: number,
  sampleRate: number,
  durationSec: number,
  depthRatio: number = 0.06,
  rateHz: number = 6,
  fadeMs: number = DEFAULT_SWEEP_FADE_MS,
): Float32Array {
  const numSamples = Math.max(1, Math.round(sampleRate * durationSec));
  const raw = new Float32Array(numSamples);

  const safeFc = Math.min(Math.max(fcHz, SWEEP_MIN_FC), sampleRate * 0.45);
  const safeDepth = Math.min(Math.max(depthRatio, 0), 0.15);
  const twoPi = 2 * Math.PI;
  let phase = 0;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const instFreq = Math.min(
      sampleRate * 0.47,
      Math.max(10, safeFc * (1 + safeDepth * Math.sin(twoPi * rateHz * t))),
    );
    raw[i] = Math.sin(phase);
    phase += (twoPi * instFreq) / sampleRate;
    if (phase > twoPi) {
      phase -= twoPi * Math.floor(phase / twoPi);
    }
  }

  const faded = applyEdgeFade(raw, sampleRate, fadeMs);
  return normalizeBufferToRmsDb(faded, DEFAULT_SWEEP_BASE_DBFS, DEFAULT_SWEEP_MAX_PEAK_DBFS);
}

/**
 * Generates a pure sine wave normalized strictly to -28 dBFS RMS with 50 ms raised-cosine fades.
 */
export function generatePureSine(
  fcHz: number,
  sampleRate: number,
  durationSec: number,
  fadeMs: number = DEFAULT_SWEEP_FADE_MS,
): Float32Array {
  const numSamples = Math.max(1, Math.round(sampleRate * durationSec));
  const raw = new Float32Array(numSamples);

  const safeFc = Math.min(Math.max(fcHz, SWEEP_MIN_FC), sampleRate * 0.46);
  const phaseStep = (2 * Math.PI * safeFc) / sampleRate;

  for (let i = 0; i < numSamples; i++) {
    raw[i] = Math.sin(phaseStep * i);
  }

  const faded = applyEdgeFade(raw, sampleRate, fadeMs);
  return normalizeBufferToRmsDb(faded, DEFAULT_SWEEP_BASE_DBFS, DEFAULT_SWEEP_MAX_PEAK_DBFS);
}

// Periodic complex-envelope 1/3-octave band-limited pink noise wavetable constants
// (technique inspired by unveil-eq pink.ts, MIT License, calibrated to 1/3-octave IEC bandwidth).
export const PINK_WAVETABLE_HALF_WIDTH_OCT = 1 / 6; // ±1/6 oct = 1/3 octave total -3 dB width
export const PINK_WAVETABLE_SHOULDER_LIMIT = Math.pow(2, 1.5 * PINK_WAVETABLE_HALF_WIDTH_OCT); // 2^(1/4) ≈ 1.1892
export const PINK_WAVETABLE_STRIDE = 16; // 16 samples per nominal carrier cycle
export const PINK_WAVETABLE_CYCLES = 16384; // 16384 cycles => ~2.1s seamless loop @ 7.8 kHz

let cachedPinkThirdOctWavetable: Float32Array | null = null;

/**
 * Synthesizes a seamless, strictly periodic 1/3-octave band-limited pink noise wavetable
 * calibrated to -28 dBFS RMS (peak <= -1.0 dBFS).
 *
 * Because the wavetable is naturally periodic with `PINK_WAVETABLE_STRIDE` samples per
 * nominal carrier cycle, changing its `AudioBufferSourceNode.playbackRate` sweeps the
 * 1/3-octave constant-Q band smoothly across 20 Hz..16 kHz with 0 buffer rebuilds.
 */
export function buildPeriodicThirdOctPinkWavetable(): Float32Array {
  const cycles = PINK_WAVETABLE_CYCLES;
  const stride = PINK_WAVETABLE_STRIDE;
  const size = cycles; // Envelope FFT length (max baseband bin ~3100 << size/2 = 8192)
  const mask = size - 1;
  const halfWidth = PINK_WAVETABLE_HALF_WIDTH_OCT;
  const limit = PINK_WAVETABLE_SHOULDER_LIMIT;

  const re = new Float64Array(size);
  const im = new Float64Array(size);

  const low = Math.ceil(cycles / limit);
  const high = Math.floor(cycles * limit);
  let seed = 0x37a36b19;

  for (let k = low; k <= high; k++) {
    // Cosine power taper hits exact -3.01 dB (half power) at ±1/6 octave (offset = 1),
    // then smooth cubic Hermite rolloff reaches 0 at ±1/4 octave (offset = 1.5).
    const offset = Math.abs(Math.log2(k / cycles)) / halfWidth;
    if (offset >= 1.5) continue;
    const t = Math.min(1, 2 * (1.5 - offset));
    const taper = Math.cos((Math.PI / 4) * offset) * t * t * (3 - 2 * t);
    // 1/sqrt(k) amplitude => 1/k pink power spectrum across the passband
    const amplitude = taper / Math.sqrt(k);

    // Deterministic Xorshift32 phase so repeated sessions & A/B/C share identical texture
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const phase = (seed * Math.PI) / 0x80000000;
    const binIdx = (k - cycles) & mask;
    re[binIdx] = amplitude * Math.cos(phase);
    im[binIdx] = amplitude * Math.sin(phase);
  }

  // Inverse complex FFT via conjugate -> forward FFT -> conjugate
  for (let i = 0; i < size; i++) {
    im[i] = -im[i]!;
  }
  fftRadix2(re, im);
  for (let i = 0; i < size; i++) {
    im[i] = -im[i]!;
  }

  // Cubic Catmull-Rom interpolate the slow baseband envelope onto `stride` samples/cycle
  // and modulate onto the quadrature carrier cos/sin.
  const out = new Float32Array(stride * cycles);
  const cosTable = new Float64Array(stride);
  const sinTable = new Float64Array(stride);
  for (let p = 0; p < stride; p++) {
    const angle = (2 * Math.PI * p) / stride;
    cosTable[p] = Math.cos(angle);
    sinTable[p] = Math.sin(angle);
  }

  let meanSum = 0;
  for (let i = 0; i < size; i++) {
    const a = (i - 1) & mask;
    const b = (i + 1) & mask;
    const c = (i + 2) & mask;

    const ra = re[a]!;
    const ri = re[i]!;
    const rb = re[b]!;
    const rc = re[c]!;
    const ia = im[a]!;
    const ii = im[i]!;
    const ib = im[b]!;
    const ic = im[c]!;

    const baseN = i * stride;
    for (let j = 0; j < stride; j++) {
      const t = j / stride;
      const u = 1 - t;
      const s = t * u * 0.5;
      const wa = -u * s;
      const wb = u + (2 - 3 * t) * s;
      const wc = t + (3 * t - 1) * s;
      const wd = -t * s;

      const x = wa * ra + wb * ri + wc * rb + wd * rc;
      const y = wa * ia + wb * ii + wc * ib + wd * ic;
      const sample = x * cosTable[j]! - y * sinTable[j]!;
      out[baseN + j] = sample;
      meanSum += sample;
    }
  }

  // Remove any tiny residual DC and calibrate strictly to -28 dBFS RMS (peak <= -1 dBFS)
  const dc = meanSum / out.length;
  for (let i = 0; i < out.length; i++) {
    out[i] = out[i]! - dc;
  }
  return normalizeBufferToRmsDb(out, DEFAULT_SWEEP_BASE_DBFS, DEFAULT_SWEEP_MAX_PEAK_DBFS);
}

/**
 * Returns the lazily-cached periodic 1/3-octave pink noise wavetable (computed once).
 */
export function getPeriodicThirdOctPinkWavetable(): Float32Array {
  if (!cachedPinkThirdOctWavetable) {
    cachedPinkThirdOctWavetable = buildPeriodicThirdOctPinkWavetable();
  }
  return cachedPinkThirdOctWavetable;
}

/**
 * Highest center frequency (Hz) whose upper 1/3-octave shoulder stays safely below
 * Nyquist (`0.5 * sampleRate`) without aliasing.
 */
export function pinkNoiseNyquistKnee(sampleRate: number): number {
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  return (safeSr * 0.5) / PINK_WAVETABLE_SHOULDER_LIMIT;
}

/**
 * Computes the exact `AudioBufferSourceNode.playbackRate` that centers the periodic
 * 1/3-octave pink noise wavetable at `fcHz` on a context running at `sampleRate`,
 * smoothly compressing above `pinkNoiseNyquistKnee(sampleRate)` so upper-band shoulders
 * never alias across Nyquist on 44.1 kHz or lower sample-rate outputs.
 */
export function pinkNoisePlaybackRate(fcHz: number, sampleRate: number): number {
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const clampedFc = Math.min(Math.max(fcHz, SWEEP_MIN_FC), SWEEP_MAX_FC);
  const knee = pinkNoiseNyquistKnee(safeSr);
  const maxSafeCenter = knee * 0.99;
  const effectiveHz =
    clampedFc <= knee ? clampedFc : Math.min(maxSafeCenter, (clampedFc + knee) * 0.5);
  return (effectiveHz * PINK_WAVETABLE_STRIDE) / safeSr;
}

