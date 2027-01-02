/**
 * Exact Robert Bristow-Johnson (RBJ) Audio EQ Cookbook biquad math for PK, LSC, and HSC.
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 *
 * NOTE FOR PHASE 2 (Web Audio API `BiquadFilterNode` shelf Q difference):
 * In the Web Audio API specification, `BiquadFilterNode` with type `'lowshelf'` or `'highshelf'`
 * IGNORES `.Q` and hardcodes shelf slope `S = 1.0` (which matches RBJ `Q = 1/sqrt(2) ≈ 0.7071`).
 * For any shelf filter whose `Q` differs from `0.7071` — notably Layer A's dual-shelf `tilt`
 * (`400 Hz / 2500 Hz` at `Q = 0.5`) and consolidated shelves with custom `Q` — Phase 2 MUST
 * realize the filter using `IIRFilterNode` fed with exact coefficients from `biquadCoeffs()`
 * (or an AudioWorklet biquad) rather than a raw `BiquadFilterNode` shelf.
 */

import type { PEQFilter } from '../types/index.ts';
import { floorToStep } from './grid.ts';

export const DEFAULT_SAMPLE_RATE = 48000;

export function realizedCenterFrequency(fc: number, sampleRate: number): number {
  return Math.min(Math.max(fc, 1), sampleRate * 0.495);
}

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

/**
 * Converts AutoEq / RBJ shelf Q to the RBJ shelf slope parameter S.
 * At Q = 1 / sqrt(2) (≈ 0.7071), S equals exactly 1.0 regardless of gain.
 * Supports Q = 0.5 (used for Layer A dual-shelf tilt) cleanly across all gain values.
 */
export function shelfQToSlope(q: number, gainDb: number): number {
  const safeQ = Math.max(q, 1e-4);
  const A = Math.pow(10, gainDb / 40);
  const aPlusInvA = A + 1 / A;
  const invS = 1 + (1 / (safeQ * safeQ) - 2) / aPlusInvA;
  // Guard against degenerate negative denominator for extreme Q
  return invS > 1e-6 ? 1 / invS : 1e6;
}

/**
 * Computes exact normalized RBJ Audio EQ Cookbook biquad coefficients (a0 = 1).
 */
export function biquadCoeffs(
  filter: Pick<PEQFilter, 'type' | 'fc' | 'gain' | 'q'>,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): BiquadCoeffs {
  if (!Number.isFinite(filter.gain) || Math.abs(filter.gain) < 1e-12) {
    return { b0: 1, b1: 0, b2: 0, a0: 1, a1: 0, a2: 0 };
  }

  const fc = realizedCenterFrequency(filter.fc, sampleRate);
  const q = Math.max(filter.q, 1e-4);

  const A = Math.pow(10, filter.gain / 40);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);

  // In RBJ Audio EQ Cookbook, Q parameterization for both peaking and shelf filters
  // yields alpha = sin(w0) / (2 * Q), which is mathematically identical to the S
  // parameterization when S = shelfQToSlope(Q, gainDb) (e.g. Q = 0.7071 <=> S = 1.0).
  const alpha = sinW0 / (2 * q);

  let b0: number;
  let b1: number;
  let b2: number;
  let a0: number;
  let a1: number;
  let a2: number;

  switch (filter.type) {
    case 'PK': {
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    }
    case 'LSC': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'HSC': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a0: 1,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Evaluates the exact magnitude response (in dB) of a single biquad filter
 * across the provided frequency array using the numerically stable half-angle formula.
 */
export function biquadMagnitudeDb(
  filter: Pick<PEQFilter, 'type' | 'fc' | 'gain' | 'q'>,
  freqs: Float64Array,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): Float64Array {
  const n = freqs.length;
  const out = new Float64Array(n);

  if (!Number.isFinite(filter.gain) || Math.abs(filter.gain) < 1e-12) {
    return out;
  }

  const { b0, b1, b2, a0, a1, a2 } = biquadCoeffs(filter, sampleRate);

  const bSumSq = (b0 + b1 + b2) * (b0 + b1 + b2);
  const bCross = 4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2);
  const bProd = 16 * b0 * b2;

  const aSumSq = (a0 + a1 + a2) * (a0 + a1 + a2);
  const aCross = 4 * (a0 * a1 + 4 * a0 * a2 + a1 * a2);
  const aProd = 16 * a0 * a2;

  const piOverFs = Math.PI / sampleRate;

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 0;
    const sinHalfW = Math.sin(piOverFs * f);
    const phi = sinHalfW * sinHalfW;

    const num = bSumSq - bCross * phi + bProd * phi * phi;
    const den = aSumSq - aCross * phi + aProd * phi * phi;
    const ratio = num / Math.max(den, 1e-30);
    out[i] = 10 * Math.log10(Math.max(ratio, 1e-30));
  }

  return out;
}

/**
 * Sums the magnitude responses (in dB) of all enabled filters in cascade.
 * Disabled filters (`enabled === false`) are skipped.
 */
export function cascadeMagnitudeDb(
  filters: readonly PEQFilter[],
  freqs: Float64Array,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): Float64Array {
  const total = new Float64Array(freqs.length);

  for (let idx = 0; idx < filters.length; idx++) {
    const f = filters[idx];
    if (!f || !f.enabled || Math.abs(f.gain) < 1e-12) {
      continue;
    }
    const resp = biquadMagnitudeDb(f, freqs, sampleRate);
    for (let i = 0; i < total.length; i++) {
      total[i] = (total[i] ?? 0) + (resp[i] ?? 0);
    }
  }

  return total;
}

