/**
 * Pure TypeScript deterministic AutoEQ & curve-fitting PEQ solver.
 * Implements Layer 0 Base Normalization with strict 5 kHz–5.5 kHz HpTF cutoff restraint,
 * plus a reusable multi-band PEQ fitter used by the Hybrid 10-Band Consolidator.
 *
 * Zero React, DOM, window, or Web Audio dependencies.
 */

import type { FilterType, FRCurve, PEQFilter } from '../types/index.ts';
import { biquadCoeffs, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { roundTo1Decimal, smoothLogGaussian } from './grid.ts';

export const DEFAULT_LAYER0_MAX_FILTERS = 8;
export const AUTOEQ_FULL_FIT_MAX_HZ = 5000;
export const AUTOEQ_TRANSITION_END_HZ = 5500;
export const AUTOEQ_HPTF_SMOOTH_OCTAVES = 0.85;
export const AUTOEQ_PRUNE_GAIN_DB = 0.15;

export interface AutoEQOptions {
  maxFilters?: number;
  sampleRate?: number;
  idPrefix?: string;
}

export interface BandBounds {
  minFc: number;
  maxFc: number;
  minGain: number;
  maxGain: number;
  minQ: number;
  maxQ: number;
}

export interface GenericFitOptions {
  maxFilters: number;
  sampleRate?: number;
  idPrefix?: string;
  allowShelves?: boolean;
  pruneThresholdDb?: number;
  weights?: Float64Array;
  boundsForFc?: (fc: number, type: FilterType) => BandBounds;
}

interface InternalFilter {
  type: FilterType;
  fc: number;
  gain: number;
  q: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

/**
 * Evaluates a single biquad's magnitude response (dB) using precomputed phi = sin^2(pi * f / fs)
 * for fast inner-loop optimization without repeated trig calls.
 */
function evalBiquadFast(
  filter: InternalFilter,
  phi: Float64Array,
  sampleRate: number,
  out: Float64Array,
): void {
  const n = phi.length;
  if (Math.abs(filter.gain) < 1e-12) {
    out.fill(0);
    return;
  }

  const { b0, b1, b2, a0, a1, a2 } = biquadCoeffs(filter, sampleRate);

  const bSumSq = (b0 + b1 + b2) * (b0 + b1 + b2);
  const bCross = 4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2);
  const bProd = 16 * b0 * b2;

  const aSumSq = (a0 + a1 + a2) * (a0 + a1 + a2);
  const aCross = 4 * (a0 * a1 + 4 * a0 * a2 + a1 * a2);
  const aProd = 16 * a0 * a2;

  for (let i = 0; i < n; i++) {
    const p = phi[i] ?? 0;
    const num = bSumSq - bCross * p + bProd * p * p;
    const den = aSumSq - aCross * p + aProd * p * p;
    out[i] = 10 * Math.log10(Math.max(num / Math.max(den, 1e-30), 1e-30));
  }
}

function computeWeightedSse(
  target: Float64Array,
  approx: Float64Array,
  weights: Float64Array,
): number {
  let sse = 0;
  for (let i = 0; i < target.length; i++) {
    const diff = (target[i] ?? 0) - (approx[i] ?? 0);
    sse += (weights[i] ?? 1) * diff * diff;
  }
  return sse;
}

function computeResidualSse(
  residualWithoutK: Float64Array,
  candResp: Float64Array,
  weights: Float64Array,
): number {
  let sse = 0;
  for (let i = 0; i < residualWithoutK.length; i++) {
    const diff = (residualWithoutK[i] ?? 0) - (candResp[i] ?? 0);
    sse += (weights[i] ?? 1) * diff * diff;
  }
  return sse;
}

function clampFilterToBounds(
  filter: InternalFilter,
  boundsForFc: (fc: number, type: FilterType) => BandBounds,
): InternalFilter {
  // First clamp fc using initial bounds, then re-query bounds at clamped fc
  const b0 = boundsForFc(filter.fc, filter.type);
  const fc = clamp(filter.fc, b0.minFc, b0.maxFc);
  const b = boundsForFc(fc, filter.type);
  return {
    type: filter.type,
    fc,
    gain: clamp(filter.gain, b.minGain, b.maxGain),
    q: clamp(filter.q, b.minQ, b.maxQ),
  };
}

/**
 * Estimates an initial Q from the half-height width of a residual peak/dip around `peakIdx`.
 */
function estimateInitialQ(
  freqs: Float64Array,
  residual: Float64Array,
  peakIdx: number,
): number {
  const peakVal = residual[peakIdx] ?? 0;
  const halfAbs = Math.abs(peakVal) * 0.5;
  const sign = peakVal >= 0 ? 1 : -1;

  let leftIdx = peakIdx;
  while (leftIdx > 0) {
    const v = (residual[leftIdx - 1] ?? 0) * sign;
    if (v < halfAbs) break;
    leftIdx--;
  }

  let rightIdx = peakIdx;
  while (rightIdx < freqs.length - 1) {
    const v = (residual[rightIdx + 1] ?? 0) * sign;
    if (v < halfAbs) break;
    rightIdx++;
  }

  const fLeft = freqs[leftIdx] ?? 20;
  const fRight = freqs[rightIdx] ?? 20000;
  const bwOct = Math.max(Math.log2(fRight / fLeft), 0.15);
  // Standard RBJ relation: Q ≈ 1 / (2 * sinh(ln(2)/2 * BW)) ≈ 1.44 / BW for narrow bands
  return clamp(1.4 / bwOct, 0.45, 4.0);
}

/**
 * Deterministic multi-band PEQ fitter:
 *   1. Greedy peak-error seeding (testing PK plus optional LSC/HSC candidates)
 *   2. Multi-scale coordinate descent joint refinement over (fc, gain, q)
 *   3. Pruning negligible filters (|gain| < pruneThresholdDb) and final polish
 */
export function fitTargetResponsePEQ(
  freqs: Float64Array,
  targetResp: Float64Array,
  options: GenericFitOptions,
): PEQFilter[] {
  const {
    maxFilters,
    sampleRate = DEFAULT_SAMPLE_RATE,
    idPrefix = 'peq',
    allowShelves = true,
    pruneThresholdDb = AUTOEQ_PRUNE_GAIN_DB,
  } = options;

  const n = freqs.length;
  if (maxFilters <= 0 || n === 0) {
    return [];
  }

  // Quick exit if target response is essentially flat
  let maxAbsTarget = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(targetResp[i] ?? 0);
    if (a > maxAbsTarget) maxAbsTarget = a;
  }
  if (maxAbsTarget < pruneThresholdDb) {
    return [];
  }

  const weights = options.weights ?? new Float64Array(n).fill(1);
  const boundsForFc =
    options.boundsForFc ??
    ((_fc: number, type: FilterType): BandBounds => ({
      minFc: type === 'HSC' ? 1500 : 20,
      maxFc: type === 'LSC' ? 800 : 16000,
      minGain: -12.0,
      maxGain: 10.0,
      minQ: 0.35,
      maxQ: 5.0,
    }));

  // Precompute phi = sin^2(pi * f / sampleRate)
  const phi = new Float64Array(n);
  const piOverFs = Math.PI / sampleRate;
  for (let i = 0; i < n; i++) {
    const s = Math.sin(piOverFs * (freqs[i] ?? 0));
    phi[i] = s * s;
  }

  const filters: InternalFilter[] = [];
  const filterResps: Float64Array[] = [];
  const totalResp = new Float64Array(n);
  const residual = new Float64Array(n);
  const candBuf = new Float64Array(n);

  const refineSingleFilter = (
    idx: number,
    residualWithoutK: Float64Array,
    stepScale: number,
  ): void => {
    let best = filters[idx]!;
    evalBiquadFast(best, phi, sampleRate, candBuf);
    let bestSse = computeResidualSse(residualWithoutK, candBuf, weights);

    const fcSteps = [0.16 * stepScale, 0.06 * stepScale, 0.02 * stepScale, 0.007 * stepScale];
    const gainSteps = [1.5 * stepScale, 0.55 * stepScale, 0.18 * stepScale, 0.06 * stepScale];
    const qSteps = [0.3 * stepScale, 0.12 * stepScale, 0.045 * stepScale, 0.015 * stepScale];

    for (let s = 0; s < fcSteps.length; s++) {
      const dfc = fcSteps[s]!;
      const dg = gainSteps[s]!;
      const dq = qSteps[s]!;

      // Coordinate 1: Gain (up to 3 consecutive improving steps)
      for (const dir of [-1, 1]) {
        for (let step = 0; step < 3; step++) {
          const cand = clampFilterToBounds(
            { ...best, gain: best.gain + dir * dg },
            boundsForFc,
          );
          if (cand.gain === best.gain) break;
          evalBiquadFast(cand, phi, sampleRate, candBuf);
          const sse = computeResidualSse(residualWithoutK, candBuf, weights);
          if (sse < bestSse - 1e-9) {
            best = cand;
            bestSse = sse;
          } else {
            break;
          }
        }
      }

      // Coordinate 2: Frequency (log-multiplicative, up to 3 consecutive steps)
      for (const factor of [Math.exp(-dfc), Math.exp(dfc)]) {
        for (let step = 0; step < 3; step++) {
          const cand = clampFilterToBounds(
            { ...best, fc: best.fc * factor },
            boundsForFc,
          );
          if (cand.fc === best.fc) break;
          evalBiquadFast(cand, phi, sampleRate, candBuf);
          const sse = computeResidualSse(residualWithoutK, candBuf, weights);
          if (sse < bestSse - 1e-9) {
            best = cand;
            bestSse = sse;
          } else {
            break;
          }
        }
      }

      // Coordinate 3: Q (log-multiplicative, up to 3 consecutive steps)
      for (const factor of [Math.exp(-dq), Math.exp(dq)]) {
        for (let step = 0; step < 3; step++) {
          const cand = clampFilterToBounds(
            { ...best, q: best.q * factor },
            boundsForFc,
          );
          if (cand.q === best.q) break;
          evalBiquadFast(cand, phi, sampleRate, candBuf);
          const sse = computeResidualSse(residualWithoutK, candBuf, weights);
          if (sse < bestSse - 1e-9) {
            best = cand;
            bestSse = sse;
          } else {
            break;
          }
        }
      }
    }

    filters[idx] = best;
    const fResp = filterResps[idx]!;
    evalBiquadFast(best, phi, sampleRate, fResp);
  };

  const rebuildTotal = (): void => {
    totalResp.fill(0);
    for (let k = 0; k < filterResps.length; k++) {
      const r = filterResps[k]!;
      for (let i = 0; i < n; i++) {
        totalResp[i] = (totalResp[i] ?? 0) + (r[i] ?? 0);
      }
    }
  };

  const runJointRefinement = (passes: number): void => {
    const residualWithoutK = new Float64Array(n);
    for (let pass = 0; pass < passes; pass++) {
      const scale = Math.pow(0.6, pass);
      for (let k = 0; k < filters.length; k++) {
        const oldResp = filterResps[k]!;
        for (let i = 0; i < n; i++) {
          residualWithoutK[i] =
            (targetResp[i] ?? 0) - ((totalResp[i] ?? 0) - (oldResp[i] ?? 0));
        }
        refineSingleFilter(k, residualWithoutK, scale);
        const newResp = filterResps[k]!;
        for (let i = 0; i < n; i++) {
          totalResp[i] =
            (targetResp[i] ?? 0) - (residualWithoutK[i] ?? 0) + (newResp[i] ?? 0);
        }
      }
      rebuildTotal();
    }
  };

  // Phase 1: Greedy seeding
  for (let band = 0; band < maxFilters; band++) {
    let currentSse = 0;
    for (let i = 0; i < n; i++) {
      const r = (targetResp[i] ?? 0) - (totalResp[i] ?? 0);
      residual[i] = r;
      currentSse += (weights[i] ?? 1) * r * r;
    }

    // Collect top separated peak error indices (up to 4 peaks across spectrum)
    const peakIndices: number[] = [];
    const usedMask = new Uint8Array(n);

    for (let p = 0; p < 4; p++) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < n; i++) {
        if (usedMask[i]) continue;
        const score = (weights[i] ?? 1) * Math.abs(residual[i] ?? 0);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0 || Math.abs(residual[bestIdx] ?? 0) < pruneThresholdDb) {
        break;
      }
      peakIndices.push(bestIdx);
      // Exclude +-16 grid bins (~1/3 octave) around selected peak
      const lo = Math.max(0, bestIdx - 16);
      const hi = Math.min(n - 1, bestIdx + 16);
      for (let j = lo; j <= hi; j++) {
        usedMask[j] = 1;
      }
    }

    if (peakIndices.length === 0) {
      break;
    }

    const candidates: InternalFilter[] = [];

    for (const idx of peakIndices) {
      const fc = freqs[idx] ?? 1000;
      const gain = residual[idx] ?? 0;
      const estQ = estimateInitialQ(freqs, residual, idx);

      for (const qCand of [estQ, estQ * 0.55, estQ * 1.65, 0.707, 1.5]) {
        candidates.push(clampFilterToBounds({ type: 'PK', fc, gain, q: qCand }, boundsForFc));
      }
    }

    if (allowShelves) {
      // Test Low Shelf seeds at canonical sub-bass / mid-bass / warmth corners
      const lowAvg = residual[0] ?? 0;
      if (Math.abs(lowAvg) >= pruneThresholdDb) {
        for (const fc of [80, 105, 160, 280, 400]) {
          for (const q of [0.5, 0.707, 1.0]) {
            candidates.push(
              clampFilterToBounds({ type: 'LSC', fc, gain: lowAvg, q }, boundsForFc),
            );
          }
        }
      }

      // Test High Shelf seeds at canonical brilliance / air / tilt corners
      const highAvg = residual[n - 1] ?? 0;
      if (Math.abs(highAvg) >= pruneThresholdDb) {
        for (const fc of [2500, 4500, 6500, 8000, 10000]) {
          for (const q of [0.5, 0.707, 1.0]) {
            candidates.push(
              clampFilterToBounds({ type: 'HSC', fc, gain: highAvg, q }, boundsForFc),
            );
          }
        }
      }
    }

    let bestCand: InternalFilter | null = null;
    let bestCandSse = currentSse;

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c]!;
      if (Math.abs(cand.gain) < pruneThresholdDb * 0.5) continue;
      evalBiquadFast(cand, phi, sampleRate, candBuf);
      const sse = computeResidualSse(residual, candBuf, weights);
      if (sse < bestCandSse) {
        bestCandSse = sse;
        bestCand = cand;
      }
    }

    // Stop if no candidate meaningfully reduces error
    if (!bestCand || currentSse - bestCandSse < 1e-3) {
      break;
    }

    const respBuf = new Float64Array(n);
    filters.push(bestCand);
    filterResps.push(respBuf);

    // Immediately refine the newly placed filter against current residual
    refineSingleFilter(filters.length - 1, residual, 1.0);
    rebuildTotal();

    // Quick joint adjustment every 2 bands to keep greedy residuals clean
    if (filters.length >= 2 && filters.length % 2 === 0) {
      runJointRefinement(1);
    }
  }

  if (filters.length === 0) {
    return [];
  }

  // Phase 2: Joint multi-scale coordinate descent refinement
  runJointRefinement(4);

  // Phase 3: Prune negligible filters (|gain| < pruneThresholdDb)
  let prunedAny = false;
  for (let i = filters.length - 1; i >= 0; i--) {
    if (Math.abs(filters[i]!.gain) < pruneThresholdDb) {
      filters.splice(i, 1);
      filterResps.splice(i, 1);
      prunedAny = true;
    }
  }

  if (prunedAny && filters.length > 0) {
    rebuildTotal();
    runJointRefinement(2);
  }

  // Sort by center frequency ascending for clean, readable PEQ output
  filters.sort((a, b) => a.fc - b.fc);

  // Final quantization to clean hardware/AutoEq steps while preserving bounds strictly
  const finalFilters: PEQFilter[] = [];
  for (let i = 0; i < filters.length; i++) {
    const f = filters[i]!;
    const roundedFc = Math.round(f.fc);
    const roundedGain = roundTo1Decimal(f.gain);
    const roundedQ = Math.round(f.q * 100) / 100;
    const clamped = clampFilterToBounds(
      { type: f.type, fc: roundedFc, gain: roundedGain, q: roundedQ },
      boundsForFc,
    );

    if (Math.abs(clamped.gain) < pruneThresholdDb) {
      continue;
    }

    finalFilters.push({
      id: `${idPrefix}-${finalFilters.length + 1}`,
      enabled: true,
      type: clamped.type,
      fc: Math.round(clamped.fc),
      gain: roundTo1Decimal(clamped.gain),
      q: Math.round(clamped.q * 100) / 100,
    });
  }

  // Verify final SSE isn't accidentally worse than zero (sanity guard)
  if (finalFilters.length > 0) {
    const finalApprox = new Float64Array(n);
    for (const f of finalFilters) {
      evalBiquadFast(f, phi, sampleRate, candBuf);
      for (let i = 0; i < n; i++) {
        finalApprox[i] = (finalApprox[i] ?? 0) + (candBuf[i] ?? 0);
      }
    }
    const zeroSse = computeWeightedSse(targetResp, new Float64Array(n), weights);
    const finalSse = computeWeightedSse(targetResp, finalApprox, weights);
    if (finalSse >= zeroSse) {
      return [];
    }
  }

  return finalFilters;
}

