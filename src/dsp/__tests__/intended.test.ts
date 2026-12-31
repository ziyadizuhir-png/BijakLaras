import { expect, it } from 'vitest';
import { buildIntendedTarget, cascadeMagnitudeDb, computeLayerAResponse, createLayerBFilter,
  getDefaultTargetForRig } from '../index.ts';

const target = getDefaultTargetForRig('BK-5128').curve;
const layerA = { bass: 2, vocal: -1, treble: 4 };
const peak = createLayerBFilter('peak', 6217, 0, { gain: -3, q: 10 });
const rate = 48000;

it('aligns only the device error, retaining manual air and one active peak', () => {
  const raw = { ...target, spl: target.spl.map(v => v + 5) };
  const result = buildIntendedTarget({ raw, target }, layerA, [peak, { ...peak, enabled: false }], rate)!;
  const a = computeLayerAResponse(layerA, target.freqs, rate);
  const b = cascadeMagnitudeDb([peak], target.freqs, rate);
  expect(Math.max(...result.correction.map(Math.abs))).toBeLessThan(1e-9);
  expect(result.total.at(-1)).toBeGreaterThan(3);
  result.total.forEach((v,i) => expect(v).toBeCloseTo(a[i]! + b[i]!, 8));
});

it('masks unmeasured and upper air errors and rejects mismatched rigs', () => {
  const raw = { ...target, minMeasuredHz: 100, maxMeasuredHz: 9000,
    spl: target.spl.map((v,i) => v + (target.freqs[i]! < 100 || target.freqs[i]! > 9000 ? 30 : 0)) };
  const result = buildIntendedTarget({ raw, target }, layerA, [], rate)!;
  expect(Math.max(...result.correction.map(Math.abs))).toBeLessThan(1e-9);
  expect(buildIntendedTarget({ raw, target: { ...target, rigType: 'IEC-711' } }, layerA, [], rate)).toBeNull();
  expect(buildIntendedTarget({ raw: { ...raw, minMeasuredHz: 4000 }, target }, layerA, [], rate)).toBeNull();
});
