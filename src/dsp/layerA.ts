/**
 * Layer A: 3 Fixed Orthogonal Macro Taste Controls — Hibrid C (IEF Preference 2025 base).
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 *
 * Active Hibrid C Controls (`v2_3slider`):
 *  - bass   : LSC, Fc = 85 Hz,   Q = 0.707, range -6.0 to +5.0 dB
 *  - vocal  : PK,  Fc = 2000 Hz, Q = 0.8,   range -3.5 to +3.5 dB
 *  - treble : HSC, Fc = 4800 Hz, Q = 0.707, range -5.0 to +6.0 dB
 *
 * Backwards Compatibility (`v1_4slider`):
 *  - Historical confirmed sessions saved under the legacy v1.0.3 4-slider JM-1 model
 *    (`bass 105 Hz`, `tilt 400/2500 Hz`, `vocal 1800 Hz Q 0.9`, `air 10000 Hz`)
 *    preserve `schema: 'v1_4slider'` with `legacyTilt` & `legacyAir` for v1.0.3 curve
 *    reconstruction (note: earlier pre-v1.0.3 drafts at 2500/8000 Hz are approximated via v1.0.3 bounds).
 */

import type { LayerAState, PEQFilter } from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';

export const LAYER_A_BOUNDS = {
  bass: { min: -6.0, max: 5.0, fc: 85, q: 0.707 },
  vocal: { min: -3.5, max: 3.5, fc: 2000, q: 0.8 },
  treble: { min: -5.0, max: 6.0, fc: 4800, q: 0.707 },
} as const;

export const LEGACY_V1_LAYER_A_BOUNDS = {
  bass: { min: -4.0, max: 6.0, fc: 105, q: 0.707 },
  tilt: { min: -3.0, max: 3.0, lowFc: 400, highFc: 2500, q: 0.5 },
  vocal: { min: -3.5, max: 3.5, fc: 1800, q: 0.9 },
  air: { min: -4.5, max: 4.5, fc: 10000, q: 0.707 },
} as const;

export const DEFAULT_LAYER_A: LayerAState = {
  bass: 0,
  vocal: 0,
  treble: 0,
};

export const DEFAULT_LAYER_A_DETENT = 0.15;
export const DEFAULT_STALE_THRESHOLD_DB = 1.0;

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(Math.max(value, min), max);
  return Object.is(clamped, -0) || clamped === 0 ? 0 : clamped;
}

