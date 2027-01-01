import { expect, it } from 'vitest';
import { irlsWeights } from '../measurementSearch.ts';
import { createLogGrid } from '../grid.ts';
import { prepareAutoEQ, refineMeasured } from '../autoeq.ts';
import { getDefaultTargetForRig } from '../targets/registry.ts';
import { referenceDb } from '../reference.ts';

it('emphasizes coherent residuals over isolated spikes without reviving masked bins', () => {
  const hz = createLogGrid(20, 20000, 48);
  const base = hz.map(f => f >= 10000 ? 0 : 1);
  const error = hz.map(f => f >= 200 && f <= 800 ? 1 : 0);
  error[40] = 1;
  error[100] = -24;
  const weights = irlsWeights(hz, error, base, 3);
  expect(weights[205]!).toBeGreaterThan(weights[40]!);
  expect(weights[100]!).toBeLessThan(0.3);
  expect(weights.at(-1)).toBe(0);
  expect(irlsWeights(hz, error.map(v => -v), base, 3)).toEqual(weights);
  expect(irlsWeights(hz, new Float64Array(hz.length), base, 3)).toEqual(base);
  expect(irlsWeights(hz, error.map((v,i) => base[i] ? v : 99), base, 3)).toEqual(weights);
});


it('polishes a quantized fit without changing the input or the coverage mask', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const seed = [{type: 'PK' as const, fc: 500, q: 1, gain: -2, enabled: true, id: 'a'}];
  const target = referenceDb([{...seed[0]!, gain: -2.2}], t.freqs, 48000);
  const p = prepareAutoEQ(t, t)!;
  const weights = p.weights.slice();
  const result = refineMeasured(p, target, p.fitOptions, seed, []);
  expect(result[0]!.gain).toBe(-2.2);
  expect(seed[0]!.gain).toBe(-2);
  expect(p.weights).toEqual(weights);
});
