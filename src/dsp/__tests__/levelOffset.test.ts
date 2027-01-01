import { expect, it } from 'vitest';
import { weightedFitLoss } from '../autoeq.ts';
import { consolidatePEQ, getDefaultTargetForRig, buildIntendedTarget } from '../index.ts';

it('re-estimates the weighted common level per candidate and never discounts unmeasured bins', () => {
  const target = Float64Array.of(1, 3, 4);
  const response = new Float64Array(3);
  const w = Float64Array.of(1, 3, 1), coverage = Float64Array.of(1, 1, 0);
  expect(weightedFitLoss(target, response, w, false)).toBe(44);
  // Common error 2.5 dB, weighted variance 3, unmeasured error 16.
  const first = weightedFitLoss(target, response, w, false, coverage);
  expect(first).toBeGreaterThan(19);
  expect(first).toBeLessThan(44);
  response.set([4,2,0]);
  expect(weightedFitLoss(target, response, w, false, coverage)).toBe(28);
  expect(weightedFitLoss(target, response, w, false, new Float64Array(3))).toBe(28);
  expect(target).toEqual(Float64Array.of(1,3,4));
});

it('does not add a level offset to the target, preamp or saved filters', () => {
  const target = getDefaultTargetForRig('IEC-711').curve;
  const layerA = {bass:2,vocal:-1,treble:3};
  const fit = (level:number) => {
    const raw = {...target,spl:target.spl.map(v => v + level)};
    const joint = {raw,target};
    const intent = buildIntendedTarget(joint, layerA, [], 48000)!;
    expect(Math.max(...intent.correction.map(Math.abs))).toBeLessThan(1e-9);
    return consolidatePEQ({joint,layerA,layerBFilters:[],layer0Filters:[],freqs:target.freqs,mode:'full'});
  };
  const a = fit(0), b = fit(6);
  expect(a.allocationStrategy).toBe('joint');
  expect(b.filters).toEqual(a.filters);
  expect(b.preampDb).toBe(a.preampDb);
  expect(b.rmseDb).toBeLessThan(0.15);
});
