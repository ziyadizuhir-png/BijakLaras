/**
 * "My Sound" v2 realized-curve aggregator, IEM-level deduplicator, Effective Sample Size (N_eff),
 * circular-learning guard, and honest Confidence Band engine.
 *
 * STRICT RULES:
 *  - Realized excludes Layer B. personalTargets adds recurring cuts to preference only.
 *  - Excludes `listeningTrimDb` / Master Volume completely.
 *  - Isolates aggregation strictly by `rigType` (BK-5128 vs IEC-711 vs OTHER).
 *  - Deduplicates per unique `iemId` (keeping only the latest `confirmedAt` session).
 *  - Sessions with `w_i <= 0` NEVER inflate `iemCount`, `N_eff`, or confidence levels.
 *  - Sessions starting from `mySound` / `my_sound` without independent blind verification
 *    or meaningful Layer A deviation are dampened to prevent circular self-confirmation.
 *
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 */

import type {
  ConfidenceLevel,
  FRCurve,
  IEMSessionSnapshot,
  LayerAState,
  MySoundProfileStatus,
  MySoundResult,
  PEQFilter,
  RigType,
} from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { computeBandMedian, smoothLogGaussian, DEFAULT_REF_HZ, interpolateLogLinear, normalizeAtFrequency } from './grid.ts';
import { computeLayerAResponse, getMaxAbsLayerADelta } from './layerA.ts';

export const CONFIDENCE_HIGH_MIN_NEFF = 2.5;
export const CONFIDENCE_HIGH_MIN_WEIGHT = 2.5;
export const CONFIDENCE_HIGH_MIN_VERIFIED = 2;
export const CONFIDENCE_HIGH_MAX_SIGMA_DB = 2.0;

export const CONFIDENCE_MEDIUM_MIN_NEFF = 1.8;
export const CONFIDENCE_MEDIUM_MIN_WEIGHT = 1.5;
export const CONFIDENCE_MEDIUM_MAX_SIGMA_DB = 3.5;

export const DAMPEN_FACTOR_HIGH = 1.0;
export const DAMPEN_FACTOR_MEDIUM = 0.6;
export const DAMPEN_FACTOR_LOW_MULTI_IEM = 0.25;
export const DAMPEN_FACTOR_LOW_SINGLE_IEM = 0.0;

/** Minimum Layer A deviation (dB) required for a `mySound`-seeded session to count as independent evidence. */
export const CIRCULAR_MIN_LAYER_A_DELTA_DB = 0.5;
/** Weight dampening multiplier for unverified `mySound`-seeded sessions. */
export const CIRCULAR_UNVERIFIED_WEIGHT_FACTOR = 0.25;
/** Weight dampening multiplier for verbatim-accepted `mySound`-seeded sessions (< 0.5 dB change). */
export const CIRCULAR_VERBATIM_WEIGHT_FACTOR = 0.35;

/** Huber M-estimator transition threshold (dB): residuals <= 1.5 dB keep full linear weight. */
export const ROBUST_HUBER_DELTA_DB = 1.5;
/** Maximum IRLS iterations for weighted Huber location estimate (converges cleanly in <= 8 steps). */
const ROBUST_IRLS_ITERATIONS = 8;

/**
 * Computes the weighted median of `values` with non-negative `weights`.
 * Used as a high-breakdown (50%) starting point for robust averaging so a single
 * extreme outlier IEM cannot hijack the estimate.
 */
export function computeWeightedMedian(
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
): number {
  const n = Math.min(values.length, weights.length);
  const pairs: Array<{ v: number; w: number }> = [];
  let totalW = 0;

  for (let i = 0; i < n; i++) {
    const v = values[i] ?? 0;
    const w = weights[i] ?? 0;
    if (Number.isFinite(v) && Number.isFinite(w) && w > 0) {
      pairs.push({ v, w });
      totalW += w;
    }
  }

  if (pairs.length === 0 || totalW <= 1e-12) {
    return 0;
  }
  if (pairs.length === 1) {
    return pairs[0]!.v;
  }

  pairs.sort((a, b) => a.v - b.v);

  const half = totalW * 0.5;
  let cumW = 0;
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    const prevCum = cumW;
    cumW += p.w;
    if (Math.abs(cumW - half) <= 1e-12 && i + 1 < pairs.length) {
      // Exact tie at 50% cumulative weight -> midpoint of straddling values
      return 0.5 * (p.v + pairs[i + 1]!.v);
    }
    if (cumW > half && prevCum <= half) {
      return p.v;
    }
  }

  return pairs[pairs.length - 1]!.v;
}

