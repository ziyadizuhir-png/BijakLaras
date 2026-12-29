/**
 * Base Target builder & anti-double-tilt resolver:
 *   - For `targetKind === 'raw_df'`: applies default DF modifier (-1.0 dB/oct tilt, +2.0 dB bass shelf at 105 Hz Q 0.707)
 *     and re-normalizes to 1,000 Hz = 0 dB.
 *   - For `targetKind === 'final_base_target'` (including bundled IEF Preference 2025 targets):
 *     uses the normalized curve directly WITHOUT re-applying tilt or bass shelf modifiers
 *     (preventing double-tilt / double-bass).
 *
 * Pure TypeScript — zero DOM, React, or Web Audio dependencies.
 */

import type {
  FRCurve,
  RigType,
  TargetKind,
  TargetModifier,
  TargetReference,
} from '../../types/index.ts';
import { biquadMagnitudeDb, DEFAULT_SAMPLE_RATE } from '../biquad.ts';
import { DEFAULT_REF_HZ, normalizeAtFrequency } from '../grid.ts';
import { parseFRText } from '../parser.ts';

export const DEFAULT_DF_MODIFIER: TargetModifier = {
  tiltDbPerOct: -1.0,
  bassShelfDb: 2.0,
  bassShelfFc: 105,
  bassShelfQ: 0.707,
};

/**
 * Builds a Base Target from a raw Diffuse Field (DF) curve:
 *   Tilt(f)      = modifier.tiltDbPerOct * log2(f / 1000)
 *   BassShelf(f) = RBJ LSC(Fc = modifier.bassShelfFc, Q = modifier.bassShelfQ, Gain = modifier.bassShelfDb)
 *   BaseTarget   = normalizeAt1kHz(referenceDF + Tilt + BassShelf)
 */
export function buildBaseTarget(
  referenceDF: FRCurve,
  modifier: TargetModifier = DEFAULT_DF_MODIFIER,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): FRCurve {
  const { freqs, spl } = referenceDF;
  const n = freqs.length;

  const bassShelfResp = biquadMagnitudeDb(
    {
      type: 'LSC',
      fc: modifier.bassShelfFc,
      gain: modifier.bassShelfDb,
      q: modifier.bassShelfQ,
    },
    freqs,
    sampleRate,
  );

  const combined = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = freqs[i] ?? DEFAULT_REF_HZ;
    const tiltDb = modifier.tiltDbPerOct * Math.log2(f / DEFAULT_REF_HZ);
    combined[i] = (spl[i] ?? 0) + tiltDb + (bassShelfResp[i] ?? 0);
  }

  const normalized = normalizeAtFrequency(freqs, combined, DEFAULT_REF_HZ);

  const result: FRCurve = {
    freqs: new Float64Array(freqs),
    spl: normalized,
    ppo: 48,
    normalizedAtHz: 1000,
    extrapolatedLow: referenceDF.extrapolatedLow,
    extrapolatedHigh: referenceDF.extrapolatedHigh,
  };

  if (referenceDF.rigType !== undefined) {
    result.rigType = referenceDF.rigType;
  }
  if (referenceDF.sourceName !== undefined) {
    result.sourceName = referenceDF.sourceName;
  }
  if (referenceDF.minMeasuredHz !== undefined) {
    result.minMeasuredHz = referenceDF.minMeasuredHz;
  }
  if (referenceDF.maxMeasuredHz !== undefined) {
    result.maxMeasuredHz = referenceDF.maxMeasuredHz;
  }

  return result;
}

/**
 * Resolves a TargetReference into the final BaseTarget curve while enforcing
 * anti-double-tilt / anti-double-bass discipline:
 *   - `final_base_target`: returned directly (normalized to 1 kHz = 0 dB) with NO modifier applied.
 *   - `raw_df`: applies `buildBaseTarget(reference.curve, modifier, sampleRate)`.
 */
export function resolveBaseTarget(
  reference: TargetReference,
  modifier: TargetModifier = DEFAULT_DF_MODIFIER,
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): FRCurve {
  if (reference.targetKind === 'final_base_target') {
    const normalized = normalizeAtFrequency(
      reference.curve.freqs,
      reference.curve.spl,
      DEFAULT_REF_HZ,
    );
    const result: FRCurve = {
      freqs: new Float64Array(reference.curve.freqs),
      spl: normalized,
      ppo: 48,
      normalizedAtHz: 1000,
      extrapolatedLow: reference.curve.extrapolatedLow,
      extrapolatedHigh: reference.curve.extrapolatedHigh,
    };
    if (reference.curve.rigType !== undefined) {
      result.rigType = reference.curve.rigType;
    }
    if (reference.curve.sourceName !== undefined) {
      result.sourceName = reference.curve.sourceName;
    }
    if (reference.curve.minMeasuredHz !== undefined) {
      result.minMeasuredHz = reference.curve.minMeasuredHz;
    }
    if (reference.curve.maxMeasuredHz !== undefined) {
      result.maxMeasuredHz = reference.curve.maxMeasuredHz;
    }
    return result;
  }

  return buildBaseTarget(reference.curve, modifier, sampleRate);
}

/**
 * Parses a user-supplied Diffuse Field or final Base Target (.txt / .csv) file
 * into a verified TargetReference.
 */
export function parseCustomDFTarget(
  text: string,
  rigType: RigType,
  name: string,
  targetKind: TargetKind = 'raw_df',
): TargetReference {
  const trimmedName = name.trim() || `Sasaran (${rigType})`;
  const curve = parseFRText(text, { rigType, sourceName: trimmedName });
  const slug = trimmedName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return {
    id: `custom-${rigType.toLowerCase()}-${slug || 'target'}`,
    name: trimmedName,
    rigType,
    curve,
    isPlaceholder: false,
    source: 'custom_import',
    targetKind,
  };
}
