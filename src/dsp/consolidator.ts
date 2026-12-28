/**
 * Hybrid <= 10-Band PEQ Consolidator.
 * Preserves active Layer B Peak & Dip filters verbatim and compresses
 * combined tonal EQ (Layer 0 + Layer A) into the remaining tonal budget (10 - k).
 *
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 * NEVER includes Master Volume or listeningTrimDb.
 */

import type {
  ConsolidationMode,
  ConsolidationResult,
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
export const PEQ_CONSOLIDATOR_VERSION = 'cd-rbj-v1';

const MAX_CONSOLIDATION_CACHE_ENTRIES = 24;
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

export function buildConsolidationSignature(input: ConsolidatePEQInput): string {
  const sr = input.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const la = input.layerA;
  const gridSig = getFreqGridSignature(input.freqs);
  return [
    PEQ_CONSOLIDATOR_VERSION,
    input.mode,
    sr,
    gridSig,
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

export interface ConsolidatePEQInput {
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
  mode: ConsolidationMode;
  sampleRate?: number;
}

function tonalBoundsForFc(_fc: number, type: FilterType): BandBounds {
  return {
    minFc: type === 'HSC' ? 1200 : 20,
    maxFc: type === 'LSC' ? 900 : 16000,
    minGain: -12.0,
    maxGain: 10.0,
    minQ: 0.35,
    maxQ: 5.0,
  };
}

function isWithinTonalBounds(filter: PEQFilter): boolean {
  const b = tonalBoundsForFc(filter.fc, filter.type);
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

  // If the exact active Layer 0 + Layer A filters already fit within budget and hardware bounds,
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
    combinedExact.every(isWithinTonalBounds)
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
    allowShelves: true,
    pruneThresholdDb: TONAL_SKIP_THRESHOLD_DB,
    boundsForFc: tonalBoundsForFc,
  });
}

/**
 * Consolidates Layer 0, Layer A, and Layer B into a hardware-ready PEQ preset
 * strictly bounded to <= 10 bands across all 3 modes ('full', 'tasteOnly', 'sweepOnly').
 * Uses a bounded signature-based cache so unchanged EQ states never re-run the solver.
 */
export function consolidatePEQ(input: ConsolidatePEQInput): ConsolidationResult {
  const sig = buildConsolidationSignature(input);
  const hit = consolidationCache.get(sig);
  if (hit) {
    cacheHits++;
    // Refresh LRU order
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

  const n = freqs.length;

  // Reserve active Layer B filters verbatim (clamped to MAX_PEQ_BANDS)
  const exactActiveB: PEQFilter[] = layerBFilters
    .filter((f) => f.enabled && Math.abs(f.gain) > 1e-9)
    .slice(0, MAX_PEQ_BANDS)
    .map((f) => ({
      id: f.id,
      enabled: true,
      type: f.type,
      fc: f.fc,
      gain: f.gain,
      q: f.q,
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
    tonalBudget = MAX_PEQ_BANDS - reservedLayerBCount;
    tonalSlotsExhausted = reservedLayerBCount >= MAX_PEQ_BANDS;

    const fittedTonal =
      tonalBudget > 0
        ? fitTonalIntoBudget(layer0Filters, layerA, tonalResp, freqs, tonalBudget, sampleRate)
        : [];

    resultFilters = [...fittedTonal, ...exactActiveB];

    const layerBResp = cascadeMagnitudeDb(exactActiveB, freqs, sampleRate);
    for (let i = 0; i < n; i++) {
      targetResp[i] = (tonalResp[i] ?? 0) + (layerBResp[i] ?? 0);
    }
  } else if (mode === 'tasteOnly') {
    reservedLayerBCount = 0;
    tonalBudget = MAX_PEQ_BANDS;
    tonalSlotsExhausted = false;

    resultFilters = fitTonalIntoBudget(
      layer0Filters,
      layerA,
      tonalResp,
      freqs,
      tonalBudget,
      sampleRate,
    );
    targetResp = tonalResp;
  } else {
    // mode === 'sweepOnly'
    reservedLayerBCount = exactActiveB.length;
    tonalBudget = 0;
    tonalSlotsExhausted = false;
    dialedOnTunedCurve = hasActiveLayer0 || !isLayerAFlat(layerA);
    resultFilters = exactActiveB;
    targetResp = cascadeMagnitudeDb(exactActiveB, freqs, sampleRate);
  }

  // Enforce hard 10-band ceiling defensively
  if (resultFilters.length > MAX_PEQ_BANDS) {
    resultFilters = resultFilters.slice(0, MAX_PEQ_BANDS);
  }

  const consolidatedResp = cascadeMagnitudeDb(resultFilters, freqs, sampleRate);
  const preampDb =
    resultFilters.length === 0
      ? 0
      : roundTo1Decimal(computeAutoPreamp(consolidatedResp, DEFAULT_PREAMP_MARGIN_DB));
  const headroomWarning = preampDb < HEADROOM_WARNING_THRESHOLD_DB;

  const { rmseDb, maxErrorDb } =
    mode === 'sweepOnly'
      ? { rmseDb: 0, maxErrorDb: 0 }
      : computeErrorStats(targetResp, consolidatedResp);

  const result: ConsolidationResult = {
    mode,
    filters: resultFilters,
    preampDb,
    bandCount: resultFilters.length,
    maxBands: MAX_PEQ_BANDS,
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
