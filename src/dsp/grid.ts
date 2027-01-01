/**
 * Pure TypeScript 48-PPO logarithmic frequency grid and core DSP utilities.
 * Zero React, DOM, window, or Web Audio dependencies.
 */

export const DEFAULT_MIN_HZ = 20;
export const DEFAULT_MAX_HZ = 20000;
export const DEFAULT_PPO = 48;
export const DEFAULT_REF_HZ = 1000;

export interface InterpolationResult {
  spl: Float64Array;
  extrapolatedLow: boolean;
  extrapolatedHigh: boolean;
}

/**
 * Generates a logarithmic frequency grid: f_i = minHz * 2^(i / ppo) while <= maxHz,
 * and appends maxHz explicitly if it is not already the final point.
 */
export function createLogGrid(
  minHz: number = DEFAULT_MIN_HZ,
  maxHz: number = DEFAULT_MAX_HZ,
  ppo: number = DEFAULT_PPO,
): Float64Array {
  if (![minHz, maxHz, ppo].every(Number.isFinite) || minHz <= 0 || maxHz <= minHz || ppo <= 0) {
    throw new Error('Parameter grid frekuensi tidak sah.');
  }

  const points: number[] = [];
  const eps = 1e-9;

  for (let i = 0; ; i++) {
    const f = minHz * Math.pow(2, i / ppo);
    if (f > maxHz + eps) {
      break;
    }
    if (f >= maxHz - eps) {
      points.push(maxHz);
      break;
    }
    points.push(f);
  }

  const last = points[points.length - 1];
  if (last === undefined || last < maxHz - eps) {
    points.push(maxHz);
  }

  return Float64Array.from(points);
}

/**
 * Performs log2(f)-domain linear interpolation onto targetFreqs.
 * Clamps endpoints outside the measured frequency range and reports extrapolation flags.
 */
export function interpolateLogLinear(
  srcFreqs: ArrayLike<number>,
  srcSpl: ArrayLike<number>,
  targetFreqs: Float64Array,
): InterpolationResult {
  const n = srcFreqs.length;
  if (n === 0 || n !== srcSpl.length) {
    throw new Error('Tatasusunan frekuensi dan SPL sumber tidak sepadan atau kosong.');
  }

  const srcLog = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = srcFreqs[i] ?? 0;
    if (f <= 0 || !Number.isFinite(f)) {
      throw new Error('Frekuensi sumber mestilah nombor positif yang sah.');
    }
    srcLog[i] = Math.log2(f);
  }

  const out = new Float64Array(targetFreqs.length);
  const firstFreq = srcFreqs[0] ?? 0;
  const lastFreq = srcFreqs[n - 1] ?? 0;
  const firstSpl = srcSpl[0] ?? 0;
  const lastSpl = srcSpl[n - 1] ?? 0;

  let extrapolatedLow = false;
  let extrapolatedHigh = false;

  for (let i = 0; i < targetFreqs.length; i++) {
    const f = targetFreqs[i] ?? 0;
    if (f < firstFreq) {
      out[i] = firstSpl;
      extrapolatedLow = true;
      continue;
    }
    if (f > lastFreq) {
      out[i] = lastSpl;
      extrapolatedHigh = true;
      continue;
    }
    if (n === 1) {
      out[i] = firstSpl;
      continue;
    }

    // Binary search for largest index lo such that srcFreqs[lo] <= f
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      const midFreq = srcFreqs[mid] ?? 0;
      if (midFreq <= f) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const logF = Math.log2(f);
    const logLo = srcLog[lo] ?? 0;
    const logHi = srcLog[hi] ?? 0;
    const splLo = srcSpl[lo] ?? 0;
    const splHi = srcSpl[hi] ?? 0;
    const denom = logHi - logLo;

    if (denom <= 0) {
      out[i] = splLo;
    } else {
      const t = (logF - logLo) / denom;
      out[i] = splLo + t * (splHi - splLo);
    }
  }

  return { spl: out, extrapolatedLow, extrapolatedHigh };
}

/**
 * Normalizes an SPL curve so that the interpolated value at refHz (default 1000 Hz) equals 0 dB.
 */
export function normalizeAtFrequency(
  freqs: Float64Array,
  spl: Float64Array,
  refHz: number = DEFAULT_REF_HZ,
): Float64Array {
  const refProbe = new Float64Array([refHz]);
  const refVal = interpolateLogLinear(freqs, spl, refProbe).spl[0] ?? 0;

  const out = new Float64Array(spl.length);
  for (let i = 0; i < spl.length; i++) {
    const v = (spl[i] ?? 0) - refVal;
    out[i] = v === 0 ? 0 : v;
  }
  return out;
}

export const DEFAULT_MIDBAND_MIN_HZ = 200;
export const DEFAULT_MIDBAND_MAX_HZ = 3000;

/**
 * Computes the median of `values` across frequency bins within `[minHz, maxHz]`.
 * Used for outlier-resistant Midband Median FR alignment (200–3,000 Hz), which is immune
 * to both 1 kHz crossover dips/peaks and heavy V-shape bass shelves.
 * Returns 0 if fewer than `minBins` finite points fall inside the band.
 */
