/**
 * Base Target builder: JM-1 (-1.0 dB/oct tilt, +2.0 dB bass shelf at 105 Hz Q 0.707)
 * and custom Diffuse Field (DF) .txt target importer.
 * Pure TypeScript — zero DOM, React, or Web Audio dependencies.
 */

import type { FRCurve, RigType, TargetModifier, TargetReference } from '../../types/index.ts';
import { biquadMagnitudeDb, DEFAULT_SAMPLE_RATE } from '../biquad.ts';
import { DEFAULT_REF_HZ, normalizeAtFrequency } from '../grid.ts';
import { parseFRText } from '../parser.ts';

export const DEFAULT_JM1_MODIFIER: TargetModifier = {
  tiltDbPerOct: -1.0,
  bassShelfDb: 2.0,
  bassShelfFc: 105,
  bassShelfQ: 0.707,
};

/**
 * Builds the Base Neutral Target from a reference Diffuse Field (DF) curve:
 *   Tilt(f)      = modifier.tiltDbPerOct * log2(f / 1000)
 *   BassShelf(f) = RBJ LSC(Fc = modifier.bassShelfFc, Q = modifier.bassShelfQ, Gain = modifier.bassShelfDb)
 *   BaseTarget   = normalizeAt1kHz(referenceDF + Tilt + BassShelf)
 */
export function buildBaseTarget(
  referenceDF: FRCurve,
  modifier: TargetModifier = DEFAULT_JM1_MODIFIER,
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

  return result;
}

/**
 * Parses a user-supplied Diffuse Field (.txt / .csv) file into a verified TargetReference.
 */
export function parseCustomDFTarget(
  text: string,
  rigType: RigType,
  name: string,
): TargetReference {
  const trimmedName = name.trim() || `Sasaran DF (${rigType})`;
  const curve = parseFRText(text, { rigType, sourceName: trimmedName });
  const slug = trimmedName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return {
    id: `custom-${rigType.toLowerCase()}-${slug || 'df'}`,
    name: trimmedName,
    rigType,
    curve,
    isPlaceholder: false,
    source: 'custom_import',
  };
}