/**
 * Fits Layer 0 AutoEQ filters (`rawFR -> targetFR`) obeying Bijak Laras HpTF rules:
 *  - 20 Hz–5,000 Hz: full optimization (max Q = 4.0, gain -10.0 to +6.0 dB)
 *  - 5,000–5,500 Hz: smooth transition relaxing weight, maxQ, and gain limits
 *  - > 5,500 Hz: Gaussian-smoothed error (0.85 octave), low-Q broad restraint (Q <= 1.2, gain ±2.5 dB)
 *  - Default max 8 filters, pruning filters with |gain| < 0.15 dB.
 */
export function fitAutoEQ(
  rawFR: FRCurve,
  targetFR: FRCurve,
  options: AutoEQOptions = {},
): PEQFilter[] {
  const freqs = rawFR.freqs;
  const n = freqs.length;
  if (n !== targetFR.freqs.length) {
    throw new Error('Grid frekuensi rawFR dan targetFR tidak sepadan.');
  }

  const maxFilters = options.maxFilters ?? DEFAULT_LAYER0_MAX_FILTERS;
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const idPrefix = options.idPrefix ?? 'layer0';

  const rawError = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rawError[i] = (targetFR.spl[i] ?? 0) - (rawFR.spl[i] ?? 0);
  }

  const smoothError = smoothLogGaussian(freqs, rawError, AUTOEQ_HPTF_SMOOTH_OCTAVES);

  const desiredError = new Float64Array(n);
  const weights = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 20;
    if (f <= AUTOEQ_FULL_FIT_MAX_HZ) {
      desiredError[i] = rawError[i] ?? 0;
      weights[i] = 1.0;
    } else if (f < AUTOEQ_TRANSITION_END_HZ) {
      const t = (f - AUTOEQ_FULL_FIT_MAX_HZ) / (AUTOEQ_TRANSITION_END_HZ - AUTOEQ_FULL_FIT_MAX_HZ);
      const rawE = rawError[i] ?? 0;
      const smE = clamp(smoothError[i] ?? 0, -2.5, 2.5);
      desiredError[i] = (1 - t) * rawE + t * smE;
      weights[i] = 1.0 - 0.7 * t;
    } else {
      // Above 5,500 Hz: follow smoothed broad error only, capped to ±2.5 dB
      desiredError[i] = clamp(smoothError[i] ?? 0, -2.5, 2.5);
      weights[i] = 0.3;
    }
  }

  const boundsForFc = (fc: number, type: FilterType): BandBounds => {
    const minFc = type === 'HSC' ? 5500 : 20;
    const maxFc = type === 'LSC' ? 500 : 12000;
    const clampedFc = clamp(fc, minFc, maxFc);

    if (clampedFc <= AUTOEQ_FULL_FIT_MAX_HZ) {
      return {
        minFc,
        maxFc,
        minGain: -10.0,
        maxGain: 6.0,
        minQ: 0.5,
        maxQ: 4.0,
      };
    }

    if (clampedFc < AUTOEQ_TRANSITION_END_HZ) {
      const t =
        (clampedFc - AUTOEQ_FULL_FIT_MAX_HZ) /
        (AUTOEQ_TRANSITION_END_HZ - AUTOEQ_FULL_FIT_MAX_HZ);
      return {
        minFc,
        maxFc,
        minGain: -10.0 * (1 - t) + -2.5 * t,
        maxGain: 6.0 * (1 - t) + 2.5 * t,
        minQ: 0.5,
        maxQ: 4.0 * (1 - t) + 1.2 * t,
      };
    }

    // > 5,500 Hz HpTF restraint: broad Q <= 1.2 and gain ±2.5 dB
    return {
      minFc,
      maxFc,
      minGain: -2.5,
      maxGain: 2.5,
      minQ: 0.5,
      maxQ: 1.2,
    };
  };

  return fitTargetResponsePEQ(freqs, desiredError, {
    maxFilters,
    sampleRate,
    idPrefix,
    allowShelves: true,
    pruneThresholdDb: AUTOEQ_PRUNE_GAIN_DB,
    weights,
    boundsForFc,
  });
}
