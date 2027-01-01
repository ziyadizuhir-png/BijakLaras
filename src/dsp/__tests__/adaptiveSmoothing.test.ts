import { expect, it } from 'vitest';
import { adaptiveOctaves, fitAutoEQ, prepareAutoEQ } from '../autoeq.ts';
import { getDefaultTargetForRig } from '../targets/registry.ts';
import { smoothLogGaussian } from '../grid.ts';

it('widens the Gaussian FWHM continuously from 1/12 to 1/3 octave on a log scale', () => {
  expect(adaptiveOctaves(20)).toBeCloseTo(1/12);
  expect(adaptiveOctaves(5000)).toBeCloseTo(1/12);
  expect(adaptiveOctaves(Math.sqrt(5000*10000))).toBeCloseTo(5/24);
  expect(adaptiveOctaves(10000)).toBeCloseTo(1/3);
  expect(adaptiveOctaves(18000)).toBeCloseTo(1/3);
  const t = getDefaultTargetForRig('BK-5128').curve;
  const spl = t.freqs.map((_,i) => i%7 === 0 ? 1 : 0);
  const smoothed = smoothLogGaussian(t.freqs, spl, adaptiveOctaves);
  for (const i of [45, 205, 390, 403, 425]) {
    const fixed = smoothLogGaussian(t.freqs,spl,adaptiveOctaves(t.freqs[i]!));
    expect(smoothed[i]).toBeCloseTo(fixed[i]!, 10);
  }
});

it('does not let an unmeasured flank or the exact 10 kHz bin contaminate correction', () => {
  const t = getDefaultTargetForRig('IEC-711').curve;
  const freqs = t.freqs.slice();
  const index = freqs.findIndex(h=>h>10000);
  freqs[index] = 10000;
  const target = {...t,freqs};
  const raw = {...target,minMeasuredHz:100,spl:t.spl.map((v,i) =>
    v + (freqs[i]! < 100 || freqs[i]! >= 10000 ? 30 : 0))};
  const p = prepareAutoEQ(raw,target)!;
  expect(p.weights[index]).toBe(0);
  expect(Math.max(...p.desiredError.map(Math.abs))).toBeLessThan(1e-8);
  expect(fitAutoEQ(raw,target)).toEqual([]);
});
