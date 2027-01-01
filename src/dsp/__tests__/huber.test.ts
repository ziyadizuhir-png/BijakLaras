import { expect, it } from 'vitest';
import { huberLossDb } from '../autoeq.ts';
import { cascadeMagnitudeDb, consolidatePEQ, DEFAULT_LAYER_A, fitAutoEQ, getDefaultTargetForRig } from '../index.ts';

it('retains squared dB cost through 3 dB and has a continuous, bounded slope beyond it', () => {
  for (const sign of [-1, 1]) {
    for (const x of [0, 0.5, 2, 3]) expect(huberLossDb(sign * x)).toBe(x * x);
    for (const x of [3, 4, 10, 100]) {
      expect(huberLossDb(sign * (x + 1)) - huberLossDb(sign * x)).toBe(6);
    }
  }
});

it('avoids a broad cut for a narrow 12 dB measurement artifact in AutoEQ and Joint Fit', () => {
  const target = getDefaultTargetForRig('BK-5128').curve;
  const raw = { ...target, spl: target.spl.map((v,i) => v + (i >= 245 && i < 252 ? 12 : 0)) };
  const layer0Filters = fitAutoEQ(raw, target);
  const joint = consolidatePEQ({ joint: {raw, target}, layerA: DEFAULT_LAYER_A, layer0Filters,
    layerBFilters: [], freqs: target.freqs, mode: 'full' });
  expect(joint.allocationStrategy).toBe('joint');
  for (const filters of [layer0Filters, joint.filters]) {
    const db = cascadeMagnitudeDb(filters, target.freqs, 48000);
    expect(Math.abs(db[240]!)).toBeLessThan(1);
  }
});

it.each([44100, 48000, 96000])('keeps a real bass correction alongside isolated peaks and nulls at %i Hz', sampleRate => {
  const target = getDefaultTargetForRig('IEC-711').curve;
  for (const spike of [-24, 24]) {
    const raw = { ...target, spl: target.spl.map((v,i) =>
      v + 5 / (1 + (target.freqs[i]! / 120) ** 2) + (i >= 245 && i < 252 ? spike : 0)) };
    const layer0Filters = fitAutoEQ(raw, target, {sampleRate});
    const fit = consolidatePEQ({ joint: {raw, target}, layerA: DEFAULT_LAYER_A, layer0Filters,
      layerBFilters: [], freqs: target.freqs, mode: 'full', sampleRate });
    expect(fit.allocationStrategy).toBe('joint');
    for (const filters of [layer0Filters, fit.filters]) {
      const db = cascadeMagnitudeDb(filters, target.freqs, sampleRate);
      expect(db[0]).toBeLessThan(-4);
      expect(Math.abs(db[248]!)).toBeLessThan(1);
    }
  }
});