/**
 * Computes a robust weighted average via Iteratively Reweighted Least Squares (IRLS)
 * with a Huber loss initialized at the weighted median:
 *  - For N <= 2: reduces cleanly to the standard weighted mean.
 *  - For N >= 3 with tight agreement (|residual| <= huberDeltaDb): matches the smooth weighted mean.
 *  - For N >= 3 with an outlier (|residual| > huberDeltaDb): smoothly down-weights the outlier
 *    by `huberDeltaDb / |residual|` so a single bad seal or divergent IEM cannot pull My Sound off-target.
 */
export function computeRobustWeightedMean(
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
  huberDeltaDb: number = ROBUST_HUBER_DELTA_DB,
): number {
  const n = Math.min(values.length, weights.length);
  let validCount = 0;
  let wSum = 0;
  let vwSum = 0;

  for (let i = 0; i < n; i++) {
    const v = values[i] ?? 0;
    const w = weights[i] ?? 0;
    if (Number.isFinite(v) && Number.isFinite(w) && w > 0) {
      validCount++;
      wSum += w;
      vwSum += w * v;
    }
  }

  if (validCount === 0 || wSum <= 1e-12) {
    return 0;
  }
  if (validCount <= 2 || !Number.isFinite(huberDeltaDb) || huberDeltaDb <= 0) {
    return vwSum / wSum;
  }

  let mu = computeWeightedMedian(values, weights);

  for (let iter = 0; iter < ROBUST_IRLS_ITERATIONS; iter++) {
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const v = values[i] ?? 0;
      const w = weights[i] ?? 0;
      if (!Number.isFinite(v) || !Number.isFinite(w) || w <= 0) continue;

      const absRes = Math.abs(v - mu);
      const huberFactor = absRes <= huberDeltaDb ? 1.0 : huberDeltaDb / absRes;
      const effW = w * huberFactor;
      num += effW * v;
      den += effW;
    }
    if (den <= 1e-12) break;
    const nextMu = num / den;
    if (Math.abs(nextMu - mu) < 1e-6) {
      mu = nextMu;
      break;
    }
    mu = nextMu;
  }

  return mu;
}

/**
 * Computes the unbiased weighted sample standard deviation using reliability-weights
 * Bessel correction:
 *   s_unbiased = sqrt( (N_eff / (N_eff - 1)) * (sum(w_i * (x_i - mean)^2) / sum(w_i)) )
 * where N_eff = (sum(w_i))^2 / sum(w_i^2).
 * Returns 0 when N_eff <= 1 (e.g. a single valid IEM where spread is undefined).
 */
export function computeUnbiasedWeightedStdDev(
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
): number {
  const n = Math.min(values.length, weights.length);
  let wSum = 0;
  let wSqSum = 0;
  let wxSum = 0;

  for (let i = 0; i < n; i++) {
    const v = values[i] ?? 0;
    const w = weights[i] ?? 0;
    if (Number.isFinite(v) && Number.isFinite(w) && w > 0) {
      wSum += w;
      wSqSum += w * w;
      wxSum += w * v;
    }
  }

  if (wSum <= 1e-12 || wSqSum <= 1e-12) {
    return 0;
  }

  const nEff = (wSum * wSum) / wSqSum;
  if (nEff <= 1 + 1e-9) {
    return 0;
  }

  const mean = wxSum / wSum;
  let weightedSqDev = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i] ?? 0;
    const w = weights[i] ?? 0;
    if (Number.isFinite(v) && Number.isFinite(w) && w > 0) {
      const diff = v - mean;
      weightedSqDev += w * diff * diff;
    }
  }

  const biasedVar = weightedSqDev / wSum;
  const unbiasedVar = (nEff / (nEff - 1)) * biasedVar;
  return Math.sqrt(Math.max(0, unbiasedVar));
}

/**
 * Computes the truthful realized frequency response of a tuned IEM:
 *   EffectiveFR(f) = normalize1kHz(RawFR(f) + H_Layer0(f) + H_LayerA(f))
 * Strictly excludes Layer B Peak & Dip filters and `listeningTrimDb`.
 */
export function computeEffectiveFR(
  rawFR: FRCurve,
  layer0Filters: readonly PEQFilter[],
  layerA: LayerAState,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): Float64Array {
  const { freqs, spl } = rawFR;
  const n = freqs.length;

  const layer0Resp = cascadeMagnitudeDb(layer0Filters, freqs, sampleRate);
  const layerAResp = computeLayerAResponse(layerA, freqs, sampleRate);

  const combined = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    combined[i] = (spl[i] ?? 0) + (layer0Resp[i] ?? 0) + (layerAResp[i] ?? 0);
  }

  return normalizeAtFrequency(freqs, combined, DEFAULT_REF_HZ);
}

