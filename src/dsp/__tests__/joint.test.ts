import { it, expect } from 'vitest';
import { buildIntendedTarget, cascadeMagnitudeDb, consolidatePEQ, createLayerBFilter,
  EXPORT_HARDWARE_PRESETS, getDefaultTargetForRig } from '../index.ts';

const target = getDefaultTargetForRig('BK-5128').curve;
const raw = { ...target, spl: target.spl.map((v,i) => v - 3 / (1 + (target.freqs[i]! / 120) ** 2)) };
const peak = createLayerBFilter('peak', 6217, 0, { gain: -3, q: 10 });
const input = { joint: {raw,target}, layerA: { bass: 1, vocal: 1, treble: 1 },
  layerBFilters: [peak], layer0Filters: [], freqs: raw.freqs, mode: 'full' as const };

it.each(Object.values(EXPORT_HARDWARE_PRESETS))('fits the original FR with protected Peak/Dip on $presetId', constraints => {
  const fit = consolidatePEQ({ ...input, constraints });
  expect(fit.allocationStrategy).toBe('joint');
  expect(fit.bandCount).toBeLessThanOrEqual(constraints.maxBands);
  expect(fit.filters.at(-1)).toMatchObject({ fc: 6217, gain: -3, q: Math.min(10,constraints.maxQ) });
  expect(fit.filters.every(f => constraints.allowShelves || f.type === 'PK')).toBe(true);
  const actual = cascadeMagnitudeDb(fit.filters, raw.freqs, 48000);
  const {total} = buildIntendedTarget(input.joint, input.layerA, [peak], 48000)!;
  expect(fit.maxErrorDb).toBeCloseTo(Math.max(...total.map((v,i)=>Math.abs(v-actual[i]!))), 8);
  expect(actual[0]).toBeGreaterThan(2);
  expect(Math.max(...actual)+fit.preampDb).toBeLessThanOrEqual(0);
});

it('isolates source curves in cache and keeps sweep-only independent', () => {
  const a = consolidatePEQ(input);
  const b = consolidatePEQ({ ...input, joint: {raw: target, target} });
  expect(a.filters).not.toEqual(b.filters);
  expect(consolidatePEQ({ ...input, mode:'sweepOnly' }).filters).toEqual(
    consolidatePEQ({ ...input, mode:'sweepOnly', joint:undefined }).filters);
  expect(consolidatePEQ({ ...input, constraints:{maxBands:1} }).tonalSlotsExhausted).toBe(true);
});

it('does not discard intentional high shelf gain or chase deep narrow nulls', () => {
  const hole = { ...target, spl: target.spl.map((v,i)=>v-(i===120 ? 25 : 0)) };
  const result = consolidatePEQ({ ...input, joint:{raw:hole,target}, layerBFilters:[],
    layerA:{bass:0,vocal:0,treble:5} });
  expect(result.allocationStrategy).toBe('joint');
  const actual = cascadeMagnitudeDb(result.filters, raw.freqs, 48000);
  expect(actual.at(-1)).toBeGreaterThan(4);
  expect(actual[120]).toBeLessThan(1);
});
