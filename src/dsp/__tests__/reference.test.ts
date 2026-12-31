import { expect, it } from 'vitest';
import { benchmarkFilters } from '../accuracy.ts';
import { referenceDb } from '../reference.ts';

it('matches known notch, shelf midpoint and peaking gain independently', () => {
  const hz = Float64Array.of(100);
  expect(referenceDb(benchmarkFilters(), hz, 48000)[0]).toBeCloseTo(-5.951918, 5);
  for (const type of ['LSC','HSC','PK'] as const) {
    const f = {...benchmarkFilters()[0]!, type, gain: -8, q: 8};
    expect(referenceDb([f], hz, 48000)[0]).toBeCloseTo(type === 'PK' ? -8 : -4, 9);
    expect(referenceDb([{...f, enabled:false}], hz, 48000)[0]).toBe(0);
  }
});
it('rejects Nyquist and invalid Q', () => {
  expect(() => referenceDb([], Float64Array.of(16000), 32000)).toThrow();
  expect(() => referenceDb([{...benchmarkFilters()[0]!,q:0}],Float64Array.of(20),48000)).toThrow();
});