/**
 * Deduplicates confirmed sessions at the IEM level:
 * filters to `rigType` and keeps only the single latest (`confirmedAt`) session per unique `iemId`.
 */
export function deduplicateSessionsByIEM(
  sessions: readonly IEMSessionSnapshot[],
  rigType: RigType,
): IEMSessionSnapshot[] {
  const latestByIem = new Map<string, IEMSessionSnapshot>();

  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i];
    if (!session || session.rigType !== rigType) {
      continue;
    }

    const existing = latestByIem.get(session.iemId);
    if (!existing || session.confirmedAt >= existing.confirmedAt) {
      latestByIem.set(session.iemId, session);
    }
  }

  return Array.from(latestByIem.values());
}

/**
 * Returns true if a historical session was tuned against the deprecated JM-1 / v1 4-slider base.
 * Excluding these by default from IEF 2025 My Sound prevents flat JM-1 sessions from skewing
 * IEF 2025 averages (-2.9 dB @ 30 Hz, +1.7 dB @ 200 Hz, -3.4 dB @ 8 kHz).
 */
export function isLegacyJm1Session(session: IEMSessionSnapshot): boolean {
  return session.startingMode === 'jm1' || session.layerA.schema === 'v1_4slider';
}

export interface ComputeMySoundOptions {
  preferenceWeights?: ReadonlyMap<string,Float64Array>;
  /** Include legacy JM-1 / v1_4slider sessions when explicitly requested (default: false). */
  includeLegacyJm1?: boolean;
}

/**
 * Evaluates a single session's effective contribution weight and whether it counts as
 * an independent confirmed IEM (decoupled from Blind A/B — guarding only against
 * circular verbatim `mySound` self-confirmation).
 */
export function computeEffectiveSessionContribution(session: IEMSessionSnapshot): {
  effectiveWeight: number;
  countsAsIndependentVerified: boolean;
  dampenedForCircularity: boolean;
} {
  // Decoupled from legacy Blind A/B quality penalties:
  // Any explicitly excluded session (qualityWeight <= 0 or non-finite) stays excluded,
  // while every valid confirmed session (including legacy 0.25 / 0.5 sessions) starts at 1.0.
  const hasPositiveWeight =
    Number.isFinite(session.qualityWeight) && session.qualityWeight > 0;

  if (!hasPositiveWeight) {
    return {
      effectiveWeight: 0,
      countsAsIndependentVerified: false,
      dampenedForCircularity: false,
    };
  }

  const baseWeight = 1.0;

  const isMySoundSeeded =
    session.startingMode === 'mySound' || session.startingMode === 'my_sound';

  if (!isMySoundSeeded) {
    return {
      effectiveWeight: baseWeight,
      countsAsIndependentVerified: true,
      dampenedForCircularity: false,
    };
  }

  const maxAbsLayerA = getMaxAbsLayerADelta(session.layerA);

  // Accepting the My Sound starting curve verbatim (< 0.5 dB change) does not provide
  // independent variance evidence — dampen to prevent circular self-confirmation.
  if (maxAbsLayerA < CIRCULAR_MIN_LAYER_A_DELTA_DB) {
    return {
      effectiveWeight: baseWeight * CIRCULAR_VERBATIM_WEIGHT_FACTOR,
      countsAsIndependentVerified: false,
      dampenedForCircularity: true,
    };
  }

  return {
    effectiveWeight: baseWeight,
    countsAsIndependentVerified: true,
    dampenedForCircularity: false,
  };
}

/**
 * Aggregates personal sound preference ("My Sound" v2) across unique IEMs within a single `rigType`.
 *  - Never mixes rigs, never uses Layer B, and never reads `listeningTrimDb`.
 *  - Excludes legacy JM-1 / v1_4slider sessions by default so IEF 2025 profiles stay pure.
 *  - Decoupled from Blind A/B verification: every independently confirmed session contributes fairly.
 *  - Uses robust Huber IRLS averaging (seeded from weighted median) to resist single-IEM outliers.
 *  - Computes Effective Sample Size N_eff = (sum(w_i))^2 / sum(w_i^2) strictly over sessions with w_i > 0.
 *  - Assigns honest overall `profileStatus`: `'provisional'` | `'verified'` | `'high_confidence'`.
 */
