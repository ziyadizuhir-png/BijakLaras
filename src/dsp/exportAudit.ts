import { deviation } from './accuracy.ts';
import { cascadeMagnitudeDb } from './biquad.ts';
import { interpolateLogLinear, normalizeAtFrequency } from './grid.ts';
import { formatAutoEqPEQ, formatPowerampEQJson } from './formatter.ts';
import type { auditPEQ } from './peqAudit.ts';
import type { ConsolidationResult, PEQFilter } from '../types/index.ts';

// Read the serialized values, including the preamp. Wavelet has no separate
// preamp here, so compare shapes anchored at 1 kHz over its actual grid span.
export function auditExport(result: Pick<ConsolidationResult,'preampDb'|'filters'>,
  audit: ReturnType<typeof auditPEQ>, wavelet: string, rate:number) {
  const {freqs,actual} = audit;
  const {txt,poweramp} = auditSerialized(result, freqs, actual, result.preampDb, rate);
  const pairs = wavelet.slice('GraphicEQ: '.length).split('; ').map(s=>s.split(' ').map(Number));
  const grid = Float64Array.from(pairs,p=>p[0]!);
  const hz = freqs.filter(f=>f>=grid[0]! && f<=grid[grid.length-1]!);
  const estimate = interpolateLogLinear(grid,Float64Array.from(pairs,p=>p[1]!),hz).spl;
  const reference = interpolateLogLinear(freqs,actual,hz).spl;
  return {txt,poweramp,wavelet:deviation(hz,normalizeAtFrequency(hz,estimate),normalizeAtFrequency(hz,reference))};
}

export function auditSerialized(result: Pick<ConsolidationResult,'preampDb'|'filters'>,
  freqs:Float64Array, actual:Float64Array, activePreamp:number, rate:number) {
  function check(filters:PEQFilter[], gain:number) {
    const curve = cascadeMagnitudeDb(filters,freqs,rate).map(v=>v+gain);
    return {error:deviation(freqs,curve,actual.map(v=>v+activePreamp)),
      peak:Math.max(...curve)};
  }
  const [header,...lines] = formatAutoEqPEQ(result).split('\n');
  const txt = check(lines.map((line,i)=>{
    const words = line.split(' ');
    return {...result.filters[i]!,enabled:words[2]==='ON',type:words[3] as PEQFilter['type'],
      fc:Number(words[5]),gain:Number(words[8]),q:Number(words[11])};
  }),Number(header!.split(' ')[1]));
  const [preset] = JSON.parse(formatPowerampEQJson('EQ',result)) as {
    preamp:number; bands:{type:number;frequency:number;gain:number;q:number}[]
  }[];
  const poweramp = check(preset!.bands.slice(2).map((b,i)=>({
    id:String(i),type:b.type===3?'PK':b.type===4?'LSC':'HSC',enabled:true,
    fc:b.frequency,q:b.q,gain:b.gain,
  })),preset!.preamp);
  return {txt,poweramp};
}
