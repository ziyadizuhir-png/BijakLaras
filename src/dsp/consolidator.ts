/**
 * Hybrid Hardware-Aware PEQ Consolidator (up to 10 bands, or constrained e.g. TWS 5-Band PK).
 * Preserves active Layer B Peak & Dip filters (clamped to hardware bounds) and optimizes
 * combined tonal EQ (Layer 0 + Layer A) directly into the remaining tonal budget via
 * Coordinate Descent — never crudely truncating a 10-band fit for 5-band hardware.
 *
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 * NEVER includes Master Volume or listeningTrimDb.
 */

import type {
  ConsolidationMode,
  ConsolidationResult,
  ExportHardwareConstraints,
  ExportPresetId,
  FilterType,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import { floorToStep, roundTo1Decimal } from './grid.ts';
import { buildIntendedTarget, type JointSource } from './intended.ts';
import { fitTargetResponsePEQ, refineMeasured, type GenericFitOptions, AUTOEQ_HPTF_MAX_GAIN_DB, AUTOEQ_TRANSITION_END_HZ,
  AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB, type BandBounds } from './autoeq.ts';
import {
  biquadMagnitudeDb,
  cascadeMagnitudeDb,
  computeFilterChainAutoPreamp,
  DEFAULT_SAMPLE_RATE,
} from './biquad.ts';
import { computeLayerAResponse, isLayerAFlat, layerAToFilters } from './layerA.ts';
import { computeFilterBandwidthRange } from './layerB.ts';
import { erbFit } from './erb.ts';

export const MAX_PEQ_BANDS = 10 as const;
export const TONAL_SKIP_THRESHOLD_DB = 0.15;
export const HEADROOM_WARNING_THRESHOLD_DB = -6.0;
export const DEFAULT_PREAMP_MARGIN_DB = 0.5;
export const PEQ_CONSOLIDATOR_VERSION = 'cd-rbj-v1.11';

const LOG2_10K_OVER_6K = Math.log2(10000 / 6000);
const LOG2_20K_OVER_10K = Math.log2(20000 / 10000);

/**
 * Builds perceptual frequency-domain weights for constrained PEQ consolidation:
 *  - 20 Hz – 6 kHz  : 1.00 (core tonal balance, bass, midrange, and pinna sensitivity)
 *  - 6 kHz – 10 kHz : smooth log-frequency taper 1.00 -> 0.50
 *  - 10 kHz – 20 kHz: smooth log-frequency taper 0.50 -> 0.20
 * Ensures constrained hardware (e.g. TWS 5-Band PK or heavy Layer B setups) prioritizes
 * perceptually dominant bands instead of sacrificing midrange accuracy for 16–20 kHz.
 */
export function buildPerceptualConsolidationWeights(freqs: Float64Array): Float64Array {
  const n = freqs.length;
  const weights = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? 20;
    if (f <= 6000) {
      weights[i] = 1.0;
    } else if (f <= 10000) {
      const t = Math.log2(f / 6000) / LOG2_10K_OVER_6K;
      weights[i] = 1.0 - 0.5 * t;
    } else {
      const t = Math.min(1, Math.log2(f / 10000) / LOG2_20K_OVER_10K);
      weights[i] = 0.5 - 0.3 * t;
    }
  }

  return weights;
}

export type RmseQualityTier = 'accurate' | 'good' | 'fair' | 'limited';

export const EXPORT_HARDWARE_PRESETS: Record<
  Exclude<ExportPresetId, 'custom'>,
  ExportHardwareConstraints
> = {
  standard10: {
    presetId: 'standard10',
    maxBands: 10,
    allowShelves: true,
    minGain: -12.0,
    maxGain: 10.0,
    minQ: 0.35,
    maxQ: 10.0,
    preampStepDb: 0.1,
  },
  protocolMicro8: {
    presetId: 'protocolMicro8',
    maxBands: 8,
    allowShelves: true,
    minGain: -10.0,
    maxGain: 10.0,
    minQ: 0.1,
    maxQ: 10.0,
    preampStepDb: 1.0,
  },
  tws5pk: {
    presetId: 'tws5pk',
    maxBands: 5,
    allowShelves: false,
    minGain: -12.0,
    maxGain: 12.0,
    minQ: 0.5,
    maxQ: 8.0,
    preampStepDb: 0.1,
  },
};

export const DEFAULT_EXPORT_CONSTRAINTS: ExportHardwareConstraints =
  EXPORT_HARDWARE_PRESETS.standard10;

/**
 * Classifies PEQ consolidation fit error (RMSE in dB) into honest quality tiers:
 *  - non-finite or < 0 dB: 'limited' (never falsely labeled 'accurate')
 *  - <= 0.5 dB: 'accurate'
 *  - <= 1.0 dB: 'good'
 *  - <= 2.0 dB: 'fair'
 *  -  > 2.0 dB: 'limited'
 */
