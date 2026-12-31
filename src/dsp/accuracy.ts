import type { PEQFilter } from '../types/index.ts';

export function deviation(hz: Float64Array, actual: Float64Array, expected: Float64Array) {
  if (!hz.length || actual.length !== hz.length || expected.length !== hz.length)
    throw new Error('Invalid accuracy grid');
  let sum = 0, worst = 0;
  const delta = actual.map((v, i) => {
    const error = v - expected[i]!;
    if (!Number.isFinite(error) || !(hz[i]! > (hz[i - 1] ?? 0)) || !Number.isFinite(hz[i]))
      throw new Error('Invalid accuracy sample');
    sum += error * error;
    if (Math.abs(error) > Math.abs(actual[worst]! - expected[worst]!)) worst = i;
    return error;
  });
  const sorted = delta.map(Math.abs).sort();
  return {
    rms: Math.sqrt(sum / hz.length), max: sorted[sorted.length - 1]!,
    p95: sorted[Math.ceil(0.95 * hz.length) - 1]!, worstHz: hz[worst]!, delta,
  };
}

// Insert Deeper Audio, EQ Implementation Accuracy Test (2026), also used by MassiveEQ.
export function benchmarkFilters(): PEQFilter[] {
  return [[100,3,.5],[200,-6,.5],[1000,3,.5],[4000,-6,.5],[8000,-6,8],
    [100,-6,8],[50,-3,2]].map((p,i) => ({
      id: 'benchmark-' + i, enabled: true, type: i === 6 ? 'LSC' : 'PK',
      fc: p[0]!, gain: p[1]!, q: p[2]!,
    }));
}
