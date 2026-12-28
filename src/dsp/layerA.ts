/**
 * Layer A: 4 Fixed Macro Taste Controls (NO 7-band or 10-band mode).
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 *
 * Controls:
 *  - bass  : LSC, Fc = 105 Hz,  Q = 0.707, range -4.0 to +6.0 dB
 *  - tilt  : Dual-shelf pair: LSC (400 Hz, Q = 0.5, -x) + HSC (2500 Hz, Q = 0.5, +x), x in [-3.0, +3.0] dB
 *  - vocal : PK,  Fc = 2500 Hz, Q = 1.0,   range -3.5 to +3.5 dB
 *  - air   : HSC, Fc = 10000 Hz, Q = 0.707, range -4.5 to +4.5 dB
 */

import type { LayerAState, PEQFilter } from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';

export const LAYER_A_BOUNDS = {
  bass: { min: -4.0, max: 6.0, fc: 105, q: 0.707 },
  tilt: { min: -3.0, max: 3.0, lowFc: 400, highFc: 2500, q: 0.5 },
  vocal: { min: -3.5, max: 3.5, fc: 2500, q: 1.0 },
  air: { min: -4.5, max: 4.5, fc: 10000, q: 0.707 },
} as const;

export const DEFAULT_LAYER_A: LayerAState = {
  bass: 0,
  tilt: 0,
  vocal: 0,
  air: 0,
};

export const DEFAULT_LAYER_A_DETENT = 0.15;
export const DEFAULT_STALE_THRESHOLD_DB = 1.0;

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(Math.max(value, min), max);
  return Object.is(clamped, -0) || clamped === 0 ? 0 : clamped;
}

/**
 * Clamps all 4 Layer A macro controls to their fixed psychoacoustic bounds.
 */
export function clampLayerA(state: LayerAState): LayerAState {
  return {
    bass: clampValue(state.bass, LAYER_A_BOUNDS.bass.min, LAYER_A_BOUNDS.bass.max),
    tilt: clampValue(state.tilt, LAYER_A_BOUNDS.tilt.min, LAYER_A_BOUNDS.tilt.max),
    vocal: clampValue(state.vocal, LAYER_A_BOUNDS.vocal.min, LAYER_A_BOUNDS.vocal.max),
    air: clampValue(state.air, LAYER_A_BOUNDS.air.min, LAYER_A_BOUNDS.air.max),
  };
}

function quantizeStep(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Clamps and quantizes all 4 Layer A axes to clean 0.1 dB increments,
 * eliminating IEEE-754 floating-point artifacts and `-0`.
 */
export function quantizeLayerA(state: LayerAState): LayerAState {
  const clamped = clampLayerA(state);
  return {
    bass: quantizeStep(clamped.bass),
    tilt: quantizeStep(clamped.tilt),
    vocal: quantizeStep(clamped.vocal),
    air: quantizeStep(clamped.air),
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
 * Returns true if all 4 Layer A macro sliders are effectively 0 dB.
 */
export function isLayerAFlat(state: LayerAState): boolean {
  const s = clampLayerA(state);
  return (
    Math.abs(s.bass) < 1e-9 &&
    Math.abs(s.tilt) < 1e-9 &&
    Math.abs(s.vocal) < 1e-9 &&
    Math.abs(s.air) < 1e-9
  );
}

/**
 * Expands the 4 fixed Layer A controls into up to 5 RBJ biquad PEQ filters
 * (tilt expands into a balanced dual-shelf pair: LSC 400 Hz + HSC 2500 Hz).
 * Zero-gain bands are omitted unless `includeZero` is true.
 */
export function layerAToFilters(
  state: LayerAState,
  includeZero: boolean = false,
): PEQFilter[] {
  const s = clampLayerA(state);
  const filters: PEQFilter[] = [];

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

  if (includeZero || Math.abs(s.tilt) > 1e-9) {
    const negTilt = s.tilt === 0 ? 0 : -s.tilt;
    filters.push(
      {
        id: 'layerA-tilt-low',
        enabled: Math.abs(s.tilt) > 1e-9,
        type: 'LSC',
        fc: LAYER_A_BOUNDS.tilt.lowFc,
        gain: negTilt,
        q: LAYER_A_BOUNDS.tilt.q,
      },
      {
        id: 'layerA-tilt-high',
        enabled: Math.abs(s.tilt) > 1e-9,
        type: 'HSC',
        fc: LAYER_A_BOUNDS.tilt.highFc,
        gain: s.tilt,
        q: LAYER_A_BOUNDS.tilt.q,
      },
    );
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

  if (includeZero || Math.abs(s.air) > 1e-9) {
    filters.push({
      id: 'layerA-air',
      enabled: Math.abs(s.air) > 1e-9,
      type: 'HSC',
      fc: LAYER_A_BOUNDS.air.fc,
      gain: s.air,
      q: LAYER_A_BOUNDS.air.q,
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

  return (
    Math.abs(curr.bass - prev.bass) >= thresholdDb - eps ||
    Math.abs(curr.tilt - prev.tilt) >= thresholdDb - eps ||
    Math.abs(curr.vocal - prev.vocal) >= thresholdDb - eps ||
    Math.abs(curr.air - prev.air) >= thresholdDb - eps
  );
}