export function classifyRmseQuality(rmseDb: number): RmseQualityTier {
  if (!Number.isFinite(rmseDb) || rmseDb < 0) return 'limited';
  if (rmseDb <= 0.5) return 'accurate';
  if (rmseDb <= 1.0) return 'good';
  if (rmseDb <= 2.0) return 'fair';
  return 'limited';
}

export function sanitizeExportConstraints(
  input?: Partial<ExportHardwareConstraints>,
): ExportHardwareConstraints {
  if (!input) {
    return DEFAULT_EXPORT_CONSTRAINTS;
  }
  const presetId: ExportPresetId =
    input.presetId === 'protocolMicro8' ||
    input.presetId === 'tws5pk' ||
    input.presetId === 'custom'
      ? input.presetId
      : 'standard10';
  const maxBands = Number.isFinite(input.maxBands)
    ? Math.max(1, Math.min(MAX_PEQ_BANDS, Math.round(input.maxBands!)))
    : MAX_PEQ_BANDS;
  const allowShelves = input.allowShelves ?? true;
  const rawMinGain = Number.isFinite(input.minGain) ? input.minGain! : -12.0;
  const rawMaxGain = Number.isFinite(input.maxGain) ? input.maxGain! : 10.0;
  const minGain = Math.max(-24, Math.min(-1, rawMinGain));
  const maxGain = Math.max(1, Math.min(24, rawMaxGain));
  const rawMinQ = Number.isFinite(input.minQ) ? input.minQ! : 0.35;
  const rawMaxQ = Number.isFinite(input.maxQ) ? input.maxQ! : 10.0;
  const minQ = Math.max(0.1, Math.min(4.0, rawMinQ));
  const maxQ = Math.max(minQ + 0.5, Math.min(18.0, rawMaxQ));
  const rawPreampStep =
    Number.isFinite(input.preampStepDb) && input.preampStepDb! > 0
      ? input.preampStepDb!
      : presetId === 'protocolMicro8'
        ? 1.0
        : 0.1;
  const preampStepDb = Math.max(0.1, Math.min(2.0, Math.round(rawPreampStep * 10) / 10));

  return {
    presetId,
    maxBands,
    allowShelves,
    minGain,
    maxGain,
    minQ,
    maxQ,
    preampStepDb,
  };
}

const MAX_CONSOLIDATION_CACHE_ENTRIES = 32;
const freqGridSigCache = new WeakMap<Float64Array, string>();
const consolidationCache = new Map<string, ConsolidationResult>();
let cacheHits = 0;
let cacheMisses = 0;

