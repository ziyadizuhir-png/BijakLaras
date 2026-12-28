/**
 * "My Sound" v2 realized-curve aggregator, IEM-level deduplicator, Effective Sample Size (N_eff),
 * circular-learning guard, and honest Confidence Band engine.
 *
 * STRICT RULES:
 *  - Excludes Layer B (Peak & Dip) filters completely.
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
import { DEFAULT_REF_HZ, interpolateLogLinear, normalizeAtFrequency } from './grid.ts';
import { computeLayerAResponse } from './layerA.ts';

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
 * Evaluates a single session's effective contribution weight and whether it counts as
 * an independently blind-verified IEM (guarding against circular `mySound` self-confirmation).
 */
export function computeEffectiveSessionContribution(session: IEMSessionSnapshot): {
  effectiveWeight: number;
  countsAsIndependentVerified: boolean;
  dampenedForCircularity: boolean;
} {
  const baseWeight =
    Number.isFinite(session.qualityWeight) && session.qualityWeight > 0
      ? session.qualityWeight
      : 0;

  if (baseWeight <= 0) {
    return {
      effectiveWeight: 0,
      countsAsIndependentVerified: false,
      dampenedForCircularity: false,
    };
  }

  const isMySoundSeeded =
    session.startingMode === 'mySound' || session.startingMode === 'my_sound';

  if (!isMySoundSeeded) {
    return {
      effectiveWeight: baseWeight,
      countsAsIndependentVerified: session.blindVerified && baseWeight >= 0.9,
      dampenedForCircularity: false,
    };
  }

  const maxAbsLayerA = Math.max(
    Math.abs(session.layerA.bass),
    Math.abs(session.layerA.tilt),
    Math.abs(session.layerA.vocal),
    Math.abs(session.layerA.air),
  );

  // If started from My Sound without independent blind verification, heavily dampen contribution
  if (!session.blindVerified) {
    return {
      effectiveWeight: baseWeight * CIRCULAR_UNVERIFIED_WEIGHT_FACTOR,
      countsAsIndependentVerified: false,
      dampenedForCircularity: true,
    };
  }

  // Even if blind-verified, accepting the My Sound starting curve verbatim (< 0.5 dB change)
  // does not provide independent variance evidence — dampen to prevent circular amplification.
  if (maxAbsLayerA < CIRCULAR_MIN_LAYER_A_DELTA_DB) {
    return {
      effectiveWeight: baseWeight * CIRCULAR_VERBATIM_WEIGHT_FACTOR,
      countsAsIndependentVerified: false,
      dampenedForCircularity: true,
    };
  }

  return {
    effectiveWeight: baseWeight,
    countsAsIndependentVerified: baseWeight >= 0.9,
    dampenedForCircularity: false,
  };
}

/**
 * Aggregates personal sound preference ("My Sound" v2) across unique IEMs within a single `rigType`.
 *  - Never mixes rigs, never uses Layer B, and never reads `listeningTrimDb`.
 *  - Computes Effective Sample Size N_eff = (sum(w_i))^2 / sum(w_i^2) strictly over sessions with w_i > 0.
 *  - Sessions with w_i <= 0 never increment `iemCount` or boost confidence.
 *  - Assigns honest overall `profileStatus`: `'provisional'` | `'verified'` | `'high_confidence'`.
 */
export function computeMySound(
  sessions: readonly IEMSessionSnapshot[],
  rigType: RigType,
  baseTarget: FRCurve,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): MySoundResult {
  const freqs = new Float64Array(baseTarget.freqs);
  const baseSpl = new Float64Array(baseTarget.spl);
  const n = freqs.length;

  const deduped = deduplicateSessionsByIEM(sessions, rigType);
  const totalDeduplicatedCount = deduped.length;

  const meanDelta = new Float64Array(n);
  const stdDev = new Float64Array(n);
  const confidence: ConfidenceLevel[] = new Array<ConfidenceLevel>(n).fill('low');

  const deltas: Float64Array[] = [];
  const weights: number[] = [];
  let weightSum = 0;
  let weightSqSum = 0;
  let verifiedIemCount = 0;

  for (let sIdx = 0; sIdx < deduped.length; sIdx++) {
    const session = deduped[sIdx]!;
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

    deltas.push(delta);
    weights.push(contrib.effectiveWeight);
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

  let highBandPoints = 0;
  for (let i = 0; i < n; i++) {
    let weightedSum = 0;
    for (let s = 0; s < validIemCount; s++) {
      const w = weights[s] ?? 0;
      weightedSum += w * (deltas[s]![i] ?? 0);
    }
    const mean = weightedSum / weightSum;
    meanDelta[i] = mean;

    let weightedVarSum = 0;
    for (let s = 0; s < validIemCount; s++) {
      const w = weights[s] ?? 0;
      const diff = (deltas[s]![i] ?? 0) - mean;
      weightedVarSum += w * diff * diff;
    }
    const sigma = Math.sqrt(Math.max(0, weightedVarSum / weightSum));
    stdDev[i] = sigma;

    if (
      effectiveSampleSize >= CONFIDENCE_HIGH_MIN_NEFF &&
      weightSum >= CONFIDENCE_HIGH_MIN_WEIGHT &&
      verifiedIemCount >= CONFIDENCE_HIGH_MIN_VERIFIED &&
      sigma <= CONFIDENCE_HIGH_MAX_SIGMA_DB
    ) {
      confidence[i] = 'high';
      highBandPoints++;
    } else if (
      effectiveSampleSize >= CONFIDENCE_MEDIUM_MIN_NEFF &&
      weightSum >= CONFIDENCE_MEDIUM_MIN_WEIGHT &&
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
 * Produces a confidence-dampened target curve for auto-tuning a brand-new IEM toward My Sound:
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
    raw[i] = (baseTarget[i] ?? 0) + factor * (meanDelta[i] ?? 0);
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
