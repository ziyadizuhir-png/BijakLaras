import { irlsWeights, neighbours, relocationSites, residualAreas, restartLayouts } from './measurementSearch.ts';
import { fitGuard } from './fitGuard.ts';
/**
 * Pure TypeScript deterministic AutoEQ & curve-fitting PEQ solver.
 * Implements Layer 0 Base Normalization with strict 5 kHz–5.5 kHz HpTF cutoff restraint,
 * plus a reusable multi-band PEQ fitter used by the Hybrid 10-Band Consolidator.
 *
 * Zero React, DOM, window, or Web Audio dependencies.
 */

import type { FilterType, FRCurve, PEQFilter } from '../types/index.ts';
import { trebleEvidence } from './trebleEvidence.ts';
import { LR_IMBALANCE_WARNING_DB } from './parser.ts';
import { biquadCoeffs, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import {
  computeBandMedian,
  DEFAULT_MIDBAND_MAX_HZ,
  DEFAULT_MIDBAND_MIN_HZ,
  roundTo1Decimal,
  smoothLogGaussian,
} from './grid.ts';

export const HUBER_DELTA_DB = 3;
export const DEFAULT_LAYER0_MAX_FILTERS = 8;
export const AUTOEQ_FULL_FIT_MAX_HZ = 5000;
export const AUTOEQ_TRANSITION_END_HZ = 5500;
export const AUTOEQ_HPTF_MID_END_HZ = 8000;
export const AUTOEQ_HPTF_ZERO_WEIGHT_HZ = 10000;
export const AUTOEQ_HPTF_SMOOTH_OCTAVES = 0.85;
export const AUTOEQ_HPTF_MAX_GAIN_DB = 2.5;
export const AUTOEQ_PRUNE_GAIN_DB = 0.15;
export const AUTOEQ_GRID_REL_TOLERANCE = 1e-4;
export const AUTOEQ_DIP_PROTECTION_Q_THRESHOLD = 1.4;
export const AUTOEQ_DIP_PROTECTION_WEIGHT = 35.0;
export const AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB = 1.0;
export const AUTOEQ_DIP_PROMINENCE_WEIGHT = 4.0;
export const AUTOEQ_DIP_PROMINENCE_HALF_BINS = 12; // 12 bins on 48-PPO grid = 1/4 octave

// Gaussian full width at half maximum, linear in log-frequency.
export function adaptiveOctaves(hz: number) {
  const t = clamp(Math.log2(hz / AUTOEQ_FULL_FIT_MAX_HZ), 0, 1);
  return 1/12 + t * (1/3 - 1/12);
}

export type AutoEQAlignmentMode = 'midband_median' | '1khz';

export interface AutoEQOptions {
  /** Keep the original quantized solution for comparative benchmarks. */
  baselineOnly?: boolean;
  maxFilters?: number;
  sampleRate?: number;
  idPrefix?: string;
  /** Error-curve alignment before PEQ fitting (default: 'midband_median' over 200–3,000 Hz). */
  alignmentMode?: AutoEQAlignmentMode;
}

export interface BandBounds {
  minFc: number;
  maxFc: number;
  minGain: number;
  maxGain: number;
  minQ: number;
  maxQ: number;
}

export interface CombinedResponseCap {
  minHz: number;
  maxAbsDb: number;
  penaltyWeight?: number;
  /** First unweighted air bin, for penalizing the Layer 0 filter tail. */
  spillStart?: number;
  /** Manual response excluded from the device correction ceiling. */
  referenceDb?: Float64Array;
}

export interface DipProtectionConfig {
  qThreshold: number;
  weight: number;
  prominenceThresholdDb?: number;
  prominenceWeight?: number;
}

export interface GenericFitOptions {
  /** Only measurement-derived targets can contain FR outliers. */
  robust?: boolean;
  maxFilters: number;
  sampleRate?: number;
  idPrefix?: string;
  allowShelves?: boolean;
  pruneThresholdDb?: number;
  weights?: Float64Array;
  boundsForFc?: (fc: number, type: FilterType) => BandBounds;
  combinedResponseCap?: CombinedResponseCap;
  dipProtection?: DipProtectionConfig;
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

// Twice Huber loss so the quadratic region retains the existing scale relative
// to the dip and headroom penalties. Residuals and the transition are in dB.
export function huberLossDb(residual: number): number {
  const delta = HUBER_DELTA_DB;
  const magnitude = Math.abs(residual);
  return magnitude <= delta ? residual * residual : delta * (2 * magnitude - delta);
}

export function weightedFitLoss(
  target: Float64Array,
  approx: Float64Array,
  weights: Float64Array,
  robust: boolean,
  levelMask?: Float64Array,
): number {
  let cost = 0, mass = 0, signed = 0;
  for (let i = 0; i < target.length; i++) {
    const w = weights[i] ?? 1;
    if (w <= 0) continue;
    const diff = (target[i] ?? 0) - (approx[i] ?? 0);
    cost += robust ? w * huberLossDb(diff) : w * diff * diff;
    if (levelMask) {
      const magnitude = Math.abs(diff);
      const weight = w * levelMask[i]! *
        (robust && magnitude > HUBER_DELTA_DB ? HUBER_DELTA_DB / magnitude : 1);
      signed += weight * diff;
      mass += weight;
    }
  }
  // Profile out a common offset in the local weighted quadratic. Give
  // absolute error and aligned shape equal priority. Neither target nor
  // physical response is shifted for headroom, validation or export.
  if (mass > 0) {
    const offset = signed / mass;
    cost -= 0.5 * signed * offset;
  }
  return cost;
}

function computeDipProtectionPenalty(
  filter: InternalFilter,
  dipProtection?: DipProtectionConfig,
): number {
  if (!dipProtection || filter.type !== 'PK' || filter.gain <= 0) {
    return 0;
  }
  const excessQ = filter.q - dipProtection.qThreshold;
  if (excessQ <= 0) {
    return 0;
  }
  // Linear in positive gain (so stacking multiple narrow boosts never discounts the penalty)
  // and quadratic in excess Q above qThreshold (zero penalty on broad tonal boosts and all cuts).
  return dipProtection.weight * filter.gain * excessQ * excessQ;
}

/**
 * Penalizes narrow positive peaks in the combined EQ curve (1/4-octave positive prominence > threshold),
 * preventing multi-filter "Mexican-hat" workarounds (broad boost flanked by cuts) while leaving
 * broad tonal corrections, shelves, and all narrow cuts unpenalized.
 */
function computePositiveProminencePenalty(
  otherResp: Float64Array,
  candResp: Float64Array | null,
  dipProtection?: DipProtectionConfig,
): number {
  if (!dipProtection) return 0;
  const promWeight = dipProtection.prominenceWeight ?? 0;
  if (promWeight <= 0) return 0;
  const promThresh = dipProtection.prominenceThresholdDb ?? AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB;
  const n = otherResp.length;
  const k = AUTOEQ_DIP_PROMINENCE_HALF_BINS;
  if (n <= 2 * k) return 0;

  let penalty = 0;
  for (let i = k; i < n - k; i++) {
    const val = (otherResp[i] ?? 0) + (candResp ? (candResp[i] ?? 0) : 0);
    if (val <= promThresh) continue;
    const left = (otherResp[i - k] ?? 0) + (candResp ? (candResp[i - k] ?? 0) : 0);
    const right = (otherResp[i + k] ?? 0) + (candResp ? (candResp[i + k] ?? 0) : 0);
    const prom = val - 0.5 * (left + right);
    if (prom > promThresh) {
      const ex = prom - promThresh;
      penalty += promWeight * ex * ex;
    }
  }
  return penalty;
}

function computeCandidateObjective(
  residualWithoutK: Float64Array,
  otherResp: Float64Array,
  candResp: Float64Array,
  weights: Float64Array,
  cand: InternalFilter,
  robust: boolean,
  capStartIdx: number,
  cap?: CombinedResponseCap,
  dipProtection?: DipProtectionConfig,
): number {
  const n = residualWithoutK.length;
  let cost = weightedFitLoss(residualWithoutK, candResp, weights, robust);

  if (cap && capStartIdx < n) {
    const capWeight = cap.penaltyWeight ?? 200;
    const limit = cap.maxAbsDb;
    for (let i = capStartIdx; i < n; i++) {
      const combined = Math.abs((otherResp[i] ?? 0) + (candResp[i] ?? 0) - (cap.referenceDb?.[i] ?? 0));
      if (!cap.referenceDb && i >= (cap.spillStart ?? n)) cost += 2 * combined ** 2;
      if (combined > limit) {
        const excess = combined - limit;
        cost += capWeight * excess * excess;
      }
    }
  }

  cost += computeDipProtectionPenalty(cand, dipProtection);
  cost += computePositiveProminencePenalty(otherResp, candResp, dipProtection);
  return cost;
}

function computeCombinedCapPenalty(
  totalResp: Float64Array,
  capStartIdx: number,
  cap?: CombinedResponseCap,
  dipProtection?: DipProtectionConfig,
): number {
  let penalty = computePositiveProminencePenalty(totalResp, null, dipProtection);
  if (!cap || capStartIdx >= totalResp.length) {
    return penalty;
  }
  const capWeight = cap.penaltyWeight ?? 200;
  const limit = cap.maxAbsDb;
  for (let i = capStartIdx; i < totalResp.length; i++) {
    const combined = Math.abs((totalResp[i] ?? 0) - (cap.referenceDb?.[i] ?? 0));
    if (!cap.referenceDb && i >= (cap.spillStart ?? totalResp.length)) penalty += 2 * combined ** 2;
    if (combined > limit) {
      const excess = combined - limit;
      penalty += capWeight * excess * excess;
    }
  }
  return penalty;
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
 * Post-quantization hard safeguard ensuring combined cascade magnitude strictly satisfies
 * `combinedResponseCap` (e.g. |H_total(f)| <= 2.5 dB for all f > 5,500 Hz).
 */
function enforceCombinedResponseCap(
  filters: PEQFilter[],
  freqs: Float64Array,
  phi: Float64Array,
  sampleRate: number,
  cap: CombinedResponseCap,
  capStartIdx: number,
  pruneThresholdDb: number,
): PEQFilter[] {
  const n = freqs.length;
  if (filters.length === 0 || capStartIdx >= n) {
    return filters;
  }

  const working = filters.map((f) => ({ ...f }));
  const resps = working.map(() => new Float64Array(n));
  const combined = new Float64Array(n);

  const recompute = (): void => {
    combined.fill(0);
    for (let k = 0; k < working.length; k++) {
      evalBiquadFast(working[k]!, phi, sampleRate, resps[k]!);
      const r = resps[k]!;
      for (let i = capStartIdx; i < n; i++) {
        combined[i] = (combined[i] ?? 0) + (r[i] ?? 0);
      }
    }
  };

  recompute();

  for (let iter = 0; iter < 120; iter++) {
    let worstIdx = -1;
    let worstAbs = cap.maxAbsDb;
    for (let i = capStartIdx; i < n; i++) {
      const a = Math.abs((combined[i] ?? 0) - (cap.referenceDb?.[i] ?? 0));
      if (a > worstAbs + 1e-4) {
        worstAbs = a;
        worstIdx = i;
      }
    }
    if (worstIdx < 0) {
      break;
    }

    const excessSign = (combined[worstIdx] ?? 0) >= (cap.referenceDb?.[worstIdx] ?? 0) ? 1 : -1;
    // Prefer attenuating high-frequency filters first; fall back to any filter contributing same-sign excess
    let bestFilterIdx = -1;
    let bestContribution = 0;

    for (const highOnly of [true, false]) {
      for (let k = 0; k < working.length; k++) {
        const f = working[k]!;
        if (highOnly && f.fc < cap.minHz - 500) continue;
        const contrib = (resps[k]![worstIdx] ?? 0) * excessSign;
        if (contrib > bestContribution + 1e-6) {
          bestContribution = contrib;
          bestFilterIdx = k;
        }
      }
      if (bestFilterIdx >= 0) break;
    }

    if (bestFilterIdx < 0) {
      break;
    }

    const target = working[bestFilterIdx]!;
    const step = target.gain > 0 ? -0.1 : 0.1;
    const nextGain = roundTo1Decimal(target.gain + step);
    if (Math.abs(nextGain) < pruneThresholdDb || Math.sign(nextGain) !== Math.sign(target.gain)) {
      working.splice(bestFilterIdx, 1);
      resps.splice(bestFilterIdx, 1);
    } else {
      target.gain = nextGain;
    }

    recompute();
  }

  return working.map((f, idx) => ({
    ...f,
    id: f.id.replace(/-\d+$/, `-${idx + 1}`),
  }));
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
    robust = false,
    allowShelves = true,
    pruneThresholdDb = AUTOEQ_PRUNE_GAIN_DB,
    combinedResponseCap,
    dipProtection,
  } = options;

  const n = freqs.length;
  if (maxFilters <= 0 || n === 0) {
    return [];
  }

  const weights = options.weights ?? new Float64Array(n).fill(1);

  // Quick exit if weighted target response is essentially flat
  let maxAbsWeightedTarget = 0;
  let firstWeightedIdx = -1;
  let lastWeightedIdx = -1;
  for (let i = 0; i < n; i++) {
    if ((weights[i] ?? 1) <= 0) continue;
    if (firstWeightedIdx < 0) firstWeightedIdx = i;
    lastWeightedIdx = i;
    const a = Math.abs(targetResp[i] ?? 0);
    if (a > maxAbsWeightedTarget) maxAbsWeightedTarget = a;
  }
  if (firstWeightedIdx < 0 || maxAbsWeightedTarget < pruneThresholdDb) {
    return [];
  }

  let capStartIdx = n;
  if (combinedResponseCap) {
    for (let i = 0; i < n; i++) {
      if ((freqs[i] ?? 0) > combinedResponseCap.minHz) {
        capStartIdx = i;
        break;
      }
    }
  }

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
    otherResp: Float64Array,
    stepScale: number,
  ): void => {
    let best = filters[idx]!;
    evalBiquadFast(best, phi, sampleRate, candBuf);
    let bestObj = computeCandidateObjective(
      residualWithoutK,
      otherResp,
      candBuf,
      weights,
      best,
      robust,
      capStartIdx,
      combinedResponseCap,
      dipProtection,
    );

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
          const obj = computeCandidateObjective(
            residualWithoutK,
            otherResp,
            candBuf,
            weights,
            cand,
            robust,
            capStartIdx,
            combinedResponseCap,
            dipProtection,
          );
          if (obj < bestObj - 1e-9) {
            best = cand;
            bestObj = obj;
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
          const obj = computeCandidateObjective(
            residualWithoutK,
            otherResp,
            candBuf,
            weights,
            cand,
            robust,
            capStartIdx,
            combinedResponseCap,
            dipProtection,
          );
          if (obj < bestObj - 1e-9) {
            best = cand;
            bestObj = obj;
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
          const obj = computeCandidateObjective(
            residualWithoutK,
            otherResp,
            candBuf,
            weights,
            cand,
            robust,
            capStartIdx,
            combinedResponseCap,
            dipProtection,
          );
          if (obj < bestObj - 1e-9) {
            best = cand;
            bestObj = obj;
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
    const otherResp = new Float64Array(n);
    for (let pass = 0; pass < passes; pass++) {
      const scale = Math.pow(0.6, pass);
      for (let k = 0; k < filters.length; k++) {
        const oldResp = filterResps[k]!;
        for (let i = 0; i < n; i++) {
          const other = (totalResp[i] ?? 0) - (oldResp[i] ?? 0);
          otherResp[i] = other;
          residualWithoutK[i] = (targetResp[i] ?? 0) - other;
        }
        refineSingleFilter(k, residualWithoutK, otherResp, scale);
        const newResp = filterResps[k]!;
        for (let i = 0; i < n; i++) {
          totalResp[i] = (otherResp[i] ?? 0) + (newResp[i] ?? 0);
        }
      }
      rebuildTotal();
    }
  };

  // Phase 1: Greedy seeding
  for (let band = 0; band < maxFilters; band++) {
    let currentLoss = 0;
    for (let i = 0; i < n; i++) {
      const r = (targetResp[i] ?? 0) - (totalResp[i] ?? 0);
      residual[i] = r;
      const w = weights[i] ?? 1;
      if (w > 0) {
        currentLoss += robust ? w * huberLossDb(r) : w * r * r;
      }
    }
    const currentObj =
      currentLoss +
      computeCombinedCapPenalty(totalResp, capStartIdx, combinedResponseCap, dipProtection);

    // Collect top separated peak error indices (up to 4 peaks across weighted spectrum)
    const peakIndices: number[] = [];
    const usedMask = new Uint8Array(n);

    for (let p = 0; p < 4; p++) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < n; i++) {
        if (usedMask[i]) continue;
        const w = weights[i] ?? 1;
        if (w <= 0) continue;
        const score = w * Math.abs(residual[i] ?? 0);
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
      // Test Low Shelf seeds from the lowest measured (weighted) bin
      const lowFreq = freqs[firstWeightedIdx] ?? 20;
      const lowAvg = residual[firstWeightedIdx] ?? 0;
      if (lowFreq <= 400 && Math.abs(lowAvg) >= pruneThresholdDb) {
        for (const fc of [80, 105, 160, 280, 400]) {
          if (fc < lowFreq * 0.9) continue;
          for (const q of [0.5, 0.707, 1.0]) {
            candidates.push(
              clampFilterToBounds({ type: 'LSC', fc, gain: lowAvg, q }, boundsForFc),
            );
          }
        }
      }

      // Test High Shelf seeds from the highest measured (weighted) bin
      const highFreq = freqs[lastWeightedIdx] ?? 20000;
      const highAvg = residual[lastWeightedIdx] ?? 0;
      if (highFreq >= 2500 && Math.abs(highAvg) >= pruneThresholdDb) {
        for (const fc of [2500, 4500, 6500, 8000, 10000]) {
          if (fc > highFreq * 1.05) continue;
          for (const q of [0.5, 0.707, 1.0]) {
            candidates.push(
              clampFilterToBounds({ type: 'HSC', fc, gain: highAvg, q }, boundsForFc),
            );
          }
        }
      }
    }

    let bestCand: InternalFilter | null = null;
    let bestCandObj = currentObj;

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c]!;
      if (Math.abs(cand.gain) < pruneThresholdDb * 0.5) continue;
      evalBiquadFast(cand, phi, sampleRate, candBuf);
      const obj = computeCandidateObjective(
        residual,
        totalResp,
        candBuf,
        weights,
        cand,
        robust,
        capStartIdx,
        combinedResponseCap,
        dipProtection,
      );
      if (obj < bestCandObj) {
        bestCandObj = obj;
        bestCand = cand;
      }
    }

    // Stop if no candidate meaningfully reduces objective
    if (!bestCand || currentObj - bestCandObj < 1e-3) {
      break;
    }

    const respBuf = new Float64Array(n);
    filters.push(bestCand);
    filterResps.push(respBuf);

    // Immediately refine the newly placed filter against current residual & otherResp (= totalResp)
    refineSingleFilter(filters.length - 1, residual, totalResp, 1.0);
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
  let finalFilters: PEQFilter[] = [];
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

  // Post-quantization hard verification of combined response cap (e.g. HpTF > 5.5 kHz ±2.5 dB)
  if (combinedResponseCap && finalFilters.length > 0) {
    finalFilters = enforceCombinedResponseCap(
      finalFilters,
      freqs,
      phi,
      sampleRate,
      combinedResponseCap,
      capStartIdx,
      pruneThresholdDb,
    );
  }

  // Require improvement over no EQ after rounding, retaining the independent SSE guard.
  if (finalFilters.length > 0) {
    const finalApprox = new Float64Array(n);
    for (const f of finalFilters) {
      evalBiquadFast(f, phi, sampleRate, candBuf);
      for (let i = 0; i < n; i++) {
        finalApprox[i] = (finalApprox[i] ?? 0) + (candBuf[i] ?? 0);
      }
    }
    const zero = new Float64Array(n);
    const improves = (useHuber: boolean) =>
      weightedFitLoss(targetResp, finalApprox, weights, useHuber) <
      weightedFitLoss(targetResp, zero, weights, useHuber);
    if (!improves(false) || (robust && !improves(true))) {
      return [];
    }
  }

  return finalFilters;
}

/**
 * Validates that rawFR and targetFR share an identical strictly ascending frequency grid
 * within tight numeric tolerance (`AUTOEQ_GRID_REL_TOLERANCE = 1e-4`), plus finite SPL data.
 */
function assertMatchingFrequencyGrids(rawFR: FRCurve, targetFR: FRCurve): void {
  const rawFreqs = rawFR.freqs;
  const tgtFreqs = targetFR.freqs;
  const n = rawFreqs.length;

  if (n === 0 || n !== tgtFreqs.length || n !== rawFR.spl.length || n !== targetFR.spl.length) {
    throw new Error('Grid frekuensi rawFR dan targetFR tidak sepadan.');
  }

  let prevFreq = 0;
  for (let i = 0; i < n; i++) {
    const fRaw = rawFreqs[i];
    const fTgt = tgtFreqs[i];
    const sRaw = rawFR.spl[i];
    const sTgt = targetFR.spl[i];

    if (
      fRaw === undefined ||
      fTgt === undefined ||
      !Number.isFinite(fRaw) ||
      !Number.isFinite(fTgt) ||
      fRaw <= 0 ||
      fTgt <= 0
    ) {
      throw new Error(
        `Grid frekuensi mengandungi nilai tidak sah pada indeks ${i} (${String(fRaw)} Hz vs ${String(fTgt)} Hz).`,
      );
    }

    if (i > 0 && fRaw <= prevFreq) {
      throw new Error(
        `Grid frekuensi rawFR tidak menaik secara ketat pada indeks ${i} (${fRaw} Hz <= ${prevFreq} Hz).`,
      );
    }
    prevFreq = fRaw;

    const tol = Math.max(1e-6, AUTOEQ_GRID_REL_TOLERANCE * Math.max(fRaw, fTgt));
    if (Math.abs(fRaw - fTgt) > tol) {
      throw new Error(
        `Grid frekuensi rawFR dan targetFR tidak sepadan pada indeks ${i} (${fRaw.toFixed(2)} Hz vs ${fTgt.toFixed(2)} Hz).`,
      );
    }

    if (
      sRaw === undefined ||
      sTgt === undefined ||
      !Number.isFinite(sRaw) ||
      !Number.isFinite(sTgt)
    ) {
      throw new Error(`Data SPL rawFR atau targetFR mengandungi NaN/Infinity pada indeks ${i}.`);
    }
  }
}

/** Common alignment, measurement masks and safety bounds before any PEQ fitting. */
export function prepareAutoEQ(rawFR: FRCurve, targetFR: FRCurve, options: AutoEQOptions = {}) {
  assertMatchingFrequencyGrids(rawFR, targetFR);

  const freqs = rawFR.freqs;
  const n = freqs.length;

  const maxFilters = options.maxFilters ?? DEFAULT_LAYER0_MAX_FILTERS;
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const idPrefix = options.idPrefix ?? 'layer0';
  const alignmentMode = options.alignmentMode ?? 'midband_median';

  // Effective measured coverage range (intersection of rawFR and targetFR measured bounds)
  const gridMinHz = freqs[0] ?? 20;
  const gridMaxHz = freqs[n - 1] ?? 20000;
  const rawMinHz =
    rawFR.minMeasuredHz !== undefined && Number.isFinite(rawFR.minMeasuredHz) && rawFR.minMeasuredHz > 0
      ? rawFR.minMeasuredHz
      : gridMinHz;
  const rawMaxHz =
    rawFR.maxMeasuredHz !== undefined && Number.isFinite(rawFR.maxMeasuredHz) && rawFR.maxMeasuredHz > 0
      ? rawFR.maxMeasuredHz
      : gridMaxHz;
  const tgtMinHz =
    targetFR.minMeasuredHz !== undefined && Number.isFinite(targetFR.minMeasuredHz) && targetFR.minMeasuredHz > 0
      ? targetFR.minMeasuredHz
      : gridMinHz;
  const tgtMaxHz =
    targetFR.maxMeasuredHz !== undefined && Number.isFinite(targetFR.maxMeasuredHz) && targetFR.maxMeasuredHz > 0
      ? targetFR.maxMeasuredHz
      : gridMaxHz;

  const covMinHz = Math.max(gridMinHz, rawMinHz, tgtMinHz);
  const covMaxHz = Math.min(gridMaxHz, rawMaxHz, tgtMaxHz);
  const covEps = 1e-6;

  // Build raw error and clamp flanks outside [covMinHz, min(covMaxHz, 10 kHz)] before Gaussian smoothing
  // so unmeasured regions and >= 10 kHz coupler spikes never bleed fabricated error downward into 5.5–10 kHz.
  const rawError = new Float64Array(n);
  const smoothMaxHz = Math.min(covMaxHz, AUTOEQ_HPTF_ZERO_WEIGHT_HZ);
  let firstCoveredIdx = -1;
  let lastCoveredIdx = -1;
  let lastSmoothIdx = -1;
  for (let i = 0; i < n; i++) {
    rawError[i] = (targetFR.spl[i] ?? 0) - (rawFR.spl[i] ?? 0);
    const f = freqs[i] ?? 20;
    if (f >= covMinHz - covEps && f <= covMaxHz + covEps) {
      if (firstCoveredIdx < 0) firstCoveredIdx = i;
      lastCoveredIdx = i;
    }
    if (f >= covMinHz - covEps && f <= smoothMaxHz + covEps && f < AUTOEQ_HPTF_ZERO_WEIGHT_HZ) {
      lastSmoothIdx = i;
    }
  }

  if (firstCoveredIdx < 0 || lastCoveredIdx < 0) {
    return null;
  }

  // Midband Median (200–3,000 Hz) alignment removes constant-level bias caused by 1 kHz
  // crossover dips/peaks without being pulled by heavy V-shape bass shelves (preserving headroom).
  if (alignmentMode === 'midband_median') {
    const alignMinHz = Math.max(covMinHz, DEFAULT_MIDBAND_MIN_HZ);
    const alignMaxHz = Math.min(covMaxHz, DEFAULT_MIDBAND_MAX_HZ);
    if (alignMaxHz > alignMinHz) {
      const medianOffsetDb = computeBandMedian(freqs, rawError, alignMinHz, alignMaxHz);
      if (Math.abs(medianOffsetDb) > 1e-12) {
        for (let i = 0; i < n; i++) {
          rawError[i] = (rawError[i] ?? 0) - medianOffsetDb;
        }
      }
    }
  }

  const smoothingInput = new Float64Array(rawError);
  const lowBoundaryErr = rawError[firstCoveredIdx] ?? 0;
  const highSmoothIdx = lastSmoothIdx >= firstCoveredIdx ? lastSmoothIdx : lastCoveredIdx;
  const highBoundaryErr = rawError[highSmoothIdx] ?? 0;
  for (let i = 0; i < firstCoveredIdx; i++) {
    smoothingInput[i] = lowBoundaryErr;
  }
  for (let i = highSmoothIdx + 1; i < n; i++) {
    smoothingInput[i] = highBoundaryErr;
  }

  // Retain the original broad envelope for independent deep-null detection.
  const smoothError = smoothLogGaussian(freqs, smoothingInput, AUTOEQ_HPTF_SMOOTH_OCTAVES);
  // Suppress isolated outliers before convolution spreads them into
  // adjacent samples where a pointwise robust loss cannot recognize them.
  const radius = 2 ** (1/4);
  const robustInput = smoothingInput.map((value,i) => {
    if (i < firstCoveredIdx || i > highSmoothIdx) return value;
    if (Math.abs(value - smoothError[i]!) <= HUBER_DELTA_DB) return value;
    const h = freqs[i]!;
    const median = computeBandMedian(freqs, smoothingInput, Math.max(covMinHz, h / radius),
      Math.min(freqs[highSmoothIdx]!, h * radius));
    const diff = value - median;
    return Math.abs(diff) <= HUBER_DELTA_DB ? value : median + HUBER_DELTA_DB ** 2 / diff;
  });
  robustInput.fill(robustInput[firstCoveredIdx]!, 0, firstCoveredIdx);
  robustInput.fill(robustInput[highSmoothIdx]!, highSmoothIdx + 1);
  const adaptive = smoothLogGaussian(freqs, robustInput, adaptiveOctaves);

  const desiredError = new Float64Array(n);
  const weights = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 20;
    if (f < covMinHz - covEps || f > covMaxHz + covEps) {
      // Outside measured coverage: zero weight so extrapolated flat flanks never trigger fake corrections
      desiredError[i] = 0;
      weights[i] = 0;
      continue;
    }

    if (f <= AUTOEQ_FULL_FIT_MAX_HZ) {
      desiredError[i] = adaptive[i] ?? 0;
      weights[i] = 1.0;
    } else if (f < AUTOEQ_TRANSITION_END_HZ) {
      const t = (f - AUTOEQ_FULL_FIT_MAX_HZ) / (AUTOEQ_TRANSITION_END_HZ - AUTOEQ_FULL_FIT_MAX_HZ);
      const full = adaptive[i]!;
      const limited = clamp(full, -AUTOEQ_HPTF_MAX_GAIN_DB, AUTOEQ_HPTF_MAX_GAIN_DB);
      desiredError[i] = (1 - t) * full + t * limited;
      weights[i] = 1.0 - 0.7 * t;
    } else if (f <= AUTOEQ_HPTF_MID_END_HZ) {
      // 5.5 kHz–8 kHz: conservative smoothed broad correction only, capped to ±2.5 dB
      const t = (f - AUTOEQ_TRANSITION_END_HZ) / (AUTOEQ_HPTF_MID_END_HZ - AUTOEQ_TRANSITION_END_HZ);
      desiredError[i] = clamp(
        adaptive[i] ?? 0,
        -AUTOEQ_HPTF_MAX_GAIN_DB,
        AUTOEQ_HPTF_MAX_GAIN_DB,
      );
      weights[i] = 0.3 - 0.15 * t;
    } else if (f < AUTOEQ_HPTF_ZERO_WEIGHT_HZ) {
      // 8 kHz–10 kHz: smooth taper to zero as coupler uncertainty dominates
      const t = (f - AUTOEQ_HPTF_MID_END_HZ) / (AUTOEQ_HPTF_ZERO_WEIGHT_HZ - AUTOEQ_HPTF_MID_END_HZ);
      desiredError[i] = clamp(
        adaptive[i] ?? 0,
        -AUTOEQ_HPTF_MAX_GAIN_DB,
        AUTOEQ_HPTF_MAX_GAIN_DB,
      );
      weights[i] = 0.15 * (1 - t);
    } else {
      // >= 10 kHz: zero AutoEQ weight (leave upper air strictly to manual Air & ear-guided Peak/Dip)
      desiredError[i] = 0;
      weights[i] = 0;
    }
  }

  // A heuristic, not a calibrated probability. Half weight at the existing
  // imbalance warning level. Joint Fit already scales correction by weights.
  const lr = rawFR.lr?.weighting ? rawFR.lr.differenceDb : undefined;
  if (lr && (lr.length !== n || lr.some(x => !Number.isFinite(x) || x < 0)))
    throw new Error('Data L/R tidak sah.');
  const confidence = lr?.map(x => 1 / (1 + (x / LR_IMBALANCE_WARNING_DB) ** 2));
  if (confidence) for (let i = 0; i < n; i++) weights[i] = weights[i]! * confidence[i]!;

  const effectiveMinFc = clamp(covMinHz, 20, AUTOEQ_HPTF_ZERO_WEIGHT_HZ);
  const effectiveMaxFc = clamp(covMaxHz, effectiveMinFc, AUTOEQ_HPTF_ZERO_WEIGHT_HZ);

  const boundsForFc = (fc: number, type: FilterType): BandBounds => {
    let minFc = type === 'HSC' ? Math.max(5500, effectiveMinFc) : effectiveMinFc;
    let maxFc = type === 'LSC' ? Math.min(500, effectiveMaxFc) : effectiveMaxFc;
    if (maxFc < minFc) {
      minFc = effectiveMinFc;
      maxFc = effectiveMaxFc;
    }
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
        minGain: -10.0 * (1 - t) + -AUTOEQ_HPTF_MAX_GAIN_DB * t,
        maxGain: 6.0 * (1 - t) + AUTOEQ_HPTF_MAX_GAIN_DB * t,
        minQ: 0.5,
        maxQ: 4.0 * (1 - t) + 1.2 * t,
      };
    }

    // > 5,500 Hz HpTF restraint: broad Q <= 1.2 and gain ±2.5 dB
    return {
      minFc,
      maxFc,
      minGain: -AUTOEQ_HPTF_MAX_GAIN_DB,
      maxGain: AUTOEQ_HPTF_MAX_GAIN_DB,
      minQ: 0.5,
      maxQ: 1.2,
    };
  };

  const fitOptions: GenericFitOptions = {
    robust: true,
    maxFilters,
    sampleRate,
    idPrefix,
    allowShelves: true,
    pruneThresholdDb: AUTOEQ_PRUNE_GAIN_DB,
    weights,
    boundsForFc,
    combinedResponseCap: {
      minHz: AUTOEQ_TRANSITION_END_HZ,
      maxAbsDb: AUTOEQ_HPTF_MAX_GAIN_DB,
      penaltyWeight: 250,
      spillStart: highSmoothIdx + 1,
    },
    dipProtection: {
      qThreshold: AUTOEQ_DIP_PROTECTION_Q_THRESHOLD,
      weight: AUTOEQ_DIP_PROTECTION_WEIGHT,
      prominenceThresholdDb: AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB,
      prominenceWeight: AUTOEQ_DIP_PROMINENCE_WEIGHT,
    },
  };
  return { freqs, n, sampleRate, alignmentMode, covMinHz, covMaxHz, smoothMaxHz: freqs[highSmoothIdx]!,
    rawError, smoothError, desiredError, weights, boundsForFc, fitOptions, confidence };
}