export function computeBandMedian(
  freqs: ArrayLike<number>,
  values: ArrayLike<number>,
  minHz: number = DEFAULT_MIDBAND_MIN_HZ,
  maxHz: number = DEFAULT_MIDBAND_MAX_HZ,
  minBins: number = 3,
): number {
  const n = Math.min(freqs.length, values.length);
  const sample: number[] = [];
  const eps = 1e-6;

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 0;
    const v = values[i] ?? NaN;
    if (f >= minHz - eps && f <= maxHz + eps && Number.isFinite(v)) {
      sample.push(v);
    }
  }

  if (sample.length < minBins) {
    return 0;
  }

  sample.sort((a, b) => a - b);
  const mid = sample.length >>> 1;
  const med =
    sample.length % 2 === 1
      ? sample[mid]!
      : 0.5 * (sample[mid - 1]! + sample[mid]!);
  return Object.is(med, -0) ? 0 : med;
}

/**
 * Applies Gaussian smoothing in the log2(f) domain.
 * octaveWidth specifies the Full Width at Half Maximum (FWHM) in octaves.
 */
export function smoothLogGaussian(
  freqs: Float64Array,
  spl: Float64Array,
  octaveWidth: number | ((hz: number) => number),
): Float64Array {
  const n = freqs.length;
  if (n !== spl.length) {
    throw new Error('Panjang frekuensi dan SPL tidak sepadan.');
  }
  if ((typeof octaveWidth === 'number' && octaveWidth <= 0) || n <= 1) {
    return new Float64Array(spl);
  }

  const logFreqs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    logFreqs[i] = Math.log2(freqs[i] ?? 1);
  }

  // Convert FWHM in octaves to Gaussian standard deviation sigma
  const fwhm = 2 * Math.sqrt(2 * Math.LN2);

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const width = typeof octaveWidth === 'number' ? octaveWidth : octaveWidth(freqs[i]!);
    if (!(width > 0 && Number.isFinite(width))) throw new Error('Invalid Gaussian width');
    const sigma = width / fwhm;
    const invTwoSigmaSq = 1 / (2 * sigma * sigma);
    const cutoff = 4 * sigma;
    const center = logFreqs[i] ?? 0;
    let weightSum = 0;
    let valueSum = 0;

    // Walk backward within cutoff
    for (let j = i; j >= 0; j--) {
      const d = center - (logFreqs[j] ?? 0);
      if (d > cutoff) break;
      const w = Math.exp(-d * d * invTwoSigmaSq);
      weightSum += w;
      valueSum += w * (spl[j] ?? 0);
    }

    // Walk forward within cutoff
    for (let j = i + 1; j < n; j++) {
      const d = (logFreqs[j] ?? 0) - center;
      if (d > cutoff) break;
      const w = Math.exp(-d * d * invTwoSigmaSq);
      weightSum += w;
      valueSum += w * (spl[j] ?? 0);
    }

    out[i] = weightSum > 0 ? valueSum / weightSum : (spl[i] ?? 0);
  }

  return out;
}

/**
 * Computes auto-preamp attenuation (dB) to prevent digital clipping.
 * Returns 0.0 if the peak positive gain is <= 0 dB; otherwise returns -maxPositiveGain - marginDb.
 */
export function computeAutoPreamp(
  responseDb: ArrayLike<number>,
  marginDb: number = 0.5,
): number {
  let maxPeak = -Infinity;
  for (let i = 0; i < responseDb.length; i++) {
    const v = responseDb[i] ?? -Infinity;
    if (v > maxPeak) {
      maxPeak = v;
    }
  }
  if (!Number.isFinite(maxPeak) || maxPeak <= 0) {
    return 0;
  }
  return -maxPeak - marginDb;
}

/**
 * Rounds a number cleanly to 1 decimal place, preventing -0.
 */
export function roundTo1Decimal(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Rounds a preamp value downward (towards -Infinity) onto `step` dB increments
 * so rounding NEVER hands back headroom (e.g. -6.01 dB at 0.1 dB step -> -6.1 dB;
 * -6.1 dB at 1.0 dB hardware step -> -7.0 dB). An epsilon guards exact grid points
 * so `-6.0` stays `-6.0` instead of stepping down to `-6.1`.
 */
export function floorToStep(value: number, step: number = 0.1): number {
  if (!Number.isFinite(value)) return 0;
  if (!Number.isFinite(step) || step <= 0) return Object.is(value, -0) ? 0 : value;
  const steps = Math.floor(value / step + 1e-9);
  const floored = Math.round(steps * step * 1e10) / 1e10;
  return Object.is(floored, -0) || floored === 0 ? 0 : floored;
}

/**
 * Estimates energy-averaged midband loudness shift (dB) across [lowHz, highHz]
 * (pink-noise-weighted RMS power average in log-frequency space) for A/B loudness matching.
 */
export function computeMidbandLoudnessDb(
  freqs: Float64Array,
  responseDb: ArrayLike<number>,
  lowHz: number = 200,
  highHz: number = 4000,
): number {
  const n = Math.min(freqs.length, responseDb.length);
  let powerSum = 0;
  let count = 0;

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 0;
    if (f >= lowHz && f <= highHz) {
      const db = responseDb[i] ?? 0;
      powerSum += Math.pow(10, db / 10);
      count++;
    }
  }

  if (count === 0) {
    return 0;
  }

  const meanPower = powerSum / count;
  const result = 10 * Math.log10(Math.max(meanPower, 1e-30));
  return Object.is(result, -0) ? 0 : result;
}

