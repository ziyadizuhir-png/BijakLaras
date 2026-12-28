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
import { fitTargetResponsePEQ, type BandBounds } from './autoeq.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { computeAutoPreamp, roundTo1Decimal } from './grid.ts';
import { computeLayerAResponse, isLayerAFlat, layerAToFilters } from './layerA.ts';

export const MAX_PEQ_BANDS = 10 as const;
export const TONAL_SKIP_THRESHOLD_DB = 0.15;
export const HEADROOM_WARNING_THRESHOLD_DB = -6.0;
export const DEFAULT_PREAMP_MARGIN_DB = 0.5;
export const PEQ_CONSOLIDATOR_VERSION = 'cd-rbj-v1.1';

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
  },
  tws5pk: {
    presetId: 'tws5pk',
    maxBands: 5,
    allowShelves: false,
    minGain: -12.0,
    maxGain: 12.0,
    minQ: 0.5,
    maxQ: 8.0,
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
    input.presetId === 'tws5pk' || input.presetId === 'custom' ? input.presetId : 'standard10';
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

  return {
    presetId,
    maxBands,
    allowShelves,
    minGain,
    maxGain,
    minQ,
    maxQ,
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
  const constraintSig = `${c.presetId}:${c.maxBands}:${c.allowShelves ? 1 : 0}:${c.minGain}:${c.maxGain}:${c.minQ}:${c.maxQ}`;
  return [
    PEQ_CONSOLIDATOR_VERSION,
    input.mode,
    sr,
    gridSig,
    constraintSig,
    `A:${la.bass},${la.tilt},${la.vocal},${la.air}`,
    `L0:${serializeFiltersForSignature(input.layer0Filters)}`,
    `LB:${serializeFiltersForSignature(input.layerBFilters)}`,
  ].join('#');
}

function cloneConsolidationResult(res: ConsolidationResult): ConsolidationResult {
  return {
    ...res,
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
): { rmseDb: number; maxErrorDb: number } {
  const n = Math.min(target.length, actual.length);
  if (n === 0) {
    return { rmseDb: 0, maxErrorDb: 0 };
  }

  let sse = 0;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const err = Math.abs((target[i] ?? 0) - (actual[i] ?? 0));
    sse += err * err;
    if (err > maxErr) {
      maxErr = err;
    }
  }

  return {
    rmseDb: Math.sqrt(sse / n),
    maxErrorDb: maxErr,
  };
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

  // Reserve active Layer B filters (clamped to hardware gain/Q bounds and maxBands)
  const exactActiveB: PEQFilter[] = layerBFilters
    .filter((f) => f.enabled && Math.abs(f.gain) > 1e-9)
    .slice(0, maxBands)
    .map((f) => ({
      id: f.id,
      enabled: true,
      type: 'PK',
      fc: f.fc,
      gain: clampVal(f.gain, constraints.minGain, constraints.maxGain),
      q: clampVal(f.q, constraints.minQ, constraints.maxQ),
    }));

  const hasActiveLayer0 = layer0Filters.some((f) => f.enabled && Math.abs(f.gain) > 1e-9);
  const layer0Resp = cascadeMagnitudeDb(layer0Filters, freqs, sampleRate);
  const layerAResp = computeLayerAResponse(layerA, freqs, sampleRate);
  const tonalResp = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tonalResp[i] = (layer0Resp[i] ?? 0) + (layerAResp[i] ?? 0);
  }

  let resultFilters: PEQFilter[] = [];
  let reservedLayerBCount = 0;
  let tonalBudget = 0;
  let tonalSlotsExhausted = false;
  let dialedOnTunedCurve = false;
  let targetResp: Float64Array = new Float64Array(n);

  if (mode === 'full') {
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

    const fullLayerBResp = cascadeMagnitudeDb(
      layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9),
      freqs,
      sampleRate,
    );
    for (let i = 0; i < n; i++) {
      targetResp[i] = (tonalResp[i] ?? 0) + (fullLayerBResp[i] ?? 0);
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
    targetResp = cascadeMagnitudeDb(
      layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9),
      freqs,
      sampleRate,
    );
  }

  // Enforce hard hardware ceiling defensively
  if (resultFilters.length > maxBands) {
    resultFilters = resultFilters.slice(0, maxBands);
  }

  const consolidatedResp = cascadeMagnitudeDb(resultFilters, freqs, sampleRate);
  const preampDb =
    resultFilters.length === 0
      ? 0
      : roundTo1Decimal(computeAutoPreamp(consolidatedResp, DEFAULT_PREAMP_MARGIN_DB));
  const headroomWarning = preampDb < HEADROOM_WARNING_THRESHOLD_DB;

  const { rmseDb, maxErrorDb } =
    mode === 'sweepOnly' && exactActiveB.length === layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9).length
      ? { rmseDb: 0, maxErrorDb: 0 }
      : computeErrorStats(targetResp, consolidatedResp);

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
    rmseDb,
    maxErrorDb,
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
