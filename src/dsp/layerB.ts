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
import { clampLayerA, DEFAULT_STALE_THRESHOLD_DB, isLayerBStale } from './layerA.ts';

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
    clamped.tunedAtLayerA = clampLayerA(filter.tunedAtLayerA);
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
    created.tunedAtLayerA = clampLayerA(overrides.tunedAtLayerA);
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
