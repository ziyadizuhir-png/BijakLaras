import type { PEQFilter } from '../types/index.ts';

// Evaluate analog RBJ prototypes at the prewarped frequency ratio.
// Independent of the production biquad coefficients, SVF and graph.
export function referenceDb(filters: readonly PEQFilter[], hz: Float64Array, rate: number) {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Invalid reference rate');
  const bands = filters.filter(f => f.enabled && f.gain !== 0).map(f => {
    if (!(f.fc > 0 && f.fc < rate / 2 && f.q > 0 && Number.isFinite(f.q) && Number.isFinite(f.gain)))
      throw new Error('Invalid reference filter');
    return { ...f, a: 10 ** (f.gain / 40), center: Math.tan(Math.PI * f.fc / rate) };
  });
  return hz.map(h => {
    if (!(h > 0 && h < rate / 2)) throw new Error('Invalid reference frequency');
    const w = Math.tan(Math.PI * h / rate);
    return bands.reduce((sum, {type, a, center, q}) => {
      const x = type === 'HSC' ? center / w : w / center;
      const real = 1 - x * x;
      const imag = x / q;
      if (type === 'PK')
        return sum + 20 * Math.log10(Math.hypot(real, a * imag) / Math.hypot(real, imag / a));
      const damping = Math.sqrt(a) * imag;
      return sum + 20 * Math.log10(a * Math.hypot(a - x*x, damping) / Math.hypot(1 - a*x*x, damping));
    }, 0);
  });
}
