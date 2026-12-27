/**
 * "My Sound" realized-curve aggregator, IEM-level deduplicator, and Confidence Band engine.
 *
 * STRICT RULES:
 *  - Excludes Layer B (Peak & Dip) filters completely.
 *  - Excludes `listeningTrimDb` / Master Volume completely.
 *  - Isolates aggregation strictly by `rigType` (BK-5128 vs IEC-711 vs OTHER).
 *  - Deduplicates per unique `iemId` (keeping only the latest `confirmedAt` session).
 *
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 */

import type {
  ConfidenceLevel,
  FRCurve,
  IEMSessionSnapshot,
  LayerAState,
  MySoundResult,
  PEQFilter,
  RigType,
} from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { DEFAULT_REF_HZ, interpolateLogLinear, normalizeAtFrequency } from './grid.ts';
import { computeLayerAResponse } from './layerA.ts';

export const CONFIDENCE_HIGH_MIN_IEMS = 3;
export const CONFIDENCE_HIGH_MAX_SIGMA_DB = 2.0;
export const CONFIDENCE_MEDIUM_MIN_IEMS = 2;
export const CONFIDENCE_MEDIUM_MAX_SIGMA_DB = 3.5;

export const DAMPEN_FACTOR_HIGH = 1.0;
export const DAMPEN_FACTOR_MEDIUM = 0.6;
export const DAMPEN_FACTOR_LOW_MULTI_IEM = 0.25;
export const DAMPEN_FACTOR_LOW_SINGLE_IEM = 0.0;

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
 * Aggregates personal sound preference ("My Sound") across unique IEMs within a single `rigType`.
 * Never mixes rigs, never uses Layer B, and never reads `listeningTrimDb`.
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
  const iemCount = deduped.length;

  const meanDelta = new Float64Array(n);
  const stdDev = new Float64Array(n);
  const confidence: ConfidenceLevel[] = new Array<ConfidenceLevel>(n).fill('low');

  if (iemCount === 0) {
    return {
      rigType,
      iemCount: 0,
      freqs,
      baseTarget: baseSpl,
      meanDelta,
      stdDev,
      mySound: new Float64Array(baseSpl),
      confidence,
    };
  }

  const deltas: Float64Array[] = [];
  const weights: number[] = [];
  let weightSum = 0;

  for (let sIdx = 0; sIdx < deduped.length; sIdx++) {
    const session = deduped[sIdx]!;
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

    const w =
      Number.isFinite(session.qualityWeight) && session.qualityWeight > 0
        ? session.qualityWeight
        : 0;
    deltas.push(delta);
    weights.push(w);
    weightSum += w;
  }

  // Fallback to uniform weights if all sessions have 0 qualityWeight
  const useUniform = weightSum <= 1e-12;
  const effectiveWeightSum = useUniform ? iemCount : weightSum;

  for (let i = 0; i < n; i++) {
    let weightedSum = 0;
    for (let s = 0; s < iemCount; s++) {
      const w = useUniform ? 1 : (weights[s] ?? 0);
      weightedSum += w * (deltas[s]![i] ?? 0);
    }
    const mean = weightedSum / effectiveWeightSum;
    meanDelta[i] = mean;

    let weightedVarSum = 0;
    for (let s = 0; s < iemCount; s++) {
      const w = useUniform ? 1 : (weights[s] ?? 0);
      const diff = (deltas[s]![i] ?? 0) - mean;
      weightedVarSum += w * diff * diff;
    }
    const sigma = Math.sqrt(Math.max(0, weightedVarSum / effectiveWeightSum));
    stdDev[i] = sigma;

    if (iemCount >= CONFIDENCE_HIGH_MIN_IEMS && sigma <= CONFIDENCE_HIGH_MAX_SIGMA_DB) {
      confidence[i] = 'high';
    } else if (
      iemCount >= CONFIDENCE_MEDIUM_MIN_IEMS &&
      sigma <= CONFIDENCE_MEDIUM_MAX_SIGMA_DB
    ) {
      confidence[i] = 'medium';
    } else {
      confidence[i] = 'low';
    }
  }

  const rawMySound = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rawMySound[i] = (baseSpl[i] ?? 0) + (meanDelta[i] ?? 0);
  }
  const mySound = normalizeAtFrequency(freqs, rawMySound, DEFAULT_REF_HZ);

  return {
    rigType,
    iemCount,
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