/**
 * Fits Layer 0 AutoEQ filters (`rawFR -> targetFR`) obeying Bijak Laras HpTF & coverage rules:
 *  - Strict frequency-grid value validation (rejects misaligned grids even with equal lengths)
 *  - Measurement coverage mask: zero weight in flat-extrapolated regions outside [minMeasuredHz, maxMeasuredHz]
 *  - 20 Hz–5,000 Hz: full optimization (max Q = 4.0, gain -10.0 to +6.0 dB) with light Dip Protection
 *  - 5,000–5,500 Hz: smooth transition relaxing weight, maxQ, and gain limits
 *  - > 5,500 Hz: adaptive Gaussian-smoothed error, low-Q broad restraint (Q <= 1.2)
 *    AND combined cascade response cap strictly within ±2.5 dB
 *  - Default max 8 filters, pruning filters with |gain| < 0.15 dB.
 */
export function fitAutoEQ(
  rawFR: FRCurve,
  targetFR: FRCurve,
  options: AutoEQOptions = {},
): PEQFilter[] {
  const prepared = prepareAutoEQ(rawFR, targetFR, options);
  if (!prepared) return [];
  const { freqs, n, sampleRate, alignmentMode, covMinHz, covMaxHz, smoothMaxHz,
    rawError, smoothError, desiredError, weights, boundsForFc, fitOptions } = prepared;
  // Layer 0 also scales the requested correction once, before fitting.
  if (prepared.confidence) {
    for (let i = 0; i < n; i++) desiredError[i] = desiredError[i]! * prepared.confidence[i]!;
  }
  const seed = fitTargetResponsePEQ(freqs, desiredError, fitOptions);
  if (!seed.length || options.baselineOnly) return seed;

  // Only adjust the broad treble objective during refinement. Keep the
  // original taper, gain ceiling and low Q bounds for the final cascade.
  for (let i=0;i<n;i++) {
    const h=freqs[i]!;
    if (h<AUTOEQ_TRANSITION_END_HZ || !weights[i]) continue;
    const support=trebleEvidence(freqs,rawError,h,covMinHz,smoothMaxHz);
    const broad=desiredError[i]!;
    if (support*broad>0) weights[i] = weights[i]!*(1+Math.abs(support));
    else weights[i] = weights[i]!*.5;
  }

  // Refine the actual quantized cascade, leaving the shared export fitter alone.
  const phi = freqs.map(h => Math.sin(Math.PI*h/sampleRate)**2);
  const bandResponse = (f: PEQFilter) => {
    const out = new Float64Array(n);
    evalBiquadFast(f,phi,sampleRate,out);
    return out;
  };
  const filters = seed.slice();
  const bands = filters.map(bandResponse);
  let total = new Float64Array(n);
  for (const band of bands) for (let i=0;i<n;i++) total[i] = total[i]! + band[i]!;
  const accept = fitGuard(freqs,rawError,total,covMinHz,covMaxHz,alignmentMode === "midband_median");
  const protectedCost = (response:Float64Array) => {
    // Keep the quantized solution from trading unweighted air for a smaller fit error.
    let spill = 0;
    for (let i=0;i<n;i++) if (!weights[i]) spill += response[i]!**2;
    const residual = desiredError.map((v,i)=>v-response[i]!);
    const offset = alignmentMode === 'midband_median'
      ? computeBandMedian(freqs,residual,Math.max(200,covMinHz),Math.min(3000,covMaxHz)) : 0;
    let error = 0;
    for (let i=0;i<n;i++) error += weights[i]!*huberLossDb(residual[i]!-offset);
    return error + 2*spill +
      computePositiveProminencePenalty(response,null,fitOptions.dipProtection);
  };
  // A local search must not increase the original boost on deep acoustic nulls.
  const deep = Array.from(freqs.keys()).filter(i=>weights[i]!>0 && rawError[i]!>AUTOEQ_HPTF_MAX_GAIN_DB &&
    rawError[i]! - smoothError[i]! > AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB);
  const anchor = Math.max(0,freqs.findIndex(h=>h>=1000));
  const increasesDip = (trial:Float64Array) => deep.some(i=>
    trial[i]! - trial[anchor]! > total[i]! - total[anchor]! + 1e-8);
  for (const step of [1/24,1/48,1/96]) {
    for (let k=0;k<filters.length;k++) {
      const f = filters[k]!;
      const base = total.map((v,i)=>v-bands[k]![i]!);
      let best = protectedCost(total) + computeDipProtectionPenalty(f,fitOptions.dipProtection);
      for (const sign of [-1,1]) {
        for (const candidate of [
          {...f,fc:Math.round(f.fc*2**(sign*step))},
          {...f,q:Math.round(f.q*(1+sign*step*2)*100)/100},
          {...f,gain:roundTo1Decimal(f.gain+sign*.1)},
        ]) {
          const b = boundsForFc(candidate.fc,candidate.type);
          if (candidate.fc<b.minFc || candidate.fc>b.maxFc ||
              candidate.q<b.minQ || candidate.q>b.maxQ ||
              candidate.gain<b.minGain || candidate.gain>b.maxGain ||
              Math.abs(candidate.gain)<AUTOEQ_PRUNE_GAIN_DB) continue;
          const band = bandResponse(candidate);
          const trial = base.map((v,i)=>v+band[i]!);
          if (trial.some((v,i)=>freqs[i]!>=AUTOEQ_TRANSITION_END_HZ && Math.abs(v)>AUTOEQ_HPTF_MAX_GAIN_DB)) continue;
          const score = protectedCost(trial) + computeDipProtectionPenalty(candidate,fitOptions.dipProtection);
          if (score < best - 1e-8 && !increasesDip(trial) && accept(trial)) {
            filters[k]=candidate;
            bands[k]=band;
            total=trial;
            best=score;
          }
        }
      }
    }
  }
  return refineMeasured(prepared, desiredError, fitOptions, filters, [], accept).sort((a,b)=>a.fc-b.fc);
}