// Exact ITU-R BS.1770-4 K-weighting continuous-time prototype constants (matching libebur128)
const BS1770_SHELF_F0_HZ = 1681.974450955533;
const BS1770_SHELF_GAIN_DB = 3.999843853973347;
const BS1770_SHELF_Q = 0.7071752369554196;
const BS1770_SHELF_VH = Math.pow(10, BS1770_SHELF_GAIN_DB / 20);
const BS1770_SHELF_VB = Math.pow(BS1770_SHELF_VH, 0.4996667741545416);

const BS1770_RLB_F0_HZ = 38.13547087602444;
const BS1770_RLB_Q = 0.5003270373238773;

/**
 * Evaluates the exact continuous-time squared magnitude (power weight) |H_K(j*2*pi*f)|^2
 * of the two-stage ITU-R BS.1770-4 K-weighting filter at `freqHz`:
 *  - Stage 1: Acoustic head-diffraction high-shelf (+4.0 dB @ 1681.97 Hz, Q = 0.7072)
 *  - Stage 2: Revised Low-frequency B-weighting (RLB) high-pass (38.14 Hz, Q = 0.5003)
 */
export function computeKWeightingPower(freqHz: number): number {
  if (!Number.isFinite(freqHz) || freqHz <= 0) {
    return 0;
  }

  // Stage 1: 2nd-order pre-filter high-shelf
  const r = freqHz / BS1770_SHELF_F0_HZ;
  const r2 = r * r;
  const shelfNumRe = 1 - BS1770_SHELF_VH * r2;
  const shelfNumIm = (BS1770_SHELF_VB / BS1770_SHELF_Q) * r;
  const shelfDenRe = 1 - r2;
  const shelfDenIm = r / BS1770_SHELF_Q;
  const stage1Power =
    (shelfNumRe * shelfNumRe + shelfNumIm * shelfNumIm) /
    Math.max(shelfDenRe * shelfDenRe + shelfDenIm * shelfDenIm, 1e-30);

  // Stage 2: 2nd-order RLB high-pass
  const u = freqHz / BS1770_RLB_F0_HZ;
  const u2 = u * u;
  const rlbDenRe = 1 - u2;
  const rlbDenIm = u / BS1770_RLB_Q;
  const stage2Power =
    (u2 * u2) / Math.max(rlbDenRe * rlbDenRe + rlbDenIm * rlbDenIm, 1e-30);

  return stage1Power * stage2Power;
}

/**
 * Computes the ITU-R BS.1770-4 K-weighted perceptual loudness shift (dB) of an EQ
 * magnitude response evaluated on a log-spaced frequency grid.
 *
 * When `spectrumWeights` (K-weighted music power per grid bin) is supplied, loudness is
 * weighted by the actual music segment's spectrum instead of assuming pink (1/f) noise.
 * Falls back cleanly to standard pink-weighted BS.1770 K-weighting if omitted or empty.
 */
export function computeKWeightedLoudnessDb(
  freqs: Float64Array,
  responseDb: ArrayLike<number>,
  spectrumWeights?: ArrayLike<number> | null,
): number {
  const n = Math.min(freqs.length, responseDb.length);
  const useSpectrum =
    spectrumWeights !== undefined &&
    spectrumWeights !== null &&
    spectrumWeights.length >= n;

  let weightedPowerSum = 0;
  let weightSum = 0;

  if (useSpectrum) {
    for (let i = 0; i < n; i++) {
      const w = spectrumWeights[i] ?? 0;
      if (!Number.isFinite(w) || w <= 0) continue;
      const db = responseDb[i] ?? 0;
      weightedPowerSum += w * Math.pow(10, db / 10);
      weightSum += w;
    }
  }

  if (weightSum <= 1e-30) {
    weightedPowerSum = 0;
    weightSum = 0;
    for (let i = 0; i < n; i++) {
      const f = freqs[i] ?? 0;
      if (f <= 0) continue;
      const w = computeKWeightingPower(f);
      if (w <= 0) continue;
      const db = responseDb[i] ?? 0;
      weightedPowerSum += w * Math.pow(10, db / 10);
      weightSum += w;
    }
  }

  if (weightSum <= 1e-30) {
    return 0;
  }

  const meanPower = weightedPowerSum / weightSum;
  const result = 10 * Math.log10(Math.max(meanPower, 1e-30));
  return Object.is(result, -0) ? 0 : result;
}

