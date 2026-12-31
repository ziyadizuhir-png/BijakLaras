import type { FRCurve, PEQFilter } from '../types/index.ts';
import { referenceDb } from './reference.ts';
import { AUTOEQ_HPTF_ZERO_WEIGHT_HZ } from './autoeq.ts';
import { computeBandMedian } from './grid.ts';
import { deviation } from './accuracy.ts';

export function fitResidual(raw: FRCurve, target: FRCurve, filters: PEQFilter[], rate: number) {
  const f = raw.freqs;
  if (!raw.rigType || raw.rigType !== target.rigType || f.length !== target.freqs.length ||
      !f.every((hz,i) => Math.abs(hz-target.freqs[i]!) <= 1e-4*hz)) return null;
  const lo = Math.max(raw.minMeasuredHz ?? 20,target.minMeasuredHz ?? 20);
  const hi = Math.min(raw.maxMeasuredHz ?? 20000,target.maxMeasuredHz ?? 20000,rate/2);
  if (f.filter(h => h >= Math.max(lo,200) && h <= Math.min(hi,3000)).length < 3) return null;
  if (filters.some(b => b.enabled && b.fc >= rate/2)) return null;
  const response = referenceDb(filters,f.filter(h => h < rate/2),rate);
  const initial = response.map((_,i) => raw.spl[i]! - target.spl[i]!);
  const initialOffset = computeBandMedian(f,initial,Math.max(lo,200),Math.min(hi,3000));
  const error = response.map((v,i) => raw.spl[i]! + v - target.spl[i]!);
  if (!error.every(Number.isFinite)) return null;
  const offset = computeBandMedian(f,error,Math.max(lo,200),Math.min(hi,3000));
  return [[20,200],[200,1000],[1000,5000],[5000,8000],[8000,10000],[10000,20000]]
    .flatMap(([a,b]) => {
      const inside = (h:number) => h>=lo && h<=hi && h<rate/2 && h>=a! && (h<b! || (b===20000 && h===b));
      const hz = f.filter(inside);
      if (!hz.length) return [];
      const actual = error.filter((_,i)=>inside(f[i]!)).map(x=>x-offset);
      const zero = new Float64Array(hz.length);
      const before = initial.filter((_,i)=>inside(f[i]!)).map(x=>x-initialOffset);
      // Measure the filter tail itself, independent of the target residual.
      const leakage = a! >= AUTOEQ_HPTF_ZERO_WEIGHT_HZ
        ? deviation(hz,response.filter((_,i)=>inside(f[i]!)),zero) : null;
      const stats = deviation(hz,actual,zero);
      const signedWorst = actual[hz.indexOf(stats.worstHz)]!;
      return [{signedWorst, beforeRms:deviation(hz,before,zero).rms, leakage, low:Math.max(a!,lo), high:Math.min(b!,hi), ...stats}];
    });
}
