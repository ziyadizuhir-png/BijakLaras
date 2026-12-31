import { fftRadix2 } from './smartLoopMath.ts';
import { referenceDb } from '../dsp/reference.ts';
import { deviation } from '../dsp/accuracy.ts';
import type { PEQFilter } from '../types/index.ts';

// Compare exact FFT bins on a log grid. Include each filter centre and the band edges.
export function inspectImpulse(samples: Float32Array, rate: number, filters: PEQFilter[], amplitude: number) {
  if (!(amplitude > 0) || !(rate >= 32000)) throw new Error('Invalid probe');
  const re = Float64Array.from(samples), im = new Float64Array(re.length);
  fftRadix2(re, im);
  const step = rate / re.length;
  const top = Math.min(16000, rate * .49);
  const bins = new Set<number>();
  for (const f of [...Array.from({length:4097}, (_,i) => 20 * (top/20) ** (i / 4096)),
    ...filters.map(f => f.fc)]) {
    if (f >= 20 && f <= top) bins.add(Math.round(f / step));
  }
  const index = Float64Array.from(bins).sort();
  const hz = index.map(i => step * i);
  const actual = index.map(i => 20 * Math.log10(Math.hypot(re[i]!, im[i]!) / amplitude));
  return {hz, ...deviation(hz, actual, referenceDb(filters, hz, rate))};
}
