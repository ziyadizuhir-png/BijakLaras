/**
 * Layer B: Asymmetric Peak & Dip validation and Owliophile/DMS discipline rules.
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 *
 * Rules:
 *  - Hard cap: MAX_LAYER_B_FILTERS = 10
 *  - Soft notice: > 4 filters (SOFT_WARN_LAYER_B_COUNT = 4)
 *  - Peak (Potong): PK, default -3.0 dB, gain [-8.0, -1.0] dB, Q [3.0, 10.0] (default 6.0)
 *  - Dip  (Isi Konservatif): PK, default +2.0 dB, gain [+1.0, +4.0] dB, Q [2.0, 5.0] (default 3.0)
 */

import type { LayerAState, LayerBFilter, LayerBKind, PEQFilter } from '../types/index.ts';
import { biquadMagnitudeDb, cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { DEFAULT_STALE_THRESHOLD_DB, isLayerBStale, layerAToFilters, quantizeLayerA } from './layerA.ts';

export const MAX_LAYER_B_FILTERS = 10;
export const SOFT_WARN_LAYER_B_COUNT = 4;
export const LAYER_B_OVERLAP_THRESHOLD_DB = 1.5;

export const LAYER_B_MIN_FC = 20;
export const LAYER_B_MAX_FC = 16000;

export const LAYER_B_BOUNDS = {
  peak: {
    defaultGain: -3.0,
    minGain: -8.0,
    maxGain: -1.0,
    defaultQ: 6.0,
    minQ: 3.0,
    maxQ: 10.0,
  },
  dip: {
    defaultGain: 2.0,
    minGain: 1.0,
    maxGain: 4.0,
    defaultQ: 3.0,
    minQ: 2.0,
    maxQ: 5.0,
  },
} as const;

export const DOUBLE_BOOST_TREBLE_THRESHOLD_DB = 2.0;
export const DOUBLE_BOOST_AIR_THRESHOLD_DB = DOUBLE_BOOST_TREBLE_THRESHOLD_DB;
export const DOUBLE_BOOST_DIP_FREQ_HZ = 6000;

export interface LayerBCountNotice {
  level: 'none' | 'soft' | 'full';
  message: string | null;
}

export interface CreateLayerBOverrides {
  id?: string;
  enabled?: boolean;
  gain?: number;
  q?: number;
  tunedAtLayerA?: LayerAState;
  tunedBaseDbAtFc?: number;
  tunedBaseBandDb?: { low: number; center: number; high: number };
}

export interface LayerBStaleContext {
  layer0Filters?: readonly PEQFilter[];
  sampleRate?: number;
}

export const COMBINED_TOTAL_MAX_BOOST_DB = 10.0;
export const COMBINED_TOTAL_MIN_CUT_DB = -12.0;

export type LayerBOverlapClassification =
  | 'none'
  | 'intentional_tonal_resonance'
  | 'cancellation'
  | 'overcorrection';

export interface LayerBOverlapInput {
  existingFilters: readonly LayerBFilter[];
  candidateKind: LayerBKind;
  candidateFc: number;
  candidateGain?: number;
  candidateQ?: number;
  /** Optional Layer 0 AutoEQ filters for combined L0 + LA + LB analysis. */
  layer0Filters?: readonly PEQFilter[];
  /** Optional Layer A tonal state for combined L0 + LA + LB analysis. */
  layerA?: LayerAState;
  sampleRate?: number;
  thresholdDb?: number;
}

export interface LayerBOverlapMatch {
  filter: LayerBFilter;
  responseAtFcDb: number;
  /** Peak absolute response exerted by this filter anywhere inside the candidate bandwidth. */
  peakInBandDb: number;
  peakFreqHz: number;
}

export interface LayerBOverlapResult {
  hasOverlap: boolean;
  hasCancellation: boolean;
  dominantFilter: LayerBFilter | null;
  dominantResponseDb: number;
  overlappingFilters: LayerBOverlapMatch[];
  cancellingFilters: LayerBOverlapMatch[];
  combinedGainAtFcDb: number;
  /** Worst-case combined Layer B response across the candidate filter bandwidth. */
  combinedLayerBExtremeDb: number;
  /** Combined Layer 0 + Layer A + Layer B + candidate response at candidateFc. */
  combinedTotalAtFcDb: number;
  /** Worst-case combined Layer 0 + Layer A + Layer B + candidate response across bandwidth. */
  combinedTotalExtremeDb: number;
  /** Frequency (Hz) where the worst-case combined response occurs within the bandwidth. */
  worstFreqHz: number;
  exceedsPracticalLimit: boolean;
  cumulativeBoostWarning: boolean;
  excessiveCutWarning: boolean;
  practicalLimitDb: number;
  classification: LayerBOverlapClassification;
  /** True when user attention is warranted (overlap, cancellation, or practical limit exceeded). */
  shouldWarn: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(Math.max(val, min), max);
}

/**
 * Computes the -3 dB bandwidth frequency range `[fLow, fHigh]` of a peaking filter
 * from its center frequency `fcHz` and quality factor `q`.
 */
export function computeFilterBandwidthRange(
  fcHz: number,
  q: number,
  minHz: number = LAYER_B_MIN_FC,
  maxHz: number = LAYER_B_MAX_FC,
): { fLow: number; fHigh: number; bwOctaves: number } {
  const safeFc = clamp(Number.isFinite(fcHz) ? fcHz : 1000, minHz, maxHz);
  const safeQ = Math.max(0.2, Number.isFinite(q) ? q : 3.0);
  // Exact inverse of 1/Q = 2 * sinh((ln 2 / 2) * BW)
  const bwOctaves = (2 * Math.asinh(1 / (2 * safeQ))) / Math.LN2;
  const halfRatio = Math.pow(2, bwOctaves / 2);
  return {
    fLow: clamp(safeFc / halfRatio, minHz, maxHz),
    fHigh: clamp(safeFc * halfRatio, minHz, maxHz),
    bwOctaves,
  };
}

/**
 * Builds a dense log-spaced probe frequency array spanning a filter's full bandwidth
 * (extending slightly into its skirts) and always including exact `fcHz`.
 */
function buildBandwidthProbeGrid(
  fcHz: number,
  q: number,
  sampleRate: number,
  points: number = 25,
): Float64Array {
  const maxFreq = Math.min(LAYER_B_MAX_FC, sampleRate * 0.49);
  const { fLow, fHigh } = computeFilterBandwidthRange(fcHz, q, LAYER_B_MIN_FC, maxFreq);
  const spanLow = clamp(fLow, LAYER_B_MIN_FC, maxFreq);
  const spanHigh = clamp(fHigh, LAYER_B_MIN_FC, maxFreq);
  const count = Math.max(5, points);
  const freqs = new Float64Array(count);
  const mid = Math.floor(count / 2);
  const logLow = Math.log(spanLow);
  const logFc = Math.log(clamp(fcHz, spanLow, spanHigh));
  const logHigh = Math.log(spanHigh);

  for (let i = 0; i < mid; i++) {
    const t = i / mid;
    freqs[i] = Math.exp(logLow + t * (logFc - logLow));
  }
  freqs[mid] = clamp(fcHz, LAYER_B_MIN_FC, maxFreq);
  for (let i = mid + 1; i < count; i++) {
    const t = (i - mid) / (count - 1 - mid);
    freqs[i] = Math.exp(logFc + t * (logHigh - logFc));
  }
  return freqs;
}

/**
 * Quantizes a dB scalar (such as `tunedBaseDbAtFc`) cleanly to 0.1 dB increments,
 * eliminating IEEE-754 floating-point artifacts and `-0`.
 */
export function quantizeBaseDb(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Evaluates the combined Layer 0 + Layer A magnitude response (dB) at a single frequency `fcHz`,
 * quantized cleanly to 0.1 dB for frequency-aware Layer B stale detection.
 */
export function computeBaseResponseAtFc(
  layer0Filters: readonly PEQFilter[],
  layerA: LayerAState,
  fcHz: number,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): number {
  if (!Number.isFinite(fcHz) || fcHz <= 0) {
    return 0;
  }
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const safeFc = clamp(fcHz, 1, safeSr * 0.49);
  const probe = new Float64Array([safeFc]);
  const combinedFilters: PEQFilter[] = [...layer0Filters, ...layerAToFilters(layerA)];
  const mag = cascadeMagnitudeDb(combinedFilters, probe, safeSr)[0] ?? 0;
  return quantizeBaseDb(mag);
}

/**
 * Combined Response Overlap Analyzer (Layer 0 + Layer A + Layer B):
 *  - Evaluates across the full filter bandwidth (not just `candidateFc`).
 *  - Detects same-direction overlap, opposite-direction filter cancellation,
 *    cumulative boost, and excessive cut.
 *  - Distinguishes intentional broad tonal (L0+LA) + narrow resonance (LB) overlap
 *    from potential overcorrection.
 *  - Flags `exceedsPracticalLimit` whenever combined practical limits are exceeded
 *    even if no individual filter crosses `thresholdDb`.
 *  - Pure TypeScript, never auto-merges or auto-deletes filters.
 */
export function detectLayerBOverlap(input: LayerBOverlapInput): LayerBOverlapResult {
  const {
    existingFilters,
    candidateKind,
    candidateFc,
    layer0Filters = [],
    layerA,
    sampleRate = DEFAULT_SAMPLE_RATE,
    thresholdDb = LAYER_B_OVERLAP_THRESHOLD_DB,
  } = input;

  const bounds = LAYER_B_BOUNDS[candidateKind];
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const safeFc = Number.isFinite(candidateFc)
    ? clamp(candidateFc, LAYER_B_MIN_FC, Math.min(LAYER_B_MAX_FC, safeSr * 0.49))
    : 8000;
  const candidateGain =
    input.candidateGain !== undefined && Number.isFinite(input.candidateGain)
      ? clamp(input.candidateGain, bounds.minGain, bounds.maxGain)
      : bounds.defaultGain;
  const candidateQ =
    input.candidateQ !== undefined && Number.isFinite(input.candidateQ)
      ? clamp(input.candidateQ, bounds.minQ, bounds.maxQ)
      : bounds.defaultQ;

  const probe = buildBandwidthProbeGrid(safeFc, candidateQ, safeSr, 25);
  const centerIdx = Math.floor(probe.length / 2);

  const overlappingFilters: LayerBOverlapMatch[] = [];
  const cancellingFilters: LayerBOverlapMatch[] = [];
  let dominantFilter: LayerBFilter | null = null;
  let dominantAbsDb = 0;
  let dominantResponseDb = 0;

  for (let i = 0; i < existingFilters.length; i++) {
    const f = existingFilters[i]!;
    if (!f.enabled) {
      continue;
    }
    const respArr = biquadMagnitudeDb(f, probe, safeSr);
    const respAtFc = respArr[centerIdx] ?? 0;

    // Find peak response exerted by `f` across the candidate bandwidth
    let peakVal = respAtFc;
    let peakFreq = probe[centerIdx] ?? safeFc;
    for (let j = 0; j < respArr.length; j++) {
      const v = respArr[j] ?? 0;
      if (Math.abs(v) > Math.abs(peakVal)) {
        peakVal = v;
        peakFreq = probe[j] ?? safeFc;
      }
    }

    if (f.kind === candidateKind) {
      const isSameDirectionOverlap =
        candidateKind === 'peak' ? peakVal <= -thresholdDb : peakVal >= thresholdDb;
      if (isSameDirectionOverlap) {
        const roundedAtFc = quantizeBaseDb(respAtFc);
        const roundedPeak = quantizeBaseDb(peakVal);
        overlappingFilters.push({
          filter: f,
          responseAtFcDb: roundedAtFc,
          peakInBandDb: roundedPeak,
          peakFreqHz: Math.round(peakFreq),
        });
        const absDb = Math.abs(peakVal);
        if (absDb > dominantAbsDb) {
          dominantAbsDb = absDb;
          dominantFilter = f;
          dominantResponseDb = roundedPeak;
        }
      }
    } else {
      // Opposite-direction Layer B filter within the same bandwidth -> potential cancellation
      const isCancelling =
        candidateKind === 'peak' ? peakVal >= thresholdDb : peakVal <= -thresholdDb;
      if (isCancelling) {
        cancellingFilters.push({
          filter: f,
          responseAtFcDb: quantizeBaseDb(respAtFc),
          peakInBandDb: quantizeBaseDb(peakVal),
          peakFreqHz: Math.round(peakFreq),
        });
      }
    }
  }

  // Evaluate combined Layer B + candidate across the full bandwidth
  const candidateFilter: PEQFilter = {
    id: '__candidate__',
    enabled: true,
    type: 'PK',
    fc: safeFc,
    gain: candidateGain,
    q: candidateQ,
  };
  const layerBAndCandidate = [...existingFilters, candidateFilter];
  const combinedLayerBArr = cascadeMagnitudeDb(layerBAndCandidate, probe, safeSr);
  const combinedLayerBAtFcRaw = combinedLayerBArr[centerIdx] ?? 0;

  let combinedLayerBExtremeRaw = combinedLayerBAtFcRaw;
  let worstFreqHz = safeFc;
  for (let j = 0; j < combinedLayerBArr.length; j++) {
    const v = combinedLayerBArr[j] ?? 0;
    const isWorse =
      candidateKind === 'peak' ? v < combinedLayerBExtremeRaw : v > combinedLayerBExtremeRaw;
    if (isWorse) {
      combinedLayerBExtremeRaw = v;
      worstFreqHz = probe[j] ?? safeFc;
    }
  }

  // Evaluate combined Layer 0 + Layer A + Layer B + candidate across the full bandwidth
  const baseFilters: PEQFilter[] = [
    ...layer0Filters,
    ...(layerA ? layerAToFilters(layerA) : []),
  ];
  const baseArr =
    baseFilters.length > 0 ? cascadeMagnitudeDb(baseFilters, probe, safeSr) : new Float64Array(probe.length);
  const combinedTotalAtFcRaw = (baseArr[centerIdx] ?? 0) + combinedLayerBAtFcRaw;
  let combinedTotalMaxRaw = combinedTotalAtFcRaw;
  let combinedTotalMinRaw = combinedTotalAtFcRaw;
  let totalWorstFreqHz = safeFc;

  for (let j = 0; j < probe.length; j++) {
    const total = (baseArr[j] ?? 0) + (combinedLayerBArr[j] ?? 0);
    if (total > combinedTotalMaxRaw) {
      combinedTotalMaxRaw = total;
      if (candidateKind === 'dip') totalWorstFreqHz = probe[j] ?? safeFc;
    }
    if (total < combinedTotalMinRaw) {
      combinedTotalMinRaw = total;
      if (candidateKind === 'peak') totalWorstFreqHz = probe[j] ?? safeFc;
    }
  }

  const combinedTotalExtremeRaw =
    candidateKind === 'peak' ? combinedTotalMinRaw : combinedTotalMaxRaw;

  const eps = 1e-6;
  const practicalLimitDb = candidateKind === 'peak' ? bounds.minGain : bounds.maxGain;
  const exceedsLayerBLimit =
    candidateKind === 'peak'
      ? combinedLayerBExtremeRaw < bounds.minGain - eps
      : combinedLayerBExtremeRaw > bounds.maxGain + eps;

  const hasBaseContext = baseFilters.length > 0;
  const cumulativeBoostWarning =
    hasBaseContext && combinedTotalMaxRaw > COMBINED_TOTAL_MAX_BOOST_DB + eps;
  const excessiveCutWarning =
    hasBaseContext && combinedTotalMinRaw < COMBINED_TOTAL_MIN_CUT_DB - eps;

  const exceedsPracticalLimit =
    exceedsLayerBLimit || cumulativeBoostWarning || excessiveCutWarning;

  if ((cumulativeBoostWarning || excessiveCutWarning) && !exceedsLayerBLimit) {
    worstFreqHz = totalWorstFreqHz;
  }

  const hasOverlap = dominantFilter !== null;
  const hasCancellation = cancellingFilters.length > 0;
  const baseAtFcAbs = Math.abs(baseArr[centerIdx] ?? 0);

  let classification: LayerBOverlapClassification = 'none';
  if (exceedsPracticalLimit || hasOverlap) {
    classification = 'overcorrection';
  } else if (hasCancellation) {
    classification = 'cancellation';
  } else if (hasBaseContext && baseAtFcAbs >= thresholdDb) {
    // Broad tonal adjustment (L0+LA) + narrow resonance correction (LB) coexisting safely
    classification = 'intentional_tonal_resonance';
  }

  return {
    hasOverlap,
    hasCancellation,
    dominantFilter,
    dominantResponseDb,
    overlappingFilters,
    cancellingFilters,
    combinedGainAtFcDb: quantizeBaseDb(combinedLayerBAtFcRaw),
    combinedLayerBExtremeDb: quantizeBaseDb(combinedLayerBExtremeRaw),
    combinedTotalAtFcDb: quantizeBaseDb(combinedTotalAtFcRaw),
    combinedTotalExtremeDb: quantizeBaseDb(combinedTotalExtremeRaw),
    worstFreqHz: Math.round(worstFreqHz),
    exceedsPracticalLimit,
    cumulativeBoostWarning,
    excessiveCutWarning,
    practicalLimitDb,
    classification,
    shouldWarn: hasOverlap || hasCancellation || exceedsPracticalLimit,
  };
}

/**
 * Strictly validates that a Layer B filter uses type `PK` only and stays within
 * the asymmetric Peak/Dip frequency, gain, and Q bounds defined by `layerB.ts`.
 * Throws a clear Bahasa Melayu error on violation (used by backup/import validators).
 */
export function validateLayerBFilterBounds(
  filter: LayerBFilter,
  label = 'Layer B',
  source: 'draft' | 'session' = 'draft',
): void {
  if (filter.type !== 'PK') {
    throw new Error(
      `Jenis penapis ${label} tidak sah ("${String(filter.type)}"): penapis Peak & Dip hanya membenarkan jenis PK.`,
    );
  }
  const bounds = LAYER_B_BOUNDS[filter.kind];
  if (!bounds) {
    throw new Error(`Kategori Peak/Dip pada ${label} tidak sah.`);
  }
  if (!Number.isFinite(filter.fc) || filter.fc < LAYER_B_MIN_FC || filter.fc > LAYER_B_MAX_FC) {
    throw new Error(
      `Frekuensi ${label} (${filter.fc} Hz) di luar julat sah (${LAYER_B_MIN_FC}–${LAYER_B_MAX_FC} Hz).`,
    );
  }
  const eps = 1e-6;
  // Confirmed sessions persist scaleLayerBFilters() output, not the draft slider
  // values, so a scaled magnitude may legitimately fall below the draft minimum.
  // Accept only exact signed tenths that keep the filter's own direction, and
  // require zero gain to be disabled. Everything else keeps strict draft bounds.
  const scaledSessionGain =
    source === 'session' &&
    Math.abs(filter.gain) < 1 &&
    Number.isInteger(Math.round(filter.gain * 10)) &&
    Math.abs(filter.gain * 10 - Math.round(filter.gain * 10)) < eps &&
    (filter.gain === 0
      ? !filter.enabled
      : filter.kind === 'peak'
        ? filter.gain < 0
        : filter.gain > 0);
  if (
    !scaledSessionGain &&
    (!Number.isFinite(filter.gain) ||
      filter.gain < bounds.minGain - eps ||
      filter.gain > bounds.maxGain + eps)
  ) {
    throw new Error(
      `Gain ${label} (${filter.gain} dB) di luar julat sah bagi ${filter.kind} (${bounds.minGain} hingga ${bounds.maxGain} dB).`,
    );
  }
  if (
    !Number.isFinite(filter.q) ||
    filter.q < bounds.minQ - eps ||
    filter.q > bounds.maxQ + eps
  ) {
    throw new Error(
      `Nilai Q ${label} (${filter.q}) di luar julat sah bagi ${filter.kind} (${bounds.minQ} hingga ${bounds.maxQ}).`,
    );
  }
}

/**
 * Clamps an existing Layer B filter strictly to the asymmetric Peak or Dip bounds.
 */
export function clampLayerBFilter(filter: LayerBFilter): LayerBFilter {
  const bounds = LAYER_B_BOUNDS[filter.kind];
  const fc = Number.isFinite(filter.fc)
    ? clamp(filter.fc, LAYER_B_MIN_FC, LAYER_B_MAX_FC)
    : 8000;
  const gain = Number.isFinite(filter.gain)
    ? clamp(filter.gain, bounds.minGain, bounds.maxGain)
    : bounds.defaultGain;
  const q = Number.isFinite(filter.q)
    ? clamp(filter.q, bounds.minQ, bounds.maxQ)
    : bounds.defaultQ;

  const clamped: LayerBFilter = {
    ...filter,
    type: 'PK',
    fc,
    gain,
    q,
  };
  if (filter.tunedAtLayerA) {
    clamped.tunedAtLayerA = quantizeLayerA(filter.tunedAtLayerA);
  }
  if (filter.tunedBaseDbAtFc !== undefined && Number.isFinite(filter.tunedBaseDbAtFc)) {
    clamped.tunedBaseDbAtFc = quantizeBaseDb(filter.tunedBaseDbAtFc);
  }
  if (filter.tunedBaseBandDb) {
    clamped.tunedBaseBandDb = {
      low: quantizeBaseDb(filter.tunedBaseBandDb.low),
      center: quantizeBaseDb(filter.tunedBaseBandDb.center),
      high: quantizeBaseDb(filter.tunedBaseBandDb.high),
    };
  }
  return clamped;
}

/** Re-seat evidence belongs to the tested filter, not just its id. */
export function editLayerBFilter(
  filter: LayerBFilter,
  patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled' | 'reSeatVerified'>>,
): LayerBFilter {
  const next = clampLayerBFilter({ ...filter, ...patch });
  if (next.fc !== filter.fc || next.gain !== filter.gain || next.q !== filter.q) {
    next.reSeatVerified = false;
  }
  return next;
}

/**
 * Creates a validated Layer B Peak or Dip filter, enforcing the hard 10-filter ceiling
 * and asymmetric Peak vs Dip gain/Q bounds.
 */
export function createLayerBFilter(
  kind: LayerBKind,
  fc: number,
  currentCount: number,
  overrides: CreateLayerBOverrides = {},
): LayerBFilter {
  if (!Number.isFinite(currentCount) || currentCount < 0) {
    throw new Error('Bilangan penapis Peak & Dip semasa tidak sah.');
  }

  if (currentCount >= MAX_LAYER_B_FILTERS) {
    throw new Error(
      `Had maksimum ${MAX_LAYER_B_FILTERS} penapis Peak & Dip telah dicapai. Sila padam satu penapis sedia ada sebelum menambah yang baharu.`,
    );
  }

  if (!Number.isFinite(fc) || fc <= 0) {
    throw new Error('Frekuensi penapis Peak & Dip mestilah nombor positif yang sah.');
  }

  const bounds = LAYER_B_BOUNDS[kind];
  const clampedFc = clamp(fc, LAYER_B_MIN_FC, LAYER_B_MAX_FC);
  const rawGain =
    overrides.gain !== undefined && Number.isFinite(overrides.gain)
      ? overrides.gain
      : bounds.defaultGain;
  const rawQ =
    overrides.q !== undefined && Number.isFinite(overrides.q) ? overrides.q : bounds.defaultQ;

  const clampedGain = clamp(rawGain, bounds.minGain, bounds.maxGain);
  const clampedQ = clamp(rawQ, bounds.minQ, bounds.maxQ);

  const created: LayerBFilter = {
    id: overrides.id ?? `layerB-${kind}-${Math.round(clampedFc)}-${currentCount + 1}`,
    enabled: overrides.enabled ?? true,
    type: 'PK',
    kind,
    fc: clampedFc,
    gain: clampedGain,
    q: clampedQ,
  };
  if (overrides.tunedAtLayerA) {
    created.tunedAtLayerA = quantizeLayerA(overrides.tunedAtLayerA);
  }
  if (overrides.tunedBaseDbAtFc !== undefined && Number.isFinite(overrides.tunedBaseDbAtFc)) {
    created.tunedBaseDbAtFc = quantizeBaseDb(overrides.tunedBaseDbAtFc);
  }
  if (overrides.tunedBaseBandDb) {
    created.tunedBaseBandDb = {
      low: quantizeBaseDb(overrides.tunedBaseBandDb.low),
      center: quantizeBaseDb(overrides.tunedBaseBandDb.center),
      high: quantizeBaseDb(overrides.tunedBaseBandDb.high),
    };
  }
  return created;
}

/**
 * Evaluates the combined Layer 0 + Layer A magnitude response (dB) across a Layer B filter's
 * full -3 dB bandwidth (`[fLow, fc, fHigh]`), quantized to 0.1 dB.
 */
export function computeBaseResponseAcrossBand(
  layer0Filters: readonly PEQFilter[],
  layerA: LayerAState,
  fcHz: number,
  q: number,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): { low: number; center: number; high: number } {
  if (!Number.isFinite(fcHz) || fcHz <= 0) {
    return { low: 0, center: 0, high: 0 };
  }
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const maxFreq = Math.min(LAYER_B_MAX_FC, safeSr * 0.49);
  const { fLow, fHigh } = computeFilterBandwidthRange(fcHz, q, LAYER_B_MIN_FC, maxFreq);
  const safeFc = clamp(fcHz, LAYER_B_MIN_FC, maxFreq);
  const probe = new Float64Array([fLow, safeFc, fHigh]);
  const combinedFilters: PEQFilter[] = [...layer0Filters, ...layerAToFilters(layerA)];
  const mags = cascadeMagnitudeDb(combinedFilters, probe, safeSr);
  return {
    low: quantizeBaseDb(mags[0] ?? 0),
    center: quantizeBaseDb(mags[1] ?? 0),
    high: quantizeBaseDb(mags[2] ?? 0),
  };
}

/**
 * Checks whether an individual Layer B filter is stale:
 *  - When `filter.tunedBaseBandDb` is present, evaluates combined Layer 0 + Layer A
 *    across the filter's full bandwidth `[fLow, fc, fHigh]` and flags stale iff the max
 *    delta across the band >= `thresholdDb`. Unaffected frequency regions stay clean.
 *  - When only legacy `filter.tunedBaseDbAtFc` is present, evaluates at `filter.fc`.
 *  - For older legacy filters without base dB snapshots, falls back to `tunedAtLayerA`.
 */
export function isLayerBFilterStale(
  filter: LayerBFilter,
  currentLayerA: LayerAState,
  fallbackSnapshot?: LayerAState,
  thresholdDb: number = DEFAULT_STALE_THRESHOLD_DB,
  context?: LayerBStaleContext,
): boolean {
  const eps = 1e-9;
  if (
    filter.tunedBaseBandDb &&
    Number.isFinite(filter.tunedBaseBandDb.low) &&
    Number.isFinite(filter.tunedBaseBandDb.center) &&
    Number.isFinite(filter.tunedBaseBandDb.high)
  ) {
    const cur = computeBaseResponseAcrossBand(
      context?.layer0Filters ?? [],
      currentLayerA,
      filter.fc,
      filter.q,
      context?.sampleRate ?? DEFAULT_SAMPLE_RATE,
    );
    const maxDelta = Math.max(
      Math.abs(cur.low - filter.tunedBaseBandDb.low),
      Math.abs(cur.center - filter.tunedBaseBandDb.center),
      Math.abs(cur.high - filter.tunedBaseBandDb.high),
    );
    return maxDelta >= thresholdDb - eps;
  }

  if (filter.tunedBaseDbAtFc !== undefined && Number.isFinite(filter.tunedBaseDbAtFc)) {
    const currentBaseDbAtFc = computeBaseResponseAtFc(
      context?.layer0Filters ?? [],
      currentLayerA,
      filter.fc,
      context?.sampleRate ?? DEFAULT_SAMPLE_RATE,
    );
    return Math.abs(currentBaseDbAtFc - filter.tunedBaseDbAtFc) >= thresholdDb - eps;
  }

  const snapshot = filter.tunedAtLayerA ?? fallbackSnapshot;
  return isLayerBStale(snapshot, currentLayerA, thresholdDb);
}

/**
 * Returns true if ANY Layer B filter in the list is stale relative to the current base curve.
 * Editing or reviewing a single filter updates only that filter's `tunedAtLayerA` / `tunedBaseDbAtFc`,
 * so untouched stale filters remain flagged until they are individually reviewed.
 */
export function hasAnyStaleLayerBFilter(
  filters: readonly LayerBFilter[],
  currentLayerA: LayerAState,
  fallbackSnapshot?: LayerAState,
  thresholdDb: number = DEFAULT_STALE_THRESHOLD_DB,
  context?: LayerBStaleContext,
): boolean {
  if (filters.length === 0) {
    return false;
  }
  return filters.some((f) =>
    isLayerBFilterStale(f, currentLayerA, fallbackSnapshot, thresholdDb, context),
  );
}

/**
 * Returns a gentle, non-blocking Bahasa Melayu hint if Layer A `treble` is already
 * raised (>= +2.0 dB) and the user adds a positive `dip` boost above 6,000 Hz.
 */
export function getDoubleBoostHint(
  layerA: LayerAState,
  candidate: Pick<LayerBFilter, 'kind' | 'fc'>,
): string | null {
  const trebleGain = layerA.schema === 'v1_4slider' ? (layerA.legacyAir ?? 0) : layerA.treble;
  if (
    trebleGain >= DOUBLE_BOOST_TREBLE_THRESHOLD_DB &&
    candidate.kind === 'dip' &&
    candidate.fc > DOUBLE_BOOST_DIP_FREQ_HZ
  ) {
    return 'Treble sudah dinaikkan — untuk cerahkan keseluruhan treble, laras di tab Laras. Gunakan Isi Dip hanya untuk lekuk setempat yang jelas kosong pada muzik.';
  }
  return null;
}

export interface StartTopEndInput {
  startHz: number;
  topHz: number;
  endHz: number;
  kind: LayerBKind;
  sampleRate?: number;
}

export interface StartTopEndSuccess {
  ok: true;
  kind: LayerBKind;
  fc: number;
  fLow: number;
  fHigh: number;
  bwOctaves: number;
  rawEstimatedQ: number;
  estimatedQ: number;
  wasQClamped: boolean;
  defaultGain: number;
  direction: 'ascending' | 'descending';
}

export interface StartTopEndError {
  ok: false;
  error: string;
}

export type StartTopEndResult = StartTopEndSuccess | StartTopEndError;

export const STE_MIN_BW_OCTAVES = 0.03;
export const STE_MAX_BW_OCTAVES = 2.0;

/**
 * RBJ digital frequency-warped bandwidth-to-Q conversion:
 *   1 / Q = 2 * sinh((ln(2) / 2) * BW * (w0 / sin(w0)))
 *
 * Uses the true operating `sampleRate` so high-frequency filters near Nyquist
 * preserve accurate digital bandwidth. Pure TypeScript.
 */
export function bwOctavesToDigitalQ(
  fcHz: number,
  bwOctaves: number,
  sampleRate: number = 48000,
): number {
  if (!Number.isFinite(fcHz) || fcHz <= 0 || !Number.isFinite(bwOctaves) || bwOctaves <= 0) {
    return 1.0;
  }
  const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const safeFc = Math.min(Math.max(fcHz, 1), safeSr * 0.49);
  const w0 = (2 * Math.PI * safeFc) / safeSr;
  const sinW0 = Math.sin(w0);
  const warp = sinW0 > 1e-12 ? w0 / sinW0 : 1.0;
  const invQ = 2 * Math.sinh((Math.LN2 / 2) * bwOctaves * warp);
  if (!Number.isFinite(invQ) || invQ <= 1e-12) {
    return 100;
  }
  return 1 / invQ;
}

/**
 * Evaluates a guided 3-point `Mula -> Puncak -> Tamat` (`Start -> Top -> End`) sweep marking.
 *  - Supports both ascending (`Start < Top < End`) and descending (`Start > Top > End`) sweeps.
 *  - Strictly rejects overlapping markers, `Top` outside `(fLow, fHigh)`, or impossible bandwidths.
 *  - Computes an honest `Anggaran Q` using RBJ digital bandwidth warping at `sampleRate`,
 *    clamped to safe asymmetric Peak (`3.0..10.0`, `-3.0 dB`) or Dip (`2.0..5.0`, `+2.0 dB`) bounds.
 */
export function evaluateStartTopEndMarkers(input: StartTopEndInput): StartTopEndResult {
  const { startHz, topHz, endHz, kind, sampleRate = 48000 } = input;

  if (!Number.isFinite(startHz) || !Number.isFinite(topHz) || !Number.isFinite(endHz)) {
    return {
      ok: false,
      error: 'Sila tandakan ketiga-tiga titik Mula, Puncak, dan Tamat yang sah.',
    };
  }

  if (
    startHz < LAYER_B_MIN_FC ||
    startHz > LAYER_B_MAX_FC ||
    topHz < LAYER_B_MIN_FC ||
    topHz > LAYER_B_MAX_FC ||
    endHz < LAYER_B_MIN_FC ||
    endHz > LAYER_B_MAX_FC
  ) {
    return {
      ok: false,
      error: `Semua tanda mestilah dalam julat ${LAYER_B_MIN_FC}–${LAYER_B_MAX_FC} Hz.`,
    };
  }

  const eps = 1e-6;
  if (
    Math.abs(startHz - endHz) <= eps ||
    Math.abs(topHz - startHz) <= eps ||
    Math.abs(topHz - endHz) <= eps
  ) {
    return {
      ok: false,
      error: 'Tanda Mula, Puncak, dan Tamat tidak boleh bertindih pada frekuensi yang sama.',
    };
  }

  const direction: 'ascending' | 'descending' = startHz < endHz ? 'ascending' : 'descending';
  const fLow = Math.min(startHz, endHz);
  const fHigh = Math.max(startHz, endHz);

  if (!(topHz > fLow && topHz < fHigh)) {
    return {
      ok: false,
      error: 'Puncak mestilah berada di antara tanda Mula dan Tamat.',
    };
  }

  const bwOctaves = Math.log2(fHigh / fLow);
  if (!Number.isFinite(bwOctaves) || bwOctaves < STE_MIN_BW_OCTAVES) {
    return {
      ok: false,
      error: 'Jarak Mula dan Tamat terlalu sempit untuk mengira Anggaran Q yang stabil.',
    };
  }
  if (bwOctaves > STE_MAX_BW_OCTAVES) {
    return {
      ok: false,
      error: 'Jarak Mula dan Tamat terlalu lebar (> 2 oktaf). Gunakan tab Laras untuk tona lebar.',
    };
  }

  const bounds = LAYER_B_BOUNDS[kind];
  const rawEstimatedQ = bwOctavesToDigitalQ(topHz, bwOctaves, sampleRate);
  const clampedQ = clamp(rawEstimatedQ, bounds.minQ, bounds.maxQ);
  const roundedQ = Math.round(clampedQ * 10) / 10;
  const wasQClamped = Math.abs(rawEstimatedQ - clampedQ) > 1e-6;

  return {
    ok: true,
    kind,
    fc: Math.round(topHz),
    fLow: Math.round(fLow),
    fHigh: Math.round(fHigh),
    bwOctaves,
    rawEstimatedQ,
    estimatedQ: roundedQ,
    wasQClamped,
    defaultGain: bounds.defaultGain,
    direction,
  };
}

/**
 * Returns soft guidance when active Layer B count exceeds 4, and full-slot notice at 10.
 */
export function getLayerBCountNotice(count: number): LayerBCountNotice {
  if (count >= MAX_LAYER_B_FILTERS) {
    return {
      level: 'full',
      message: `Slot penapis Peak & Dip penuh (${MAX_LAYER_B_FILTERS}/${MAX_LAYER_B_FILTERS}). Tiada baki slot tona dalam Personal PEQ 10-band.`,
    };
  }
  if (count > SOFT_WARN_LAYER_B_COUNT) {
    return {
      level: 'soft',
      message: `Anda menggunakan ${count} penapis Peak & Dip (disarankan ≤ ${SOFT_WARN_LAYER_B_COUNT}). Baki slot untuk tona dalam Personal PEQ 10-band semakin berkurangan.`,
    };
  }
  return {
    level: 'none',
    message: null,
  };
}

export const CANCELLATION_DIP_MIN_HZ = 6500;
export const CANCELLATION_DIP_MAX_HZ = 10500;
export const CANCELLATION_DIP_MIN_Q = 3.0;
export const CANCELLATION_DIP_MIN_GAIN_DB = 3.0;

/**
 * Returns true when a narrow Layer B Dip boost falls inside the classic ear-canal
 * standing-wave cancellation region (6.5–10.5 kHz, Q >= 3.0, gain >= +3.0 dB),
 * where aggressive boosting risks distortion or harsh off-axis spikes.
 */
export function isCancellationDipZone(fcHz: number, q: number, gainDb: number): boolean {
  if (!Number.isFinite(fcHz) || !Number.isFinite(q) || !Number.isFinite(gainDb)) {
    return false;
  }
  return (
    fcHz >= CANCELLATION_DIP_MIN_HZ &&
    fcHz <= CANCELLATION_DIP_MAX_HZ &&
    q >= CANCELLATION_DIP_MIN_Q &&
    gainDb >= CANCELLATION_DIP_MIN_GAIN_DB
  );
}

/**
 * Scales the gain of every Layer B filter proportionally by `strengthPct` (`0..100%`)
 * without adding extra PEQ bands or mutating the original filter array.
 *  - `100%`: returns exact original filter gains.
 *  - `0%`: neutralizes Layer B gains (`gain = 0`, `enabled = false`).
 *  - `1..99%`: scales `gain` linearly and quantizes cleanly to 0.1 dB.
 */
export function scaleLayerBFilters(
  filters: readonly LayerBFilter[],
  strengthPct: number,
): LayerBFilter[] {
  const clamped = Number.isFinite(strengthPct) ? clamp(strengthPct, 0, 100) : 100;
  if (clamped >= 99.95) {
    return filters.map((f) => ({ ...f }));
  }
  const factor = clamped / 100;
  return filters.map((f) => {
    const scaledRaw = Math.round(f.gain * factor * 10) / 10;
    const scaledGain = Object.is(scaledRaw, -0) ? 0 : scaledRaw;
    return {
      ...f,
      gain: scaledGain,
      enabled: f.enabled && Math.abs(scaledGain) > 1e-9,
    };
  });
}

// RBJ PK half-gain crossings are symmetric in tan(pi*f/fs), not in Hz.
export function peakAudit(filter: PEQFilter, local: readonly PEQFilter[], rate: number) {
  const { fc, q } = filter;
  if (filter.type !== 'PK' || !filter.enabled || !filter.gain || !(q>0 && fc>0 && fc<rate*.495)) return null;
  const ratio = Math.exp(Math.asinh(.5/q));
  const w = Math.tan(Math.PI*fc/rate);
  const low = Math.atan(w/ratio)*rate/Math.PI;
  const high = Math.atan(w*ratio)*rate/Math.PI;
  const probe = Float64Array.of(low,fc,high);
  const band = biquadMagnitudeDb(filter,probe,rate);
  const total = cascadeMagnitudeDb(local,probe,rate);
  return {low, high, center:band[1]!, total:total[1]!, edges:[band[0]!,band[2]!]};
}
