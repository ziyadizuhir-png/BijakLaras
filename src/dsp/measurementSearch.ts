import type { PEQFilter } from '../types/index.ts';
import { roundTo1Decimal } from './grid.ts';

// Signed means at 1 and 1/4 octave reward coherent errors. Clip the influence
// of an isolated bad sample before it reaches either neighbourhood.
export function irlsWeights(hz: Float64Array, residual: Float64Array, base: Float64Array, delta: number) {
  const n = hz.length;
  const weights = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const magnitude = Math.abs(residual[i]!);
    weights[i] = base[i]! * (magnitude > delta ? delta / magnitude : 1);
  }
  // Sliding windows use Hz ratios, independent of grid density. Start every
  // round from the original mask so emphasis never compounds between passes.
  for (const width of [1, 0.25]) {
    const ratio = 2 ** (width / 2);
    let left = 0, right = 0, sum = 0, mass = 0;
    const add = (j: number, sign: number) => {
      const w = sign * base[j]!;
      mass += w;
      sum += w * Math.max(-delta, Math.min(delta, residual[j]!));
    };
    for (let i = 0; i < n; i++) {
      while (right < n && hz[right]! <= hz[i]! * ratio) add(right++, 1);
      while (left < right && hz[left]! < hz[i]! / ratio) add(left++, -1);
      if (mass > 0 && base[i]) {
        // Each scale can increase priority by at most 50%.
        weights[i] = weights[i]! * (1 + 0.5 * Math.min(1, Math.abs(sum / mass)));
      }
    }
  }
  return weights;
}

export function neighbours(f: PEQFilter, step: number) {
  return [-1, 1].flatMap(sign => [
    {...f, fc: Math.round(f.fc * 2 ** (sign * step))},
    {...f, q: Math.round(f.q * (1 + sign * step * 2) * 100) / 100},
    {...f, gain: roundTo1Decimal(f.gain + sign * 0.1)},
  ]);
}

// Prefer separated residual peaks inside measured coverage. A large error
// above the correction limit must not displace a useful tonal band.
export function relocationSites(hz: Float64Array, error: Float64Array, confidence: Float64Array,
  threshold: number) {
  const sites: number[] = [];
  const spacing = 2 ** (1/3);
  for (let pass = 0; pass < 3; pass++) {
    let best = -1, score = threshold;
    for (let i = 0; i < hz.length; i++) {
      const value = confidence[i]! * Math.abs(error[i]!);
      if (value <= score) continue;
      if (sites.some(j => hz[i]! > hz[j]! / spacing && hz[i]! < hz[j]! * spacing)) continue;
      best = i;
      score = value;
    }
    if (best < 0) break;
    sites.push(best);
  }
  return sites;
}
