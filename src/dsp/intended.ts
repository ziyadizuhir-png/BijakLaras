import type { FRCurve, LayerAState, LayerBFilter } from '../types/index.ts';
import { prepareAutoEQ } from './autoeq.ts';
import { cascadeMagnitudeDb } from './biquad.ts';
import { computeLayerAResponse } from './layerA.ts';

export interface JointSource {
  raw: FRCurve;
  target: FRCurve;
}

/** Desired EQ in dB, before preamp. Align and restrain the device correction only.
 * The starting target already includes any inherited My Sound resonance. */
export function buildIntendedTarget({ raw, target }: JointSource, layerA: LayerAState,
  local: readonly LayerBFilter[], sampleRate: number) {
  if (!raw.rigType || raw.rigType !== target.rigType || !Number.isFinite(sampleRate) ||
      sampleRate <= 2 * raw.freqs[raw.freqs.length - 1]!) return null;
  const prepared = prepareAutoEQ(raw, target, { sampleRate });
  if (!prepared) return null;
  const { freqs, desiredError, weights, covMinHz, covMaxHz } = prepared;
  if (freqs.filter(f => f >= Math.max(200, covMinHz) && f <= Math.min(3000, covMaxHz)).length < 3) {
    return null;
  }
  // Blend the uncertain part of the correction towards zero. The manual
  // controls remain audible across their full bandwidth, including above 10 kHz.
  const correction = desiredError.map((v, i) => v * weights[i]!);
  const taste = computeLayerAResponse(layerA, freqs, sampleRate);
  const peakDip = cascadeMagnitudeDb(local, freqs, sampleRate);
  const tonal = correction.map((v,i) => v + taste[i]!);
  const total = tonal.map((v,i) => v + peakDip[i]!);
  return { correction, taste, peakDip, tonal, total, prepared };
}
