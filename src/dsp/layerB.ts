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

import type { LayerAState, LayerBFilter, LayerBKind } from '../types/index.ts';
import { DEFAULT_STALE_THRESHOLD_DB, isLayerBStale, quantizeLayerA } from './layerA.ts';

export const MAX_LAYER_B_FILTERS = 10;
export const SOFT_WARN_LAYER_B_COUNT = 4;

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

export const DOUBLE_BOOST_AIR_THRESHOLD_DB = 2.0;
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
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(Math.max(val, min), max);
}

/**
 * Strictly validates that a Layer B filter uses type `PK` only and stays within
 * the asymmetric Peak/Dip frequency, gain, and Q bounds defined by `layerB.ts`.
 * Throws a clear Bahasa Melayu error on violation (used by backup/import validators).
 */
export function validateLayerBFilterBounds(filter: LayerBFilter, label = 'Layer B'): void {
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
  if (
    !Number.isFinite(filter.gain) ||
    filter.gain < bounds.minGain - eps ||
    filter.gain > bounds.maxGain + eps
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
  return clamped;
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
  return created;
}

/**
 * Checks whether an individual Layer B filter is stale relative to `currentLayerA`.
 * Prefers the filter's own `tunedAtLayerA` metadata and falls back to a legacy
 * session/IEM-level `fallbackSnapshot` only when per-filter metadata is absent.
 */
export function isLayerBFilterStale(
  filter: LayerBFilter,
  currentLayerA: LayerAState,
  fallbackSnapshot?: LayerAState,
  thresholdDb: number = DEFAULT_STALE_THRESHOLD_DB,
): boolean {
  const snapshot = filter.tunedAtLayerA ?? fallbackSnapshot;
  return isLayerBStale(snapshot, currentLayerA, thresholdDb);
}

/**
 * Returns true if ANY Layer B filter in the list is stale relative to `currentLayerA`.
 * Editing or reviewing a single filter updates only that filter's `tunedAtLayerA`, so
 * untouched stale filters remain flagged until they are individually reviewed.
 */
export function hasAnyStaleLayerBFilter(
  filters: readonly LayerBFilter[],
  currentLayerA: LayerAState,
  fallbackSnapshot?: LayerAState,
  thresholdDb: number = DEFAULT_STALE_THRESHOLD_DB,
): boolean {
  if (filters.length === 0) {
    return false;
  }
  return filters.some((f) =>
    isLayerBFilterStale(f, currentLayerA, fallbackSnapshot, thresholdDb),
  );
}

/**
 * Returns a gentle, non-blocking Bahasa Melayu hint if Layer A `air` is already
 * raised (>= +2.0 dB) and the user adds a positive `dip` boost above 6,000 Hz.
 */
export function getDoubleBoostHint(
  layerA: LayerAState,
  candidate: Pick<LayerBFilter, 'kind' | 'fc'>,
): string | null {
  if (
    layerA.air >= DOUBLE_BOOST_AIR_THRESHOLD_DB &&
    candidate.kind === 'dip' &&
    candidate.fc > DOUBLE_BOOST_DIP_FREQ_HZ
  ) {
    return 'Treble (Air) sudah dinaikkan — untuk cerahkan keseluruhan treble, laras di tab Laras. Gunakan Isi Dip hanya untuk lekuk setempat yang jelas kosong pada muzik.';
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
