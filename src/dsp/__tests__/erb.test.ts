import { expect, it } from 'vitest';
import { erbFit } from '../erb.ts';
import { consolidatePEQ, DEFAULT_LAYER_A, getDefaultTargetForRig } from '../index.ts';

it('weights occupied ERB bands equally and retains the sign of the worst band', () => {
  const hz = Float64Array.of(100, 101, 102, 1000);
  const result = erbFit(hz, Float64Array.of(2, 1, 0, -3), new Float64Array(4));
  expect(result).toEqual({rmseDb: Math.sqrt(5), lowHz: 1000, highHz: 1000, worstDb: -3});
  expect(erbFit(hz, Float64Array.of(2, 0, -2, 0), new Float64Array(4)).rmseDb).toBe(0);
  expect(() => erbFit(hz, hz, new Float64Array(1))).toThrow();
  expect(() => erbFit(hz, hz, hz.map(() => NaN))).toThrow();
});

it('uses the final fit target and keeps the diagnostics isolated from cache consumers', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const input = {layerA: DEFAULT_LAYER_A, layerBFilters: [], layer0Filters: [],
    mode: 'full' as const, freqs: t.freqs, joint: {raw:t, target:t}};
  const fit = consolidatePEQ(input);
  expect(fit.rmseDb).toBe(0);
  expect(fit.erb!.rmseDb).toBe(0);
  fit.erb!.rmseDb = 99;
  expect(consolidatePEQ(input).erb!.rmseDb).toBe(0);
});
