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

export type SweepToneMode = 'warble' | 'thirdOctNoise' | 'sine';
export type NeighborMode = 'lowerHalfOct' | 'upperHalfOct' | 'ref1k';

export const DEFAULT_SWEEP_BASE_DBFS = -28;
export const DEFAULT_SWEEP_MAX_PEAK_DBFS = -1.0;
export const DEFAULT_SWEEP_FADE_MS = 50;

export const SWEEP_OFFSET_MIN_DB = 0;
export const SWEEP_OFFSET_MAX_DB = 12;

export const SWEEP_MIN_FC = 20;
export const SWEEP_MAX_FC = 16000;

export const SWEEP_DEFAULT_MIN_FC = 4000;
export const SWEEP_DEFAULT_MAX_FC = 12000;

/**
 * Converts a dBFS value to linear amplitude.
 */
export function dbfsToLinear(dbfs: number): number {
  if (!Number.isFinite(dbfs)) return 0;
  return Math.pow(10, dbfs / 20);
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
 * Computes the local neighbor reference frequency (`Banding Jiran`):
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

interface BpfCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * RBJ constant-0-dB-peak-gain 2nd-order bandpass filter coefficients.
 */
function computeRbjBandpass(fcHz: number, q: number, sampleRate: number): BpfCoeffs {
  const safeFc = Math.min(Math.max(fcHz, 20), sampleRate * 0.46);
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(q, 0.25));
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
 * Generates pink-weighted 1/3-octave narrowband noise centered at `fcHz`:
 *   deterministic PRNG -> Paul Kellet pinking filter (-3 dB/oct)
 *   -> 2 cascaded RBJ 2nd-order bandpass stages (effective -3 dB BW ≈ 1/3 octave)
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

  // Single 2nd-order BPF for 1/3 octave has Q ≈ 4.318;
  // for 2 cascaded identical stages, Q_stage = Q_1 * sqrt(sqrt(2) - 1) ≈ 2.779
  // yields an effective combined -3 dB bandwidth of ~1/3 octave with clean -24 dB/oct skirts.
  const qOneThirdOct = 1 / (2 * Math.sinh((Math.LN2 / 2) * (1 / 3)));
  const qPerStage = qOneThirdOct * Math.sqrt(Math.SQRT2 - 1);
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