function getFreqGridSignature(freqs: Float64Array): string {
  const cached = freqGridSigCache.get(freqs);
  if (cached !== undefined) {
    return cached;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < freqs.length; i++) {
    const quantized = Math.round((freqs[i] ?? 0) * 1000);
    hash ^= quantized & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (quantized >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (quantized >>> 16) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  const sig = `${freqs.length}:${(hash >>> 0).toString(16)}`;
  freqGridSigCache.set(freqs, sig);
  return sig;
}

function serializeFiltersForSignature(filters: readonly PEQFilter[]): string {
  if (filters.length === 0) return '';
  let out = '';
  for (let i = 0; i < filters.length; i++) {
    const f = filters[i]!;
    out += `${f.id}|${f.enabled ? 1 : 0}|${f.type}|${f.fc}|${f.gain}|${f.q};`;
  }
  return out;
}

export interface ConsolidatePEQInput {
  joint?: JointSource;
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
  mode: ConsolidationMode;
  sampleRate?: number;
  constraints?: Partial<ExportHardwareConstraints>;
}

export function buildConsolidationSignature(input: ConsolidatePEQInput): string {
  const sr = input.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const la = input.layerA;
  const gridSig = getFreqGridSignature(input.freqs);
  const c = sanitizeExportConstraints(input.constraints);
  const constraintSig = `${c.presetId}:${c.maxBands}:${c.allowShelves ? 1 : 0}:${c.minGain}:${c.maxGain}:${c.minQ}:${c.maxQ}:${c.preampStepDb ?? 0.1}`;
  const source = input.joint && input.mode !== 'sweepOnly'
    ? [input.joint.raw, input.joint.target].map(c =>
      [c.rigType, c.minMeasuredHz, c.maxMeasuredHz, getFreqGridSignature(c.freqs), c.spl.join(','),
        c.lr?.weighting ? c.lr.differenceDb.join(',') : ''].join(':')).join('|')
    : '';
  const layerASig =
    la.schema === 'v1_4slider'
      ? `A:v1:${la.bass},${la.legacyTilt ?? 0},${la.vocal},${la.legacyAir ?? 0}`
      : `A:v2:${la.bass},${la.vocal},${la.treble}`;
  return [
    PEQ_CONSOLIDATOR_VERSION,
    input.mode,
    sr,
    gridSig,
    constraintSig,
    source,
    layerASig,
    `L0:${serializeFiltersForSignature(input.layer0Filters)}`,
    `LB:${serializeFiltersForSignature(input.layerBFilters)}`,
  ].join('#');
}

function cloneConsolidationResult(res: ConsolidationResult): ConsolidationResult {
  return {
    ...res,
    ...(res.erb && {erb: {...res.erb}}),
    filters: res.filters.map((f) => ({ ...f })),
  };
}

export function clearConsolidationCache(): void {
  consolidationCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
}

export function getConsolidationCacheStats(): { hits: number; misses: number; size: number } {
  return {
    hits: cacheHits,
    misses: cacheMisses,
    size: consolidationCache.size,
  };
}

function makeTonalBoundsFn(
  constraints: ExportHardwareConstraints,
): (_fc: number, type: FilterType) => BandBounds {
  const tonalMaxQ = Math.min(constraints.maxQ, 5.0);
  const tonalMinQ = Math.min(constraints.minQ, tonalMaxQ);
  return (_fc: number, type: FilterType): BandBounds => ({
    minFc: type === 'HSC' ? 1200 : 20,
    maxFc: type === 'LSC' ? 900 : 16000,
    minGain: constraints.minGain,
    maxGain: constraints.maxGain,
    minQ: tonalMinQ,
    maxQ: tonalMaxQ,
  });
}

function isWithinTonalConstraints(
  filter: PEQFilter,
  constraints: ExportHardwareConstraints,
  boundsFn: (_fc: number, type: FilterType) => BandBounds,
): boolean {
  if (!constraints.allowShelves && filter.type !== 'PK') {
    return false;
  }
  const b = boundsFn(filter.fc, filter.type);
  return (
    filter.fc >= b.minFc &&
    filter.fc <= b.maxFc &&
    filter.gain >= b.minGain &&
    filter.gain <= b.maxGain &&
    filter.q >= b.minQ &&
    filter.q <= b.maxQ
  );
}

function computeErrorStats(
  target: Float64Array,
  actual: Float64Array,
  freqs?: Float64Array,
  activeLayerB?: readonly LayerBFilter[],
): {
  rmseDb: number;
  maxErrorDb: number;
  weightedRmseDb: number;
  localResonanceErrorDb: number;
} {
  const n = Math.min(target.length, actual.length);
  if (n === 0) {
    return { rmseDb: 0, maxErrorDb: 0, weightedRmseDb: 0, localResonanceErrorDb: 0 };
  }

  const weights = freqs ? buildPerceptualConsolidationWeights(freqs) : null;
  const inLocalMask = freqs && activeLayerB && activeLayerB.length > 0 ? new Uint8Array(n) : null;
  if (inLocalMask && freqs && activeLayerB) {
    for (let k = 0; k < activeLayerB.length; k++) {
      const f = activeLayerB[k]!;
      const { fLow, fHigh } = computeFilterBandwidthRange(f.fc, f.q);
      for (let i = 0; i < n; i++) {
        const hz = freqs[i] ?? 0;
        if (hz >= fLow && hz <= fHigh) {
          inLocalMask[i] = 1;
        }
      }
    }
  }

  let sse = 0;
  let wSse = 0;
  let wSum = 0;
  let localSse = 0;
  let localCount = 0;
  let maxErr = 0;

  for (let i = 0; i < n; i++) {
    const err = Math.abs((target[i] ?? 0) - (actual[i] ?? 0));
    const errSq = err * err;
    sse += errSq;
    const w = weights ? (weights[i] ?? 1) : 1;
    wSse += w * errSq;
    wSum += w;
    if (err > maxErr) {
      maxErr = err;
    }
    if (inLocalMask && inLocalMask[i]) {
      localSse += errSq;
      localCount++;
    }
  }

  return {
    rmseDb: Math.sqrt(sse / n),
    maxErrorDb: maxErr,
    weightedRmseDb: Math.sqrt(wSse / Math.max(wSum, 1e-12)),
    localResonanceErrorDb: localCount > 0 ? Math.sqrt(localSse / localCount) : 0,
  };
}

// Solve the device and manual tonal response together. Local bands are fixed
// variables, so they do not consume a second fit or invite a compensating boost.
function jointFit(source: JointSource, layerA: LayerAState, local: readonly LayerBFilter[],
  freqs: Float64Array, sampleRate: number, constraints: ExportHardwareConstraints) {
  const budget = constraints.maxBands - local.length;
  if (budget <= 0 || source.raw.freqs.length !== freqs.length ||
      source.target.freqs.length !== freqs.length ||
      !freqs.every((f,i) => f === source.raw.freqs[i] && f === source.target.freqs[i])) return null;
  const intent = buildIntendedTarget(source, layerA, local, sampleRate);
  if (!intent) return null;
  const { prepared, tonal, taste } = intent;
  const { rawError, smoothError, weights, fitOptions } = prepared;
  const hardware = makeTonalBoundsFn(constraints);
  // The maximum safe Q falls monotonically through the treble transition.
  // Restrict the initial search as well as refinement to feasible whole Hz.
  const minQ = -floorToStep(-constraints.minQ, 0.01);
  let maxFc = hardware(16000, 'PK').maxFc;
  if (prepared.boundsForFc(maxFc, 'PK').maxQ < minQ) {
    let low = 20;
    if (prepared.boundsForFc(low, 'PK').maxQ < minQ) return null;
    while (low < maxFc) {
      const mid = Math.ceil((low + maxFc) / 2);
      if (prepared.boundsForFc(mid, 'PK').maxQ >= minQ) low = mid;
      else maxFc = mid - 1;
    }
  }
  const options: GenericFitOptions = {
    ...fitOptions, maxFilters: budget, idPrefix: 'joint', allowShelves: constraints.allowShelves,
    weights: buildPerceptualConsolidationWeights(freqs),
    combinedResponseCap: { ...fitOptions.combinedResponseCap!, referenceDb: taste },
    boundsForFc: (fc, type) => {
      const b = hardware(fc, type);
      const safe = prepared.boundsForFc(Math.min(fc, maxFc), type);
      // Keep broad manual shelves available even outside measured coverage.
      return { ...b, minQ, maxFc: Math.min(maxFc, b.maxFc), minGain: Math.max(b.minGain, safe.minGain),
        maxGain: Math.min(b.maxGain, safe.maxGain),
        maxQ: Math.min(b.maxQ, safe.maxQ) };
    },
  };
  const seed = fitTargetResponsePEQ(freqs, tonal, options);
  // A rounded seed can already exceed a deep-null ceiling. Reduce the
  // largest contributing boost on hardware steps before the guarded search.
  // Keep manual response outside the ceiling and verify the full result below.
  const deep: number[] = [];
  for (let i = 0; i < freqs.length; i++) {
    if (weights[i] && rawError[i]! > AUTOEQ_HPTF_MAX_GAIN_DB &&
        rawError[i]! - smoothError[i]! > AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB) deep.push(i);
  }
  const ceiling = (i: number) => Math.max(0, smoothError[i]!) + AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB;
  if (deep.length) {
    const nulls = Float64Array.from(deep, i => freqs[i]!);
    const bands = seed.map(f => biquadMagnitudeDb(f, nulls, sampleRate));
    for (const [i,bin] of deep.entries()) {
      const limit = taste[bin]! + ceiling(bin);
      while (bands.reduce((s,b) => s + b[i]!, 0) > limit) {
        let k = -1;
        for (let j = 0; j < seed.length; j++) {
          if (seed[j]!.gain > 0 && bands[j]![i]! > (bands[k]?.[i] ?? 0)) k = j;
        }
        if (k < 0) break;
        const f = seed[k]!;
        f.gain = roundTo1Decimal(f.gain - 0.1);
        bands[k] = biquadMagnitudeDb(f, nulls, sampleRate);
      }
    }
  }
  const filters = refineMeasured(prepared, tonal, options, seed.filter(f => f.gain !== 0), local).sort((a,b) => a.fc - b.fc);
  // High minimum Q on a custom device can make the safe bounds infeasible.
  if (filters.some(f => f.q > prepared.boundsForFc(f.fc, f.type).maxQ + 0.005)) return null;
  const rendered = cascadeMagnitudeDb(filters, freqs, sampleRate);
  for (let i = 0; i < freqs.length; i++) {
    const correction = rendered[i]! - taste[i]!;
    if (!Number.isFinite(correction) ||
        (freqs[i]! >= AUTOEQ_TRANSITION_END_HZ && Math.abs(correction) > AUTOEQ_HPTF_MAX_GAIN_DB + 1e-4)) return null;
  }
  if (deep.some(i => rendered[i]! - taste[i]! > ceiling(i))) return null;
  return { filters, target: intent.total };
}

function fitTonalIntoBudget(
  layer0Filters: readonly PEQFilter[],
  layerA: LayerAState,
  tonalResponse: Float64Array,
  freqs: Float64Array,
  budget: number,
  sampleRate: number,
  constraints: ExportHardwareConstraints,
): PEQFilter[] {
  if (budget <= 0) {
    return [];
  }

  let maxAbsTonal = 0;
  for (let i = 0; i < tonalResponse.length; i++) {
    const v = Math.abs(tonalResponse[i] ?? 0);
    if (v > maxAbsTonal) maxAbsTonal = v;
  }

  if (maxAbsTonal < TONAL_SKIP_THRESHOLD_DB) {
    return [];
  }

  const boundsFn = makeTonalBoundsFn(constraints);

  // If the exact active Layer 0 + Layer A filters already fit within budget and hardware constraints,
  // preserve them directly for 0.00 dB approximation error.
  const activeLayer0 = layer0Filters.filter(
    (f) => f.enabled && Math.abs(f.gain) >= TONAL_SKIP_THRESHOLD_DB,
  );
  const activeLayerA = layerAToFilters(layerA).filter(
    (f) => f.enabled && Math.abs(f.gain) >= TONAL_SKIP_THRESHOLD_DB,
  );
  const combinedExact = [...activeLayer0, ...activeLayerA];

  if (
    combinedExact.length > 0 &&
    combinedExact.length <= budget &&
    combinedExact.every((f) => isWithinTonalConstraints(f, constraints, boundsFn))
  ) {
    return combinedExact.map((f, idx) => ({
      ...f,
      id: `tonal-${idx + 1}`,
      enabled: true,
    }));
  }

  return fitTargetResponsePEQ(freqs, tonalResponse, {
    maxFilters: budget,
    sampleRate,
    idPrefix: 'tonal',
    allowShelves: constraints.allowShelves,
    pruneThresholdDb: TONAL_SKIP_THRESHOLD_DB,
    weights: buildPerceptualConsolidationWeights(freqs),
    boundsForFc: boundsFn,
  });
}

function clampVal(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/**
 * Safely merges compatible nearby same-direction Layer B filters into 1 PK filter
 * ONLY when local error across their combined bandwidth stays <= `maxMergeErrDb` (0.45 dB).
 */
function mergeCompatibleLayerB(
  filters: readonly LayerBFilter[],
  freqs: Float64Array,
  sampleRate: number,
  constraints: ExportHardwareConstraints,
  maxMergeErrDb: number = 0.45,
): PEQFilter[] {
  const pool: PEQFilter[] = filters.map((f) => ({
    id: f.id,
    enabled: true,
    type: 'PK',
    fc: f.fc,
    gain: clampVal(f.gain, constraints.minGain, constraints.maxGain),
    q: clampVal(f.q, constraints.minQ, constraints.maxQ),
  }));

  let improved = true;
  while (improved && pool.length >= 2) {
    improved = false;
    let bestPair: [number, number] | null = null;
    let bestMerged: PEQFilter | null = null;
    let bestErr = maxMergeErrDb;

    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const a = pool[i]!;
        const b = pool[j]!;
        if (Math.sign(a.gain) !== Math.sign(b.gain)) continue;
        const octDist = Math.abs(Math.log2(a.fc / b.fc));
        if (octDist > 0.45) continue;

        const pairResp = cascadeMagnitudeDb([a, b], freqs, sampleRate);
        const rangeA = computeFilterBandwidthRange(a.fc, a.q);
        const rangeB = computeFilterBandwidthRange(b.fc, b.q);
        const lo = Math.min(rangeA.fLow, rangeB.fLow) * 0.85;
        const hi = Math.max(rangeA.fHigh, rangeB.fHigh) * 1.15;

        const wLocal = new Float64Array(freqs.length);
        for (let k = 0; k < freqs.length; k++) {
          const hz = freqs[k] ?? 0;
          wLocal[k] = hz >= lo && hz <= hi ? 4.0 : 0.25;
        }

        const fitted = fitTargetResponsePEQ(freqs, pairResp, {
          maxFilters: 1,
          sampleRate,
          idPrefix: 'merged-lb',
          allowShelves: false,
          pruneThresholdDb: TONAL_SKIP_THRESHOLD_DB,
          weights: wLocal,
          boundsForFc: () => ({
            minFc: Math.max(20, lo),
            maxFc: Math.min(16000, hi),
            minGain: constraints.minGain,
            maxGain: constraints.maxGain,
            minQ: constraints.minQ,
            maxQ: constraints.maxQ,
          }),
        });

        if (fitted.length !== 1) continue;
        const candResp = cascadeMagnitudeDb(fitted, freqs, sampleRate);
        let maxLocalDiff = 0;
        for (let k = 0; k < freqs.length; k++) {
          const hz = freqs[k] ?? 0;
          if (hz >= lo && hz <= hi) {
            const d = Math.abs((pairResp[k] ?? 0) - (candResp[k] ?? 0));
            if (d > maxLocalDiff) maxLocalDiff = d;
          }
        }
        if (maxLocalDiff <= bestErr) {
          bestErr = maxLocalDiff;
          bestPair = [i, j];
          bestMerged = fitted[0]!;
        }
      }
    }

    if (bestPair && bestMerged) {
      const [i, j] = bestPair;
      pool.splice(j, 1);
      pool[i] = bestMerged;
      improved = true;
    }
  }

  return pool;
}

/**
 * Adaptive Band Allocation (ABA) fallback for constrained hardware (e.g., 5-band PK,
 * Moondrop Pudding asymmetric gain limits, or Layer B starvation):
 *  - Safely merges compatible nearby Layer B filters.
 *  - Allocates tonal vs local resonance slots based on perceptual importance so Layer B
 *    never starves essential broad tonal balance.
 *  - Evaluates both Residual+KeptLocal and Full Joint Resonance-Weighted fits, and only
 *    replaces Hybrid when the perceptual objective (`weightedRmseDb + 0.35 * localResonanceErrorDb`)
 *    strictly improves.
 */
function runAdaptiveBandAllocation(
  tonalResp: Float64Array,
  totalResp: Float64Array,
  activeLayerB: readonly LayerBFilter[],
  freqs: Float64Array,
  sampleRate: number,
  constraints: ExportHardwareConstraints,
  hybridFilters: readonly PEQFilter[],
): {
  filters: PEQFilter[];
  reservedLayerBCount: number;
  tonalBudget: number;
  usedAdaptive: boolean;
} {
  const maxBands = constraints.maxBands;
  const baseWeights = buildPerceptualConsolidationWeights(freqs);

  let tonalWSse = 0;
  let wSum = 0;
  for (let i = 0; i < freqs.length; i++) {
    const t = tonalResp[i] ?? 0;
    const w = baseWeights[i] ?? 1;
    tonalWSse += w * t * t;
    wSum += w;
  }
  const tonalWeightedRms = Math.sqrt(tonalWSse / Math.max(wSum, 1e-12));

  // 1. Safe Layer B pre-merge
  const mergedB = mergeCompatibleLayerB(activeLayerB, freqs, sampleRate, constraints, 0.45);

  // 2. Prioritize resonances by ear sensitivity & sharpness (peaks > dips)
  const scoredB = mergedB
    .map((f) => {
      const earBonus = f.fc >= 2000 && f.fc <= 10000 ? 1.35 : 1.0;
      const peakBonus = f.gain < 0 ? 1.25 : 0.95;
      return { filter: f, score: Math.abs(f.gain) * earBonus * peakBonus };
    })
    .sort((a, b) => b.score - a.score);

  // 3. Dynamic tonal vs local slot allocation
  let minTonalSlots = 0;
  if (tonalWeightedRms >= 2.2) {
    minTonalSlots = Math.min(maxBands, maxBands <= 5 ? 3 : 5);
  } else if (tonalWeightedRms >= 0.8) {
    minTonalSlots = Math.min(maxBands, maxBands <= 5 ? 2 : 3);
  } else if (tonalWeightedRms >= 0.25) {
    minTonalSlots = Math.min(maxBands, 1);
  }

  const localSlots = Math.min(scoredB.length, Math.max(0, maxBands - minTonalSlots));
  const tonalSlots = Math.max(0, maxBands - localSlots);
  const keptLocal = scoredB.slice(0, localSlots).map((s) => s.filter);

  const keptLocalResp = cascadeMagnitudeDb(keptLocal, freqs, sampleRate);
  const residualTarget = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    residualTarget[i] = (totalResp[i] ?? 0) - (keptLocalResp[i] ?? 0);
  }

  // Boost perceptual weights inside active Layer B resonance windows
  const jointWeights = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    jointWeights[i] = baseWeights[i] ?? 1;
  }
  for (let k = 0; k < activeLayerB.length; k++) {
    const f = activeLayerB[k]!;
    const { fLow, fHigh } = computeFilterBandwidthRange(f.fc, f.q);
    for (let i = 0; i < freqs.length; i++) {
      const hz = freqs[i] ?? 0;
      if (hz >= fLow && hz <= fHigh) {
        jointWeights[i] = (jointWeights[i] ?? 1) * 1.6;
      }
    }
  }

  const tonalBoundsFn = makeTonalBoundsFn(constraints);
  const fittedTonal =
    tonalSlots > 0
      ? fitTargetResponsePEQ(freqs, residualTarget, {
          maxFilters: tonalSlots,
          sampleRate,
          idPrefix: 'aba-tonal',
          allowShelves: constraints.allowShelves,
          pruneThresholdDb: TONAL_SKIP_THRESHOLD_DB,
          weights: jointWeights,
          boundsForFc: tonalBoundsFn,
        })
      : [];

  const candResidual = [...fittedTonal, ...keptLocal].slice(0, maxBands);
  const candJoint = fitTargetResponsePEQ(freqs, totalResp, {
    maxFilters: maxBands,
    sampleRate,
    idPrefix: 'aba-joint',
    allowShelves: constraints.allowShelves,
    pruneThresholdDb: TONAL_SKIP_THRESHOLD_DB,
    weights: jointWeights,
    boundsForFc: (_fc: number, type: FilterType): BandBounds => ({
      minFc: type === 'HSC' ? 1200 : 20,
      maxFc: type === 'LSC' ? 900 : 16000,
      minGain: constraints.minGain,
      maxGain: constraints.maxGain,
      minQ: constraints.minQ,
      maxQ: constraints.maxQ,
    }),
  });

  const scoreOf = (filters: readonly PEQFilter[]): number => {
    const resp = cascadeMagnitudeDb(filters, freqs, sampleRate);
    const s = computeErrorStats(totalResp, resp, freqs, activeLayerB);
    return s.weightedRmseDb + 0.35 * s.localResonanceErrorDb;
  };

  const hybridScore = scoreOf(hybridFilters);
  const resScore = scoreOf(candResidual);
  const jointScore = scoreOf(candJoint);

  if (jointScore + 0.02 < hybridScore && jointScore <= resScore) {
    return {
      filters: candJoint,
      reservedLayerBCount: 0,
      tonalBudget: maxBands,
      usedAdaptive: true,
    };
  }
  if (resScore + 0.02 < hybridScore) {
    return {
      filters: candResidual,
      reservedLayerBCount: keptLocal.length,
      tonalBudget: tonalSlots,
      usedAdaptive: true,
    };
  }

  return {
    filters: [...hybridFilters],
    reservedLayerBCount: Math.min(activeLayerB.length, maxBands),
    tonalBudget: Math.max(0, maxBands - Math.min(activeLayerB.length, maxBands)),
    usedAdaptive: false,
  };
}