/**
 * Computes safe auto-preamp attenuation (dB) for a cascade of PEQ filters by evaluating
 * the peak positive gain across the log grid, realized filter centers, and additional
 * shelf probes, then rounding strictly downward onto `stepDb` so rounding never hands
 * back detected headroom.
 *
 * Returns 0 if the filter chain never boosts above 0 dB.
 */
export function computeFilterChainAutoPreamp(
  filters: readonly PEQFilter[],
  freqs: Float64Array,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
  marginDb: number = 0.5,
  stepDb: number = 0.1,
  precomputedGridResponseDb?: ArrayLike<number>,
): number {
  const active = filters.filter((f) => f && f.enabled && Math.abs(f.gain) > 1e-12);
  if (active.length === 0) {
    return 0;
  }

  const gridResp = precomputedGridResponseDb ?? cascadeMagnitudeDb(active, freqs, sampleRate);
  let maxPeak = -Infinity;
  const nyquist = sampleRate * 0.5;
  for (let i = 0; i < freqs.length; i++) {
    const hz = freqs[i]!;
    if (!(hz >= 0 && hz <= nyquist)) continue;
    const v = gridResp[i] ?? -Infinity;
    if (v > maxPeak) {
      maxPeak = v;
    }
  }

  // Include Nyquist for shelves and use the same center clamp as the renderer.
  // At DC only low shelves contribute. Avoid coefficient cancellation near unity.
  const dc = active.reduce((sum, f) => sum + (f.type === 'LSC' ? f.gain : 0), 0);
  maxPeak = Math.max(maxPeak, dc);
  const centerFreqs: number[] = [nyquist];
  for (let i = 0; i < active.length; i++) {
    const fc = active[i]!.fc;
    if (Number.isFinite(fc)) {
      centerFreqs.push(realizedCenterFrequency(fc, sampleRate));
    }
  }
  // A band's own lobe can be narrower than the analysis grid, and a shelf's maximum is not
  // at its centre: RBJ puts fc at the half-gain point, so a low shelf reaches its full gain
  // only at DC, below the analysis grid's 20 Hz floor, and a high-Q shelf's peak migrates
  // toward the band edge, above fc. Sampling only the grid plus the exact centres therefore
  // under-reads the peak and hands headroom back. Probe both open ends of the digital band
  // and, for shelves above the neutral slope, sweep the span the lobe can occupy.
  // These probes can only raise the detected peak, so they never return margin.
  for (let i = 0; i < active.length; i++) {
    const band = active[i]!;
    if (band.type === 'PK') continue;
    // Both open ends: the sub-grid plateau of a low shelf and the Nyquist-side plateau of
    // a high shelf. Cheap and unconditional for shelves.
    for (const hz of [1, 2, 5, 10, 15, nyquist * 0.9, nyquist * 0.95, nyquist * 0.98, nyquist * 0.999]) {
      centerFreqs.push(hz);
    }
    if (band.q <= 1) continue;
    const realizedFc = realizedCenterFrequency(band.fc, sampleRate);
    const lo = Math.max(realizedFc / 2, 1);
    const hi = nyquist;
    if (!(hi > lo)) continue;
    const steps = 512;
    const ratio = Math.pow(hi / lo, 1 / steps);
    for (let k = 0; k <= steps; k++) {
      centerFreqs.push(lo * Math.pow(ratio, k));
    }

  }

  // Overlapping bands can move the combined peak away from every centre.
  // A single PK already has its exact centre sampled above. A shelf can
  // overshoot as soon as Q exceeds 1/sqrt(2), even below the sweep threshold.
  for (const band of active) {
    if (band.type === 'PK' ? active.length === 1 : band.q <= Math.SQRT1_2) continue;
    // Near Nyquist the shelf lobe can be narrower than even the extra log sweep.
    // The denominator's complex pole angle locates the resonance (not the half-gain
    // center), and its distance from the unit circle sets the local frequency scale.
    const { a1, a2 } = biquadCoeffs(band, sampleRate);
    const discriminant = 4 * a2 - a1 * a1;
    if (!(discriminant > 0 && a2 < 1)) continue;
    const hzPerRadian = sampleRate / (2 * Math.PI);
    const resonanceHz = Math.atan2(Math.sqrt(discriminant), -a1) * hzPerRadian;
    const widthHz = -0.5 * Math.log(a2) * hzPerRadian;
    let left = Math.max(0, resonanceHz - 4 * widthHz);
    let right = Math.min(nyquist, resonanceHz + 4 * widthHz);
    // Evaluate the whole cascade and zoom around the strongest local sample. Fixed
    // passes bound the cost independently of Q and proximity to Nyquist.
    const probes = new Float64Array(17);
    for (let pass = 0; pass < 3; pass++) {
      for (let k = 0; k < probes.length; k++) {
        probes[k] = left + (right - left) * k / (probes.length - 1);
      }
      const response = cascadeMagnitudeDb(active, probes, sampleRate);
      let best = 0;
      for (let k = 1; k < response.length; k++) {
        if (response[k]! > response[best]!) best = k;
      }
      if (response[best]! > maxPeak) maxPeak = response[best]!;
      left = probes[Math.max(0, best - 1)]!;
      right = probes[Math.min(probes.length - 1, best + 1)]!;
    }
  }
  if (centerFreqs.length > 0) {
    const centerResp = cascadeMagnitudeDb(active, Float64Array.from(centerFreqs), sampleRate);
    for (let i = 0; i < centerResp.length; i++) {
      const v = centerResp[i] ?? -Infinity;
      if (v > maxPeak) {
        maxPeak = v;
      }
    }
  }

  if (!Number.isFinite(maxPeak) || maxPeak <= 0) {
    return 0;
  }

  return floorToStep(-maxPeak - marginDb, stepDb);
}

