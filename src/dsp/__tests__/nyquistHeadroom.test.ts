import { expect, it } from 'vitest';
import { biquadCoeffs, computeFilterChainAutoPreamp } from '../biquad.ts';
import { createLogGrid } from '../grid.ts';
import type { PEQFilter } from '../../types/index.ts';

// Evaluate H(e^jw) directly, independently of the half-angle evaluator and search grid.
function scanPeak(filter: PEQFilter, rate: number): number {
  const { b0, b1, b2, a0, a1, a2 } = biquadCoeffs(filter, rate);
  const power = (x: number, y: number, z: number, w: number) =>
    (x + y * Math.cos(w) + z * Math.cos(2 * w)) ** 2 +
    (y * Math.sin(w) + z * Math.sin(2 * w)) ** 2;
  let max = -Infinity;
  for (let i = 0; i <= 50000; i++) {
    const w = Math.PI * i / 50000;
    max = Math.max(max, 10 * Math.log10(power(b0, b1, b2, w) / power(a0, a1, a2, w)));
  }
  return max;
}

it.each([32000, 44100, 48000, 96000])('allows 0.5 dB headroom at the realized peak (%i Hz)', (rate) => {
  const peak: PEQFilter = { id: 'peak', type: 'PK', fc: 20000, gain: 8, q: 8, enabled: true };
  const preamp = computeFilterChainAutoPreamp([peak], Float64Array.of(20, 1000, 12000, 15000), rate);
  const max = scanPeak(peak, rate);
  expect(max).toBeCloseTo(8, 3);
  expect(max + preamp).toBeLessThanOrEqual(-0.499);
  expect(preamp).toBeGreaterThanOrEqual(-8.6);
});

it.each([[15836, -10], [20000, 12]])('contains the 32 kHz Q10 low shelf at %i Hz / %i dB', (fc, gain) => {
  const rate = 32000;
  const shelf: PEQFilter = { id: 'shelf', type: 'LSC', fc, gain, q: 10, enabled: true };
  const preamp = computeFilterChainAutoPreamp([shelf], createLogGrid(), rate);
  const postPreamp = scanPeak(shelf, rate) + preamp;
  expect(postPreamp).toBeLessThanOrEqual(-0.499);
  expect(postPreamp).toBeGreaterThanOrEqual(-0.601);
});