/**
 * Consolidates Layer 0, Layer A, and Layer B into a hardware-ready PEQ preset
 * bounded by `constraints` (default: Standard 10-Band, or e.g. TWS 5-Band PK / Custom).
 * Uses a bounded signature-based cache so unchanged EQ + constraint states never re-run the solver.
 */
export function consolidatePEQ(input: ConsolidatePEQInput): ConsolidationResult {
  const sig = buildConsolidationSignature(input);
  const hit = consolidationCache.get(sig);
  if (hit) {
    cacheHits++;
    consolidationCache.delete(sig);
    consolidationCache.set(sig, hit);
    return cloneConsolidationResult(hit);
  }
  cacheMisses++;

  const {
    layer0Filters,
    layerA,
    layerBFilters,
    freqs,
    mode,
    sampleRate = DEFAULT_SAMPLE_RATE,
  } = input;
  const constraints = sanitizeExportConstraints(input.constraints);
  const maxBands = constraints.maxBands;

  const n = freqs.length;

  const activeLayerB = layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9);

  // Reserve active Layer B filters (clamped to hardware gain/Q bounds and maxBands)
  let layerBClampedByHardware = activeLayerB.length > maxBands;
  const exactActiveB: PEQFilter[] = activeLayerB.slice(0, maxBands).map((f) => {
    const clampedGain = clampVal(f.gain, constraints.minGain, constraints.maxGain);
    const clampedQ = clampVal(f.q, constraints.minQ, constraints.maxQ);
    if (Math.abs(clampedGain - f.gain) > 1e-6 || Math.abs(clampedQ - f.q) > 1e-6) {
      layerBClampedByHardware = true;
    }
    return {
      id: f.id,
      enabled: true,
      type: 'PK',
      fc: f.fc,
      gain: clampedGain,
      q: clampedQ,
    };
  });

  const hasActiveLayer0 = layer0Filters.some((f) => f.enabled && Math.abs(f.gain) > 1e-9);
  const layer0Resp = cascadeMagnitudeDb(layer0Filters, freqs, sampleRate);
  const layerAResp = computeLayerAResponse(layerA, freqs, sampleRate);
  const tonalResp = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tonalResp[i] = (layer0Resp[i] ?? 0) + (layerAResp[i] ?? 0);
  }

  let resultFilters: PEQFilter[];
  let reservedLayerBCount: number;
  let tonalBudget: number;
  let tonalSlotsExhausted = false;
  let dialedOnTunedCurve = false;
  let allocationStrategy: ConsolidationResult['allocationStrategy'] = 'hybrid';
  let targetResp: Float64Array = new Float64Array(n);

  const local = mode === 'full' ? activeLayerB : [];
  const joint = input.joint && mode !== 'sweepOnly'
    ? jointFit(input.joint, layerA, local, freqs, sampleRate, constraints) : null;
  if (joint) {
    allocationStrategy = 'joint';
    reservedLayerBCount = local.length;
    tonalBudget = maxBands - local.length;
    resultFilters = local.length ? [...joint.filters, ...exactActiveB] : joint.filters;
    targetResp = joint.target;
  } else if (mode === 'full') {
    reservedLayerBCount = exactActiveB.length;
    tonalBudget = Math.max(0, maxBands - reservedLayerBCount);
    tonalSlotsExhausted = reservedLayerBCount >= maxBands;

    const fittedTonal =
      tonalBudget > 0
        ? fitTonalIntoBudget(
            layer0Filters,
            layerA,
            tonalResp,
            freqs,
            tonalBudget,
            sampleRate,
            constraints,
          )
        : [];

    resultFilters = [...fittedTonal, ...exactActiveB];

    const fullLayerBResp = cascadeMagnitudeDb(activeLayerB, freqs, sampleRate);
    for (let i = 0; i < n; i++) {
      targetResp[i] = (tonalResp[i] ?? 0) + (fullLayerBResp[i] ?? 0);
    }

    // Hybrid + Adaptive Fallback: activate Adaptive Band Allocation automatically on constrained
    // hardware (<= 6 bands or hardware-clamped Layer B) while keeping Standard 10-Band fast-path.
    const shouldTryAdaptive =
      activeLayerB.length > 0 && (maxBands <= 6 || layerBClampedByHardware);
    if (shouldTryAdaptive) {
      const adaptive = runAdaptiveBandAllocation(
        tonalResp,
        targetResp,
        activeLayerB,
        freqs,
        sampleRate,
        constraints,
        resultFilters,
      );
      if (adaptive.usedAdaptive) {
        resultFilters = adaptive.filters;
        reservedLayerBCount = adaptive.reservedLayerBCount;
        tonalBudget = adaptive.tonalBudget;
        tonalSlotsExhausted = tonalBudget === 0;
        allocationStrategy = 'adaptive';
      }
    }
  } else if (mode === 'tasteOnly') {
    reservedLayerBCount = 0;
    tonalBudget = maxBands;
    tonalSlotsExhausted = false;

    resultFilters = fitTonalIntoBudget(
      layer0Filters,
      layerA,
      tonalResp,
      freqs,
      tonalBudget,
      sampleRate,
      constraints,
    );
    targetResp = tonalResp;
  } else {
    // mode === 'sweepOnly'
    reservedLayerBCount = exactActiveB.length;
    tonalBudget = 0;
    tonalSlotsExhausted = false;
    dialedOnTunedCurve = hasActiveLayer0 || !isLayerAFlat(layerA);
    resultFilters = exactActiveB;
    targetResp = cascadeMagnitudeDb(activeLayerB, freqs, sampleRate);
  }

  // Enforce hard hardware ceiling defensively
  if (resultFilters.length > maxBands) {
    resultFilters = resultFilters.slice(0, maxBands);
  }

  // The direct pass-through path can contain fractional Fc, Q and gain.
  // Quantize before calculating error, preamp, playback, and the saved snapshot.
  resultFilters = resultFilters.map(f => ({
    ...f,
    fc: Math.round(f.fc),
    gain: clampVal(roundTo1Decimal(f.gain), -floorToStep(-constraints.minGain, 0.1),
      floorToStep(constraints.maxGain, 0.1)),
    q: clampVal(Math.round(f.q * 100) / 100, -floorToStep(-constraints.minQ, 0.01),
      floorToStep(constraints.maxQ, 0.01)),
  })).filter(f => f.gain !== 0);
  const consolidatedResp = cascadeMagnitudeDb(resultFilters, freqs, sampleRate);
  const preampDb = computeFilterChainAutoPreamp(
    resultFilters,
    freqs,
    sampleRate,
    DEFAULT_PREAMP_MARGIN_DB,
    constraints.preampStepDb ?? 0.1,
    consolidatedResp,
  );
  const headroomWarning = preampDb < HEADROOM_WARNING_THRESHOLD_DB;

  const { rmseDb, maxErrorDb, weightedRmseDb, localResonanceErrorDb } = computeErrorStats(
    targetResp,
    consolidatedResp,
    freqs,
    mode === 'tasteOnly' ? undefined : activeLayerB,
  );

  const result: ConsolidationResult = {
    mode,
    filters: resultFilters,
    preampDb,
    bandCount: resultFilters.length,
    maxBands,
    reservedLayerBCount,
    tonalBudget,
    tonalSlotsExhausted,
    dialedOnTunedCurve,
    headroomWarning,
    erb: erbFit(freqs, consolidatedResp, targetResp),
    rmseDb,
    maxErrorDb,
    weightedRmseDb,
    localResonanceErrorDb,
    allocationStrategy,
  };

  if (consolidationCache.size >= MAX_CONSOLIDATION_CACHE_ENTRIES) {
    const oldestKey = consolidationCache.keys().next().value;
    if (oldestKey !== undefined) {
      consolidationCache.delete(oldestKey);
    }
  }
  consolidationCache.set(sig, cloneConsolidationResult(result));

  return result;
}
