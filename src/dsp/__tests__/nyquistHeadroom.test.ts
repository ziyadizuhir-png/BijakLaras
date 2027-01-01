import { expect, it } from 'vitest';
import { biquadCoeffs, computeFilterChainAutoPreamp } from '../biquad.ts';
import type { PEQFilter } from '../../types/index.ts';

it.each([32000, 44100, 48000, 96000])('allows 0.5 dB headroom at the realized peak (%i Hz)', (rate) => {
  const peak: PEQFilter = { id: 'peak', type: 'PK', fc: 20000, gain: 8, q: 8, enabled: true };
  const preamp = computeFilterChainAutoPreamp([peak], Float64Array.of(20, 1000, 12000, 15000), rate);
  const { b0, b1, b2, a0, a1, a2 } = biquadCoeffs(peak, rate);
  const power = (x: number, y: number, z: number, w: number) =>
    (x + y * Math.cos(w) + z * Math.cos(2 * w)) ** 2 +
    (y * Math.sin(w) + z * Math.sin(2 * w)) ** 2;
  let max = -Infinity;
  for (let i = 0; i <= 50000; i++) {
    const w = Math.PI * i / 50000;
    max = Math.max(max, 10 * Math.log10(power(b0, b1, b2, w) / power(a0, a1, a2, w)));
  }
  expect(max).toBeCloseTo(8, 3);
  expect(max + preamp).toBeLessThanOrEqual(-0.499);
  expect(preamp).toBeGreaterThanOrEqual(-8.6);
});
