import { fftRadix2 } from './smartLoopMath.ts';
import { referenceDb } from '../dsp/reference.ts';
import { deviation } from '../dsp/accuracy.ts';
import type { PEQFilter } from '../types/index.ts';

// Allow at least 16 decay time constants for resonant low-frequency bands.
// Limit FFT allocation on mobile and surface unsupported probes explicitly.
export function probeSize(rate:number, filters:readonly PEQFilter[]) {
  let seconds = 1;
  for (const f of filters) {
    if (!f.enabled || !f.gain) continue;
    const edge = Math.min(f.fc,rate/2-f.fc);
    if (!(edge>0)) throw new Error('Invalid centre frequency');
    const stretch = f.type==='PK' ? Math.max(1,10**(f.gain/40)) : 10**(Math.abs(f.gain)/80);
    seconds = Math.max(seconds,16*f.q*stretch/(Math.PI*edge));
  }
  const size = 2**Math.ceil(Math.log2(rate*seconds));
  if (!(size<=2**20)) throw new Error('Probe exceeds memory budget');
  return size;
}

// Compare exact FFT bins on a log grid. Include each filter centre and the band edges.
export function inspectImpulse(samples: Float32Array, rate: number, filters: PEQFilter[], amplitude: number, preampDb=0) {
  if (!(amplitude > 0) || !(rate >= 32000)) throw new Error('Invalid probe');
  const re = Float64Array.from(samples), im = new Float64Array(re.length);
  fftRadix2(re, im);
  const step = rate / re.length;
  const top = Math.min(16000, rate * .49);
  const bins = new Set<number>();
  for (const f of [...Array.from({length:4097}, (_,i) => 20 * (top/20) ** (i / 4096)),
    ...filters.map(f => f.fc)]) {
    if (f >= 20 && f <= top) bins.add(Math.min(Math.floor(top/step),Math.max(Math.ceil(20/step),Math.round(f/step))));
  }
  const index = Float64Array.from(bins).sort();
  const hz = index.map(i => step * i);
  const actual = index.map(i => 20 * Math.log10(Math.hypot(re[i]!, im[i]!) / amplitude));
  return {hz, actual, ...deviation(hz, actual, referenceDb(filters, hz, rate).map(v=>v+preampDb))};
}
