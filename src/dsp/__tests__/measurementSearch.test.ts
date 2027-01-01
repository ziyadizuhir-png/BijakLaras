import { expect, it } from 'vitest';
import { irlsWeights, restartLayouts } from '../measurementSearch.ts';
import { createLogGrid } from '../grid.ts';
import { AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB, prepareAutoEQ, refineMeasured } from '../autoeq.ts';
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

it('moves a misplaced band to the remaining error without spending another slot', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const seed = [{type: 'PK' as const, fc: 700, q: 1, gain: -0.4, enabled: true, id: 'a'}];
  const target = referenceDb([{...seed[0]!, fc: 1800, gain: -2}], t.freqs, 48000);
  const raw = {...t, spl: t.spl.map((x,i) => x - target[i]!)};
  const p = prepareAutoEQ(raw, t, {maxFilters: 1})!;
  const result = refineMeasured(p, target, p.fitOptions, seed, []);
  expect(result).toHaveLength(1);
  expect(result[0]!.id).toBe('a');
  expect(Math.abs(result[0]!.fc - 1800)).toBeLessThan(100);
  expect(result[0]!.gain).toBeLessThan(-1.5);
});

it('retains a useful low gain band when the only large residual is outside coverage', () => {
  const t = getDefaultTargetForRig('IEC-711').curve;
  const seed = [{type:'PK' as const, fc: 500, q: 2, gain: -0.3, enabled: true, id:'useful'}];
  const target = referenceDb(seed, t.freqs, 48000).map((v,i) => t.freqs[i]! < 80 ? 8 : v);
  const p = prepareAutoEQ({...t, minMeasuredHz: 100}, t)!;
  expect(refineMeasured(p, target, p.fitOptions, seed, [])).toEqual(seed);
});

it('seeds distinct layouts only from significant measured residuals', () => {
  const hz = Float64Array.of(20, 100, 250, 1200, 4000, 12000);
  const weights = Float64Array.of(0, 1, 1, 1, 1, 0);
  const layouts = (...error: number[]) => restartLayouts(hz, Float64Array.of(...error), weights, 0.15);
  expect(layouts(12, 3, -2, 0, 1, 9)).toEqual([[1, 2], [1, 4]]);
  expect(layouts(12, 3, -2, -4, 1, 9)).toEqual([[3, 1]]);
  expect(layouts(12, 0, 0, 0.1, 1, 9)).toEqual([]);
});

it('escapes a clustered starting layout and recovers both peaks deterministically', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const seed = [450, 490].map((fc,i) =>
    ({type:'PK' as const, fc, q: 2, gain: -0.4, enabled: true, id: String(i)}));
  const desired = seed.map((f,i) => ({...f, fc: i ? 2100 : 150, gain: -2}));
  const target = referenceDb(desired, t.freqs, 48000);
  const raw = {...t, spl: t.spl.map((v,i) => v - target[i]!)};
  const p = prepareAutoEQ(raw, t, {maxFilters: 2})!;
  const run = () => refineMeasured(p, target, p.fitOptions, seed, []);
  const result = run();
  expect(result).toEqual(run());
  expect(result).toHaveLength(2);
  const atCentres = referenceDb(result, Float64Array.of(150, 2100), 48000);
  for (const gain of atCentres) expect(gain).toBeLessThan(-1.5);
});

it('keeps a feasible seed when the hardware Q floor exceeds the treble ceiling at a new Fc', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const p = prepareAutoEQ(t, t)!;
  const seed = [{type: 'PK' as const, fc: 5300, q: 2, gain: -1, enabled: true, id: 'a'}];
  const target = referenceDb([{...seed[0]!, fc: 5500}], t.freqs, 48000);
  const result = refineMeasured(p, target, {
    ...p.fitOptions,
    combinedResponseCap: {...p.fitOptions.combinedResponseCap!, referenceDb: new Float64Array(p.n)},
    boundsForFc: (fc, type) => {
      const b = p.boundsForFc(fc, type);
      return {...b, minQ: 2, maxQ: Math.max(2, b.maxQ)};
    },
  }, seed, []);
  expect(result).toHaveLength(1);
  const f = result[0]!;
  expect(f.q).toBeGreaterThanOrEqual(2);
  expect(f.q).toBeLessThanOrEqual(p.boundsForFc(f.fc, f.type).maxQ);
});

it('checks absolute correction at a deep null even when it coincides with the 1 kHz anchor', () => {
  const t = getDefaultTargetForRig('BK-5128').curve;
  const i = t.freqs.findIndex(h => h >= 1000);
  const raw = {...t, spl: t.spl.map((v,j) => i === j ? v - 10 : v)};
  const p = prepareAutoEQ(raw, t)!;
  const fc = Math.round(t.freqs[i]!);
  const seed = [{type: 'PK' as const, fc, q: 1, gain: 1.2, enabled: true, id: 'a'}];
  const target = referenceDb([{...seed[0]!, gain: 1.4}], t.freqs, 48000);
  const result = refineMeasured(p, target, {
    ...p.fitOptions,
    combinedResponseCap: {...p.fitOptions.combinedResponseCap!, referenceDb: new Float64Array(p.n)},
  }, seed, []);
  expect(result).toHaveLength(1);
  expect(referenceDb(result, t.freqs, 48000)[i]).toBeLessThanOrEqual(
    p.smoothError[i]! + AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB);
  const layer0 = refineMeasured(p, target, p.fitOptions, seed, []);
  expect(referenceDb(layer0, t.freqs, 48000)[i]).toBeLessThanOrEqual(
    p.smoothError[i]! + AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB);
});
