// Glasberg & Moore ERB-rate scale, frequency in Hz. On the standard 48 PPO
// grid average signed dB error within each occupied 1-ERB interval, then give
// each band equal weight. This is a shape diagnostic, not a listening score.
export function erbFit(hz: Float64Array, actual: Float64Array, target: Float64Array) {
  if (!hz.length || hz.length !== actual.length || hz.length !== target.length)
    throw new Error('Invalid ERB grid');
  let count = 0, squares = 0, worstDb = 0, lowHz = hz[0]!, highHz = lowHz;
  let start = 0, band = -1, sum = 0;
  const finish = (end: number) => {
    const mean = sum / (end - start);
    if (!count || Math.abs(mean) > Math.abs(worstDb)) {
      worstDb = mean;
      lowHz = hz[start]!;
      highHz = hz[end - 1]!;
    }
    count++;
    squares += mean * mean;
  };
  for (let i = 0; i < hz.length; i++) {
    const h = hz[i]!, delta = actual[i]! - target[i]!;
    if (!(h > (hz[i-1] ?? 0)) || !Number.isFinite(h) || !Number.isFinite(delta))
      throw new Error('Invalid ERB sample');
    const next = Math.floor(21.4 * Math.log10(1 + 0.00437 * h));
    if (next !== band) {
      if (i) finish(i);
      start = i;
      band = next;
      sum = 0;
    }
    sum += delta;
  }
  finish(hz.length);
  return { rmseDb: Math.sqrt(squares / count), worstDb, lowHz, highHz };
}