function quantizeStep(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Returns true if `state` represents a preserved legacy v1 4-slider session snapshot
 * (either explicitly tagged `schema: 'v1_4slider'` or raw unmigrated `{ bass, tilt, vocal, air }`).
 */
export function isLegacyV1LayerA(state: LayerAState): boolean {
  if (state.schema === 'v1_4slider') return true;
  const raw = state as unknown as Record<string, unknown>;
  return 'tilt' in raw && 'air' in raw && !('treble' in raw);
}

/**
 * Clamps Layer A macro controls to their psychoacoustic bounds.
 * Preserves legacy v1 bounds when `state` is a legacy v1 4-slider snapshot.
 */
export function clampLayerA(state: LayerAState): LayerAState {
  if (isLegacyV1LayerA(state)) {
    const raw = state as unknown as Record<string, unknown>;
    const rawTilt =
      state.legacyTilt ?? (typeof raw.tilt === 'number' ? raw.tilt : 0);
    const rawAir =
      state.legacyAir ?? (typeof raw.air === 'number' ? raw.air : 0);
    return {
      bass: clampValue(state.bass, LEGACY_V1_LAYER_A_BOUNDS.bass.min, LEGACY_V1_LAYER_A_BOUNDS.bass.max),
      vocal: clampValue(state.vocal, LEGACY_V1_LAYER_A_BOUNDS.vocal.min, LEGACY_V1_LAYER_A_BOUNDS.vocal.max),
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: clampValue(
        rawTilt,
        LEGACY_V1_LAYER_A_BOUNDS.tilt.min,
        LEGACY_V1_LAYER_A_BOUNDS.tilt.max,
      ),
      legacyAir: clampValue(
        rawAir,
        LEGACY_V1_LAYER_A_BOUNDS.air.min,
        LEGACY_V1_LAYER_A_BOUNDS.air.max,
      ),
    };
  }

  return {
    bass: clampValue(state.bass, LAYER_A_BOUNDS.bass.min, LAYER_A_BOUNDS.bass.max),
    vocal: clampValue(state.vocal, LAYER_A_BOUNDS.vocal.min, LAYER_A_BOUNDS.vocal.max),
    treble: clampValue(state.treble, LAYER_A_BOUNDS.treble.min, LAYER_A_BOUNDS.treble.max),
  };
}

/**
 * Clamps and quantizes Layer A axes to clean 0.1 dB increments,
 * eliminating IEEE-754 floating-point artifacts and `-0`.
 */
export function quantizeLayerA(state: LayerAState): LayerAState {
  const clamped = clampLayerA(state);
  if (isLegacyV1LayerA(clamped)) {
    return {
      bass: quantizeStep(clamped.bass),
      vocal: quantizeStep(clamped.vocal),
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: quantizeStep(clamped.legacyTilt ?? 0),
      legacyAir: quantizeStep(clamped.legacyAir ?? 0),
    };
  }
  return {
    bass: quantizeStep(clamped.bass),
    vocal: quantizeStep(clamped.vocal),
    treble: quantizeStep(clamped.treble),
  };
}

/**
 * Applies a subtle snap-to-zero detent around 0 dB.
 */
export function snapLayerADetent(
  value: number,
  deadzone: number = DEFAULT_LAYER_A_DETENT,
): number {
  if (!Number.isFinite(value)) return 0;
  if (Math.abs(value) < deadzone) return 0;
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Returns the maximum absolute dB adjustment across all Layer A axes.
 */
export function getMaxAbsLayerADelta(state: LayerAState): number {
  const s = clampLayerA(state);
  if (isLegacyV1LayerA(s)) {
    return Math.max(
      Math.abs(s.bass),
      Math.abs(s.legacyTilt ?? 0),
      Math.abs(s.vocal),
      Math.abs(s.legacyAir ?? 0),
    );
  }
  return Math.max(Math.abs(s.bass), Math.abs(s.vocal), Math.abs(s.treble));
}

/**
 * Returns true if all Layer A macro sliders are effectively 0 dB.
 */
export function isLayerAFlat(state: LayerAState): boolean {
  return getMaxAbsLayerADelta(state) < 1e-9;
}

/**
 * Expands Layer A controls into RBJ biquad PEQ filters:
 *  - Active Hibrid C (`v2_3slider`): up to 3 orthogonal filters (`bass` LSC 85 Hz, `vocal` PK 2000 Hz, `treble` HSC 4800 Hz).
 *  - Historical `v1_4slider` sessions: exact legacy 5-filter expansion for bit-exact historical curves.
 * Zero-gain bands are omitted unless `includeZero` is true.
 */
export function layerAToFilters(
  state: LayerAState,
  includeZero: boolean = false,
): PEQFilter[] {
  const s = clampLayerA(state);
  const filters: PEQFilter[] = [];

  if (isLegacyV1LayerA(s)) {
    const tilt = s.legacyTilt ?? 0;
    const air = s.legacyAir ?? 0;

    if (includeZero || Math.abs(s.bass) > 1e-9) {
      filters.push({
        id: 'layerA-bass',
        enabled: Math.abs(s.bass) > 1e-9,
        type: 'LSC',
        fc: LEGACY_V1_LAYER_A_BOUNDS.bass.fc,
        gain: s.bass,
        q: LEGACY_V1_LAYER_A_BOUNDS.bass.q,
      });
    }

    if (includeZero || Math.abs(tilt) > 1e-9) {
      const negTilt = tilt === 0 ? 0 : -tilt;
      filters.push(
        {
          id: 'layerA-tilt-low',
          enabled: Math.abs(tilt) > 1e-9,
          type: 'LSC',
          fc: LEGACY_V1_LAYER_A_BOUNDS.tilt.lowFc,
          gain: negTilt,
          q: LEGACY_V1_LAYER_A_BOUNDS.tilt.q,
        },
        {
          id: 'layerA-tilt-high',
          enabled: Math.abs(tilt) > 1e-9,
          type: 'HSC',
          fc: LEGACY_V1_LAYER_A_BOUNDS.tilt.highFc,
          gain: tilt,
          q: LEGACY_V1_LAYER_A_BOUNDS.tilt.q,
        },
      );
    }

    if (includeZero || Math.abs(s.vocal) > 1e-9) {
      filters.push({
        id: 'layerA-vocal',
        enabled: Math.abs(s.vocal) > 1e-9,
        type: 'PK',
        fc: LEGACY_V1_LAYER_A_BOUNDS.vocal.fc,
        gain: s.vocal,
        q: LEGACY_V1_LAYER_A_BOUNDS.vocal.q,
      });
    }

    if (includeZero || Math.abs(air) > 1e-9) {
      filters.push({
        id: 'layerA-air',
        enabled: Math.abs(air) > 1e-9,
        type: 'HSC',
        fc: LEGACY_V1_LAYER_A_BOUNDS.air.fc,
        gain: air,
        q: LEGACY_V1_LAYER_A_BOUNDS.air.q,
      });
    }

    return filters;
  }

  if (includeZero || Math.abs(s.bass) > 1e-9) {
    filters.push({
      id: 'layerA-bass',
      enabled: Math.abs(s.bass) > 1e-9,
      type: 'LSC',
      fc: LAYER_A_BOUNDS.bass.fc,
      gain: s.bass,
      q: LAYER_A_BOUNDS.bass.q,
    });
  }

  if (includeZero || Math.abs(s.vocal) > 1e-9) {
    filters.push({
      id: 'layerA-vocal',
      enabled: Math.abs(s.vocal) > 1e-9,
      type: 'PK',
      fc: LAYER_A_BOUNDS.vocal.fc,
      gain: s.vocal,
      q: LAYER_A_BOUNDS.vocal.q,
    });
  }

  if (includeZero || Math.abs(s.treble) > 1e-9) {
    filters.push({
      id: 'layerA-treble',
      enabled: Math.abs(s.treble) > 1e-9,
      type: 'HSC',
      fc: LAYER_A_BOUNDS.treble.fc,
      gain: s.treble,
      q: LAYER_A_BOUNDS.treble.q,
    });
  }

  return filters;
}

/**
 * Evaluates the combined Layer A magnitude response (dB) on the provided frequency grid.
 */
export function computeLayerAResponse(
  state: LayerAState,
  freqs: Float64Array,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): Float64Array {
  return cascadeMagnitudeDb(layerAToFilters(state), freqs, sampleRate);
}

/**
 * Checks whether Layer B Peak & Dip filters should be flagged for a quick re-check
 * because any Layer A control has changed by >= thresholdDb (default 1.0 dB)
 * since `snapshot` (`tunedAtLayerA`) was recorded.
 */
export function isLayerBStale(
  snapshot: LayerAState | undefined,
  current: LayerAState,
  thresholdDb: number = DEFAULT_STALE_THRESHOLD_DB,
): boolean {
  if (!snapshot) {
    return false;
  }

  const prev = clampLayerA(snapshot);
  const curr = clampLayerA(current);
  const eps = 1e-9;

  if (isLegacyV1LayerA(prev) !== isLegacyV1LayerA(curr)) {
    return true;
  }

  if (isLegacyV1LayerA(prev) && isLegacyV1LayerA(curr)) {
    return (
      Math.abs(curr.bass - prev.bass) >= thresholdDb - eps ||
      Math.abs((curr.legacyTilt ?? 0) - (prev.legacyTilt ?? 0)) >= thresholdDb - eps ||
      Math.abs(curr.vocal - prev.vocal) >= thresholdDb - eps ||
      Math.abs((curr.legacyAir ?? 0) - (prev.legacyAir ?? 0)) >= thresholdDb - eps
    );
  }

  return (
    Math.abs(curr.bass - prev.bass) >= thresholdDb - eps ||
    Math.abs(curr.vocal - prev.vocal) >= thresholdDb - eps ||
    Math.abs(curr.treble - prev.treble) >= thresholdDb - eps
  );
}