// Only the tonal part enters this search. Local Peak/Dip slots are already
// reserved by Joint Fit and must never be relocated or compensated here.
export function refineMeasured(
  prepared: NonNullable<ReturnType<typeof prepareAutoEQ>>,
  target: Float64Array,
  options: GenericFitOptions,
  seed: PEQFilter[],
  local: readonly PEQFilter[],
  layer0Guard?: (response: Float64Array) => boolean,
): PEQFilter[] {
  if (!seed.length) return seed;
  const { freqs, n, sampleRate, rawError, smoothError, covMinHz, covMaxHz } = prepared;
  const { weights, boundsForFc, dipProtection, combinedResponseCap: cap } = options;
  if (!weights || !boundsForFc || !cap) return seed;
  const taste = cap.referenceDb;
  const phi = freqs.map(h => Math.sin(Math.PI * h / sampleRate) ** 2);
  const render = (f: PEQFilter) => {
    const band = new Float64Array(n);
    evalBiquadFast(f, phi, sampleRate, band);
    return band;
  };
  const sum = (bands: Float64Array[]) => {
    const response = new Float64Array(n);
    for (const band of bands) for (let i = 0; i < n; i++) response[i] = response[i]! + band[i]!;
    return response;
  };
  const valid = (f: PEQFilter) => {
    const b = boundsForFc(f.fc, f.type);
    // Hardware bounds can have a Q floor above the measured treble limit.
    // Reject that move here so Joint Fit can retain the previous feasible fit.
    if (f.q > prepared.boundsForFc(f.fc, f.type).maxQ) return false;
    return f.fc >= b.minFc && f.fc <= b.maxFc && f.q >= b.minQ && f.q <= b.maxQ &&
      f.gain >= b.minGain && f.gain <= b.maxGain && Math.abs(f.gain) >= AUTOEQ_PRUNE_GAIN_DB;
  };
  let levelMask: Float64Array | undefined;
  const cost = (response: Float64Array, w: Float64Array, robust: boolean) =>
    weightedFitLoss(target, response, w, robust, levelMask) + computePositiveProminencePenalty(response, null, dipProtection);
  const penalty = (f: PEQFilter) => computeDipProtectionPenalty(f, dipProtection);
  const initial = sum(seed.map(render));
  const anchor = Math.max(0, freqs.findIndex(h => h >= 1000));
  const deep = Array.from(freqs.keys()).filter(i => prepared.weights[i]! > 0 &&
    rawError[i]! > AUTOEQ_HPTF_MAX_GAIN_DB && rawError[i]! - smoothError[i]! > AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB);
  const protectedBins = local.map(f => freqs.findIndex(h => h >= f.fc)).filter(i => i >= 0);
  const correction = (v: Float64Array) => taste ? v.map((x,i) => x - taste[i]!) : v;
  const guard = layer0Guard ?? fitGuard(freqs, correction(target), correction(initial), covMinHz, covMaxHz, false);

  let best = seed;
  let bestResponse: Float64Array = initial;
  const objective = (filters: PEQFilter[], response: Float64Array) =>
    cost(response, weights, true) + filters.reduce((p,f) => p + penalty(f), 0);
  let bestCost = objective(seed, initial);

  // Compare rounded candidates with the original loss, never their own
  // adaptive weights. Also retain the unweighted error and regional guards.
  function consider(filters: PEQFilter[], response: Float64Array) {
    const score = objective(filters, response);
    if (!(score < bestCost - 1e-8)) return;
    let improvement = 0;
    for (let i = 0; i < n; i++) {
      const db = response[i]! - (taste?.[i] ?? 0);
      if (freqs[i]! >= AUTOEQ_TRANSITION_END_HZ && Math.abs(db) > AUTOEQ_HPTF_MAX_GAIN_DB) return;
      improvement += (target[i]! - bestResponse[i]!) ** 2 - (target[i]! - response[i]!) ** 2;
    }
    if (improvement <= 0) return;
    for (const i of deep) {
      if (response[i]! - response[anchor]! > initial[i]! - initial[anchor]! + 1e-8) return;
      // A relative check alone cannot detect a boost at the anchor itself.
      // Apply Joint Fit's absolute dip limit to device correction only.
      if (response[i]! - (taste?.[i] ?? 0) >
          Math.max(0, smoothError[i]!) + AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB) return;
    }
    if (protectedBins.some(i => Math.abs(response[i]! - target[i]!) >
        Math.abs(initial[i]! - target[i]!) + 0.01)) return;
    if (!guard(correction(response))) return;
    best = filters;
    bestResponse = response;
    bestCost = score;
  }

  // One fixed-weight sweep. Each start owns its filters and residual.
  const sweep = (start: PEQFilter[], initialResponse: Float64Array, step: number, slots?: number[]) => {
    const filters = start.slice();
    let response = initialResponse;
    const residual = new Float64Array(n);
    for (let i = 0; i < n; i++) residual[i] = target[i]! - response[i]!;
    const w = irlsWeights(freqs, residual, weights, HUBER_DELTA_DB);
    for (let k = 0; k < filters.length; k++) {
      if (slots && !slots.includes(k)) continue;
      const f = filters[k]!;
      const band = render(f);
      for (let i = 0; i < n; i++) band[i] = response[i]! - band[i]!;
      let min = cost(response, w, false) + penalty(f);
      for (const candidate of neighbours(f, step)) {
        if (!valid(candidate)) continue;
        const trial = render(candidate);
        for (let i = 0; i < n; i++) trial[i] = trial[i]! + band[i]!;
        const score = cost(trial, w, false) + penalty(candidate);
        if (score < min - 1e-8) {
          min = score;
          filters[k] = candidate;
          response = trial;
        }
      }
    }
    return { filters, response };
  };
  for (const step of [1/48, 1/96]) {
    const trial = sweep(best, bestResponse, step);
    consider(trial.filters, trial.response);
  }

  // Rank by the change in the cascade objective on removal. Gain alone
  // cannot distinguish a useful small shelf from a redundant peaking band.
  const residual = target.map((v,i) => v - bestResponse[i]!);
  if (residual.some((v,i) => Math.abs(v) * prepared.weights[i]! > AUTOEQ_PRUNE_GAIN_DB)) {
    const origin = best;
    const ranked = origin.map((f,k) => {
      const without = render(f);
      for (let i = 0; i < n; i++) without[i] = bestResponse[i]! - without[i]!;
      const loss = cost(without, weights, true) - penalty(f);
      return { k, without, loss };
    }).sort((a,b) => a.loss - b.loss);

    // One exchange per fit, trying the two least costly slots. Every
    // alternative is relative to the same rounded origin and rechecked.
    for (const { k, without } of ranked.slice(0, 2)) {
      const need = target.map((v,i) => v - without[i]!);
      // Removing a nearby filter can shift the residual maximum.
      const sites = relocationSites(freqs, need, prepared.weights, AUTOEQ_PRUNE_GAIN_DB);
      // Bracket the strongest site: the exact maximum can violate a
      // neighbouring region or the high-frequency spill budget.
      const centres: {i:number; fc:number; q?:number}[] = sites.map(i => ({i, fc: Math.round(freqs[i]!)}));
      if (sites.length) {
        const i = sites[0]!;
        for (const shift of [-1/24, 1/24]) {
          centres.push({i, fc: Math.round(freqs[i]! * 2 ** shift)});
        }
      }
      // Supplement point peaks with the strongest two error regions. Both
      // use the same hardware, headroom and unshifted acceptance criteria.
      centres.push(...residualAreas(freqs, need, prepared.weights, AUTOEQ_PRUNE_GAIN_DB).slice(0, 2));
      for (const {i, fc, q: regionQ} of centres) {
        if (fc < covMinHz || fc > covMaxHz || fc >= AUTOEQ_HPTF_ZERO_WEIGHT_HZ) continue;
        const b = boundsForFc(fc, 'PK');
        const gain = roundTo1Decimal(clamp(need[i]!, b.minGain, b.maxGain));
        const q0 = regionQ ?? estimateInitialQ(freqs, need, i);
        for (const qGuess of [q0, q0 * 0.6, q0 * 1.6]) {
          const q = Math.round(clamp(qGuess, b.minQ, b.maxQ) * 100) / 100;
          const candidate: PEQFilter = {...origin[k]!, type: 'PK', fc, gain, q};
          if (!valid(candidate)) continue;
          const trial = render(candidate);
          for (let j = 0; j < n; j++) trial[j] = trial[j]! + without[j]!;
          const filters = origin.slice();
          filters[k] = candidate;
          consider(filters, trial);
          // Project the residual onto the band shape, then re-render the
          // rounded gain exactly (RBJ responses are nonlinear in gain).
          let dot = 0, norm = 0;
          for (let j = 0; j < n; j++) {
            const x = trial[j]! - without[j]!;
            const wx = weights[j]! * x;
            dot += wx * Math.max(-HUBER_DELTA_DB, Math.min(HUBER_DELTA_DB, need[j]!));
            norm += wx * x;
          }
          if (!norm) continue;
          const projected = roundTo1Decimal(clamp(gain * dot / norm, b.minGain, b.maxGain));
          const tuned = {...candidate, gain: projected};
          if (projected === gain || !valid(tuned)) continue;
          const adjusted = render(tuned);
          for (let j = 0; j < n; j++) adjusted[j] = adjusted[j]! + without[j]!;
          const alternative = origin.slice();
          alternative[k] = tuned;
          consider(alternative, adjusted);
        }
      }
    }

    // Two deterministic restarts in addition to the existing solution. Keep
    // the strongest slots as anchors to bound work during live slider moves.
    if (ranked.length >= 2) {
      const slots = ranked.slice(0, 2).map(r => r.k);
      const kept = sum(origin.filter((_,k) => !slots.includes(k)).map(render));
      const need = target.map((v,i) => v - kept[i]!);
      const starts = restartLayouts(freqs, need, prepared.weights, AUTOEQ_PRUNE_GAIN_DB);
      for (const sites of starts) {
        const layout = origin.slice();
        for (const [j,k] of slots.entries()) {
          const i = sites[j]!;
          const fc = Math.round(freqs[i]!);
          const b = boundsForFc(fc, 'PK');
          layout[k] = {
            ...origin[k]!, type: 'PK', fc,
            gain: roundTo1Decimal(clamp(need[i]!, b.minGain, b.maxGain)),
            q: Math.round(clamp(estimateInitialQ(freqs, need, i), b.minQ, b.maxQ) * 100) / 100,
          };
        }
        if (slots.some(k => !valid(layout[k]!) || layout[k]!.fc < covMinHz ||
            layout[k]!.fc > covMaxHz || layout[k]!.fc >= AUTOEQ_HPTF_ZERO_WEIGHT_HZ)) continue;
        const response = sum(layout.map(render));
        const coarse = sweep(layout, response, 1/16, slots);
        const fine = sweep(coarse.filters, coarse.response, 1/48);
        consider(layout, response);
        consider(coarse.filters, coarse.response);
        consider(fine.filters, fine.response);
      }
    }
  }
  // Keep the absolute-level solution as the starting point. Every candidate
  // of the Joint Fit offset pass gets its own level estimate. Continue using
  // the same unshifted regional, deep-dip and Peak/Dip acceptance checks.
  if (taste) {
    levelMask = prepared.weights;
    bestCost = objective(best, bestResponse);
    for (const step of [1/24, 1/96]) {
      const trial = sweep(best, bestResponse, step);
      consider(trial.filters, trial.response);
    }
  }
  return best;
}