export function computeMySound(
  sessions: readonly IEMSessionSnapshot[],
  rigType: RigType,
  baseTarget: FRCurve,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
  options: ComputeMySoundOptions = {},
): MySoundResult {
  const freqs = new Float64Array(baseTarget.freqs);
  const baseSpl = new Float64Array(baseTarget.spl);
  const n = freqs.length;
  const includeLegacyJm1 = options.includeLegacyJm1 ?? false;

  const deduped = deduplicateSessionsByIEM(sessions, rigType);
  const totalDeduplicatedCount = deduped.length;

  const meanDelta = new Float64Array(n);
  const stdDev = new Float64Array(n);
  const confidence: ConfidenceLevel[] = new Array<ConfidenceLevel>(n).fill('low');

  const deltas: Float64Array[] = [];
  const weights: number[] = [];
  const reliability: (Float64Array|undefined)[] = [];
  const minMeasuredHzList: number[] = [];
  const maxMeasuredHzList: number[] = [];
  const isVerifiedList: boolean[] = [];
  let weightSum = 0;
  let weightSqSum = 0;
  let verifiedIemCount = 0;
  let excludedLegacyCount = 0;

  for (let sIdx = 0; sIdx < deduped.length; sIdx++) {
    const session = deduped[sIdx]!;
    if (!includeLegacyJm1 && isLegacyJm1Session(session)) {
      excludedLegacyCount++;
      continue;
    }

    const contrib = computeEffectiveSessionContribution(session);
    if (contrib.effectiveWeight <= 0) {
      continue;
    }

    let effectiveSpl = computeEffectiveFR(
      session.rawFR,
      session.layer0Filters,
      session.layerA,
      sampleRate,
    );

    // Align defensively if session grid differs from baseTarget grid
    if (session.rawFR.freqs.length !== n) {
      effectiveSpl = interpolateLogLinear(session.rawFR.freqs, effectiveSpl, freqs).spl;
      effectiveSpl = normalizeAtFrequency(freqs, effectiveSpl, DEFAULT_REF_HZ);
    }

    const delta = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      delta[i] = (effectiveSpl[i] ?? 0) - (baseSpl[i] ?? 0);
    }

    const rawMinHz = session.rawFR.minMeasuredHz;
    const rawMaxHz = session.rawFR.maxMeasuredHz;
    const minHz = Number.isFinite(rawMinHz) && rawMinHz! > 0 ? rawMinHz! : 20;
    const maxHz = Number.isFinite(rawMaxHz) && rawMaxHz! > minHz ? rawMaxHz! : 20000;

    deltas.push(delta);
    weights.push(contrib.effectiveWeight);
    reliability.push(options.preferenceWeights?.get(session.iemId));
    minMeasuredHzList.push(minHz);
    maxMeasuredHzList.push(maxHz);
    isVerifiedList.push(contrib.countsAsIndependentVerified);
    weightSum += contrib.effectiveWeight;
    weightSqSum += contrib.effectiveWeight * contrib.effectiveWeight;
    if (contrib.countsAsIndependentVerified) {
      verifiedIemCount++;
    }
  }

  const validIemCount = deltas.length;
  if (validIemCount === 0 || weightSum <= 1e-12) {
    return {
      rigType,
      iemCount: 0,
      totalDeduplicatedCount,
      excludedLegacyCount,
      effectiveSampleSize: 0,
      totalWeight: 0,
      verifiedIemCount: 0,
      profileStatus: 'provisional',
      freqs,
      baseTarget: baseSpl,
      meanDelta,
      stdDev,
      mySound: new Float64Array(baseSpl),
      confidence,
    };
  }

  const effectiveSampleSize = weightSqSum > 1e-12 ? (weightSum * weightSum) / weightSqSum : 0;
  const covValues = new Float64Array(validIemCount);
  const covWeights = new Float64Array(validIemCount);
  const freqEps = 1e-6;

  let highBandPoints = 0;
  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 0;
    let covCount = 0;
    let covWSum = 0;
    let covWSqSum = 0;
    let covWeightedValSum = 0;
    let covVerifiedCount = 0;

    for (let s = 0; s < validIemCount; s++) {
      if (f < minMeasuredHzList[s]! - freqEps || f > maxMeasuredHzList[s]! + freqEps) {
        continue;
      }
      const val = deltas[s]![i] ?? 0;
      const w = (weights[s] ?? 0) * (reliability[s]?.[i] ?? 1);
      covValues[covCount] = val;
      covWeights[covCount] = w;
      covCount++;
      covWSum += w;
      covWSqSum += w * w;
      covWeightedValSum += w * val;
      if (isVerifiedList[s]) {
        covVerifiedCount++;
      }
    }

    // Outside all measured FR coverage: report neutral 0 dB delta and honest 'low' confidence
    if (covCount === 0 || covWSum <= 1e-12) {
      meanDelta[i] = 0;
      stdDev[i] = 0;
      confidence[i] = 'low';
      continue;
    }

    const covNEff = covWSqSum > 1e-12 ? (covWSum * covWSum) / covWSqSum : 0;
    const activeValues = covValues.subarray(0, covCount);
    const activeWeights = covWeights.subarray(0, covCount);

    // Robust Huber IRLS location estimate resists single-IEM outliers while remaining smooth
    const robustCenter = computeRobustWeightedMean(activeValues, activeWeights, ROBUST_HUBER_DELTA_DB);
    meanDelta[i] = robustCenter;

    // Keep honest spread (unbiased Bessel-corrected weighted sample std dev) so small-N
    // profiles (N = 2..4) do not underestimate genuine uncertainty in the Confidence Band.
    const sampleMean = covWeightedValSum / covWSum;
    let weightedVarSum = 0;
    for (let k = 0; k < covCount; k++) {
      const w = activeWeights[k] ?? 0;
      const diff = (activeValues[k] ?? 0) - sampleMean;
      weightedVarSum += w * diff * diff;
    }
    const biasedVar = weightedVarSum / covWSum;
    const unbiasedVar =
      covNEff > 1 + 1e-9
        ? (covNEff / (covNEff - 1)) * biasedVar
        : 0;
    const sigma = Math.sqrt(Math.max(0, unbiasedVar));
    stdDev[i] = sigma;

    if (
      covNEff >= CONFIDENCE_HIGH_MIN_NEFF &&
      covWSum >= CONFIDENCE_HIGH_MIN_WEIGHT &&
      covVerifiedCount >= CONFIDENCE_HIGH_MIN_VERIFIED &&
      sigma <= CONFIDENCE_HIGH_MAX_SIGMA_DB
    ) {
      confidence[i] = 'high';
      highBandPoints++;
    } else if (
      covNEff >= CONFIDENCE_MEDIUM_MIN_NEFF &&
      covWSum >= CONFIDENCE_MEDIUM_MIN_WEIGHT &&
      sigma <= CONFIDENCE_MEDIUM_MAX_SIGMA_DB
    ) {
      confidence[i] = 'medium';
    } else {
      confidence[i] = 'low';
    }
  }

  const highRatio = n > 0 ? highBandPoints / n : 0;
  let profileStatus: MySoundProfileStatus = 'provisional';
  if (
    effectiveSampleSize >= CONFIDENCE_HIGH_MIN_NEFF &&
    weightSum >= CONFIDENCE_HIGH_MIN_WEIGHT &&
    verifiedIemCount >= CONFIDENCE_HIGH_MIN_VERIFIED &&
    highRatio >= 0.5
  ) {
    profileStatus = 'high_confidence';
  } else if (
    verifiedIemCount >= 1 &&
    effectiveSampleSize >= CONFIDENCE_MEDIUM_MIN_NEFF &&
    weightSum >= CONFIDENCE_MEDIUM_MIN_WEIGHT
  ) {
    profileStatus = 'verified';
  }

  const rawMySound = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rawMySound[i] = (baseSpl[i] ?? 0) + (meanDelta[i] ?? 0);
  }
  const mySound = normalizeAtFrequency(freqs, rawMySound, DEFAULT_REF_HZ);

  return {
    rigType,
    iemCount: validIemCount,
    totalDeduplicatedCount,
    excludedLegacyCount,
    effectiveSampleSize,
    totalWeight: weightSum,
    verifiedIemCount,
    profileStatus,
    freqs,
    baseTarget: baseSpl,
    meanDelta,
    stdDev,
    mySound,
    confidence,
  };
}

/**
 * Dampen tonal preference only. Resonance has its own evidence weight.
 *  - 'high' confidence   : 1.00 * meanDelta
 *  - 'medium' confidence : 0.60 * meanDelta
 *  - 'low' confidence    : 0.00 if iemCount < 2, else 0.25 * meanDelta
 * Re-normalized to 1,000 Hz = 0 dB.
 */
export function computeDampenedTarget(mySoundResult: MySoundResult): FRCurve {
  const { freqs, baseTarget, meanDelta, confidence, iemCount, rigType } = mySoundResult;
  const n = freqs.length;
  const raw = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const level = confidence[i] ?? 'low';
    let factor: number;
    if (level === 'high') {
      factor = DAMPEN_FACTOR_HIGH;
    } else if (level === 'medium') {
      factor = DAMPEN_FACTOR_MEDIUM;
    } else {
      factor = iemCount < 2 ? DAMPEN_FACTOR_LOW_SINGLE_IEM : DAMPEN_FACTOR_LOW_MULTI_IEM;
    }
    const tonal = mySoundResult.autoEq?.tonal[i] ?? meanDelta[i] ?? 0;
    const resonance = mySoundResult.autoEq?.resonance[i] ?? 0;
    raw[i] = (baseTarget[i] ?? 0) + factor * tonal + resonance;
  }

  const normalized = normalizeAtFrequency(freqs, raw, DEFAULT_REF_HZ);

  return {
    freqs: new Float64Array(freqs),
    spl: normalized,
    ppo: 48,
    rigType,
    sourceName: `My Sound Dampened (${rigType})`,
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

export interface MySoundLOOCVFold {
  iemId: string;
  predictionRmseDb: number;
}

export interface MySoundLOOCVResult {
  foldCount: number;
  meanRmseDb: number;
  maxRmseDb: number;
  outlierIemId: string | null;
  folds: MySoundLOOCVFold[];
}

/**
 * Lightweight Leave-One-Out Cross-Validation (LOOCV) diagnostic for My Sound (20–5,000 Hz).
 * Measures how reliably the dampened My Sound built from N-1 IEMs predicts the held-out Nth IEM,
 * surfacing single-IEM fit/seal outliers without altering My Sound aggregation.
 */
export function computeMySoundLOOCV(
  sessions: readonly IEMSessionSnapshot[],
  rigType: RigType,
  baseTarget: FRCurve,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
  options: ComputeMySoundOptions = {},
): MySoundLOOCVResult {
  const includeLegacyJm1 = options.includeLegacyJm1 ?? false;
  const deduped = deduplicateSessionsByIEM(sessions, rigType).filter(
    (s) =>
      (includeLegacyJm1 || !isLegacyJm1Session(s)) &&
      computeEffectiveSessionContribution(s).effectiveWeight > 0,
  );

  if (deduped.length < 3) {
    return {
      foldCount: 0,
      meanRmseDb: 0,
      maxRmseDb: 0,
      outlierIemId: null,
      folds: [],
    };
  }

  const freqs = baseTarget.freqs;
  const n = freqs.length;
  const folds: MySoundLOOCVFold[] = [];
  let sumRmse = 0;
  let maxRmse = 0;
  let maxIemId: string | null = null;

  for (let i = 0; i < deduped.length; i++) {
    const heldOut = deduped[i]!;
    const train = deduped.filter((_, idx) => idx !== i);
    const trained = computeMySound(train, rigType, baseTarget, sampleRate, options);
    const predicted = computeDampenedTarget(trained);

    let actualSpl = computeEffectiveFR(
      heldOut.rawFR,
      heldOut.layer0Filters,
      heldOut.layerA,
      sampleRate,
    );
    if (heldOut.rawFR.freqs.length !== n) {
      actualSpl = interpolateLogLinear(heldOut.rawFR.freqs, actualSpl, freqs).spl;
      actualSpl = normalizeAtFrequency(freqs, actualSpl, DEFAULT_REF_HZ);
    }

    let sse = 0;
    let count = 0;
    for (let k = 0; k < n; k++) {
      if ((freqs[k] ?? 0) <= 5000) {
        const d = (predicted.spl[k] ?? 0) - (actualSpl[k] ?? 0);
        sse += d * d;
        count++;
      }
    }
    const rmse = count > 0 ? Math.sqrt(sse / count) : 0;
    folds.push({ iemId: heldOut.iemId, predictionRmseDb: rmse });
    sumRmse += rmse;
    if (rmse > maxRmse) {
      maxRmse = rmse;
      maxIemId = heldOut.iemId;
    }
  }

  return {
    foldCount: folds.length,
    meanRmseDb: sumRmse / folds.length,
    maxRmseDb: maxRmse,
    outlierIemId: maxRmse > 1.5 ? maxIemId : null,
    folds,
  };
}

// Beta 5: frequency-dependent Gaussian FWHM in octaves, with gradual transitions.
// Never borrow samples from outside the measured interval.
export function smoothPreference(freqs: Float64Array, delta: Float64Array, covered: boolean[]) {
  const logs = freqs.map((f) => Math.log2(f));
  const out = delta.map((value, i) => {
    if (!covered[i]) return 0;
    const f = freqs[i]!;
    const ramp = (a: number, b: number) =>
      Math.max(0, Math.min(1, Math.log(f / a) / Math.log(b / a)));
    const width = 1 / 6 + ramp(3500, 4500) / 6 + ramp(7000, 9000) / 6 + ramp(9000, 12000) / 2;
    const sigma = width / Math.sqrt(8 * Math.LN2);
    let sum = value,
      weight = 1;
    for (const step of [-1, 1]) {
      for (let j = i + step; covered[j]; j += step) {
        const distance = (logs[j]! - logs[i]!) / sigma;
        if (Math.abs(distance) > 4) break;
        const w = Math.exp(-0.5 * distance * distance);
        sum += w * delta[j]!;
        weight += w;
      }
    }
    return sum / weight;
  });
  const normalized = normalizeAtFrequency(freqs, out);
  return normalized.map((v, i) => (covered[i] ? v : 0));
}

export function personalTargets(
  sessions: readonly IEMSessionSnapshot[],
  rig: RigType,
  base: FRCurve,
  sr: number,
  localFilters: readonly PEQFilter[] = [],
  checksum?: string | null,
) {
  const realized = computeMySound(sessions, rig, base, sr);
  // Only independent votes may influence Smooth, Raw, confidence, or recurring
  // peak evidence. Keep every eligible playback snapshot in Realized above.
  const valid = deduplicateSessionsByIEM(sessions, rig).filter((s) => {
    if (isLegacyJm1Session(s) || !computeEffectiveSessionContribution(s).countsAsIndependentVerified) {
      return false;
    }
    const seeded = s.startingMode === 'mySound' || s.startingMode === 'my_sound';
    return !seeded || s.startingTarget?.rigType === rig;
  });
  const { freqs } = base;
  // Rebase the inherited tonal change onto the current reference. Realized FR
  // retains device residuals. Recurring cuts are evaluated separately below.
  const isolated = valid.map((s) => {
    const seed = s.startingTarget;
    const seeded = s.startingMode === 'mySound' || s.startingMode === 'my_sound';
    let spl = base.spl;
    if (seeded && seed && seed.rigType === rig) {
      const tonal = seed.targetDb.map((v, i) => v - seed.baseDb[i]! - seed.resonanceDb[i]!);
      const delta = interpolateLogLinear(seed.freqs, tonal, freqs).spl;
      spl = base.spl.map((v, i) => v + delta[i]!);
    }
    return { ...s, rawFR: { ...s.rawFR, freqs, spl }, layer0Filters: [] };
  });
  // Do not subtract an IEM error from the isolated preference. Reduce its
  // local vote only where the user's change opposes a broad baseline error.
  const preferenceWeights = new Map<string,Float64Array>();
  for (const s of valid) {
    if (!checksum || s.targetChecksum!==checksum || s.startingMode!=='ief2025') continue;
    const lo=Math.max(20,s.rawFR.minMeasuredHz ?? 20,base.minMeasuredHz ?? 20);
    const hi=Math.min(10000,s.rawFR.maxMeasuredHz ?? 20000,base.maxMeasuredHz ?? 20000);
    const grid=freqs.filter(f=>f>=lo && f<hi);
    if (grid.filter(f=>f>=200 && f<=3000).length<3) continue;
    const rate=s.peqSnapshot?.sampleRate ?? sr;
    const raw=interpolateLogLinear(s.rawFR.freqs,s.rawFR.spl,grid).spl;
    const neutral=interpolateLogLinear(freqs,base.spl,grid).spl;
    const error=cascadeMagnitudeDb(s.layer0Filters,grid,rate).map((v,i)=>v+raw[i]!-neutral[i]!);
    const offset=computeBandMedian(grid,error,200,3000);
    const broad=smoothLogGaussian(grid,error,1/3);
    const adjustment=computeLayerAResponse(s.layerA,grid,rate);
    const pivot=computeBandMedian(grid,adjustment,200,3000);
    const weights=new Float64Array(freqs.length).fill(1);
    const start=freqs.indexOf(grid[0]!);
    for (let i=0;i<grid.length;i++) {
      const residual=broad[i]!-offset, change=adjustment[i]!-pivot;
      if (change*residual>=0) continue;
      // Heuristic: ignore sub-0.5 dB errors, retain at least half a vote.
      const taper=Math.min(1,(10000-grid[i]!)/2000);
      weights[start+i]=1-taper*Math.min(.5,Math.abs(change)/2,Math.max(0,Math.abs(residual)-.5)/2);
    }
    preferenceWeights.set(s.iemId,weights);
  }
  const preference = computeMySound(isolated, rig, base, sr, {preferenceWeights});
  const covered = Array.from(freqs, (f) =>
    valid.some((s) => f >= (s.rawFR.minMeasuredHz ?? 20) && f <= (s.rawFR.maxMeasuredHz ?? 20000)),
  );
  const sharedCut = new Float64Array(freqs.length);
  const transferCut = new Float64Array(freqs.length);
  const marks = valid
    .flatMap((s) =>
      s.layerB
        .filter((b) => b.enabled && (b.kind === 'dip' || b.gain < 0)
          && b.fc >= (s.rawFR.minMeasuredHz ?? 20) && b.fc <= (s.rawFR.maxMeasuredHz ?? 20000))
        .map((b) => ({
          filter: b,
          weight: computeEffectiveSessionContribution(s).effectiveWeight,
          independent: computeEffectiveSessionContribution(s).countsAsIndependentVerified,
          min: s.rawFR.minMeasuredHz ?? 20,
          max: s.rawFR.maxMeasuredHz ?? 20000,
          id: s.iemId,
          kind: b.kind,
          fc: b.fc,
        })),
    )
    .sort((a, b) => a.fc - b.fc);
  const patterns = [];
  for (const kind of ['peak', 'dip'] as const) {
    const band = marks.filter((m) => m.kind === kind);
    for (let i = 0; i < band.length;) {
      const low = band[i]!.fc;
      let j = i + 1;
      while (j < band.length && Math.log2(band[j]!.fc / low) <= 1 / 6) j++;
      const count = new Set(band.slice(i, j).map((m) => m.id)).size;
      if (count < 2) {
        i++;
        continue;
      }
      const high = band[j - 1]!.fc;
      const overlaps = localFilters.some(f => f.enabled && f.gain < 0 &&
        f.fc >= low / 2 ** (1/6) && f.fc <= high * 2 ** (1/6));
      const group = band.slice(i, j);
      const commonLow = Math.max(...group.map(m => m.min));
      const commonHigh = Math.min(...group.map(m => m.max));
      const applied = kind === 'peak' && !overlaps && low >= commonLow && high <= commonHigh;
      const eligible = valid.filter(s => (s.rawFR.minMeasuredHz ?? 20) <= low &&
        (s.rawFR.maxMeasuredHz ?? 20000) >= high).length;

      // A My Sound seed accepted unchanged cannot corroborate itself.
      const independent = group.filter(m => m.independent);
      const verified = independent.filter(m => m.filter.reSeatVerified === true);
      const verifiedCount = new Set(verified.map(m => m.id)).size;
      const confirmed = verifiedCount >= 2;
      const evidence = confirmed ? verified : independent;
      const support = new Set(evidence.map(m => m.id)).size;
      // Use the upper edge for groups straddling 6 kHz. Never let other IEMs'
      // tonal agreement turn a provisional treble mark into an AutoEQ cut.
      const canTransfer = applied && support >= 2 && (high < 6000 || confirmed);
      const strength = confirmed
        ? (support >= 3 ? DAMPEN_FACTOR_HIGH : DAMPEN_FACTOR_MEDIUM)
        : (support >= 3 ? DAMPEN_FACTOR_MEDIUM : DAMPEN_FACTOR_LOW_MULTI_IEM);
      const autoEqWeight = canTransfer ? strength * support / eligible : 0;

      function addEnvelope(marks: typeof group, envelope: Float64Array, scale: number) {
        // Each IEM gets one vote, even with multiple marks in this group.
        const votes = new Map<string, typeof group>();
        for (const mark of marks) {
          const vote = votes.get(mark.id) ?? [];
          vote.push(mark);
          votes.set(mark.id, vote);
        }
        const responses = Array.from(votes.values(), vote => ({
          weight: vote[0]!.weight,
          db: cascadeMagnitudeDb(vote.map(m => m.filter), freqs, sr).map(v => v / vote.length),
        }));
        const weights = responses.map(r => r.weight);
        freqs.forEach((f, k) => {
          if (f < commonLow || f > commonHigh) return;
          const cut = computeRobustWeightedMean(responses.map(r => r.db[k]!), weights);
          envelope[k] = Math.min(envelope[k]!, scale * cut);
        });
      }
      if (applied) addEnvelope(group, sharedCut, 1);
      if (autoEqWeight > 0) addEnvelope(evidence, transferCut, autoEqWeight);
      patterns.push({ kind, low, high, count, applied, eligible, verifiedCount, autoEqWeight });
      i = j;
    }
  }
  const normalizedCut = normalizeAtFrequency(freqs, sharedCut);
  const delta = preference.meanDelta.map((v,i) => covered[i] ? v + normalizedCut[i]! : 0);
  // σ and confidence describe tonal preference before the recurring cuts.
  // Keep the original count metadata, including excluded legacy sessions.
  const raw = {
    ...preference,
    totalDeduplicatedCount: realized.totalDeduplicatedCount,
    excludedLegacyCount: realized.excludedLegacyCount,
    meanDelta: delta,
    mySound: base.spl.map((v,i) => v + delta[i]!),
  };
  const meanDelta = smoothPreference(freqs, delta, covered);
  const autoEq = {
    tonal: smoothPreference(freqs, preference.meanDelta, covered),
    resonance: smoothPreference(freqs, normalizeAtFrequency(freqs, transferCut), covered),
  };
  const smooth = { ...raw, meanDelta, mySound: base.spl.map((v,i) => v + meanDelta[i]!), autoEq };
  return { raw, smooth, realized, patterns };
}
