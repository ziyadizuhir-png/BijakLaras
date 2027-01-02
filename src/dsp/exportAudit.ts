import { deviation } from './accuracy.ts';
import { cascadeMagnitudeDb, realizedCenterFrequency } from './biquad.ts';
import { interpolateLogLinear, normalizeAtFrequency } from './grid.ts';
import { formatAutoEqPEQ, formatPowerampEQJson } from './formatter.ts';
import type { auditPEQ } from './peqAudit.ts';
import type { ConsolidationResult, PEQFilter } from '../types/index.ts';

// Interpret only the centre-frequency + Q contract used by our exporters.
// Plain LS/HS corner/slope syntax cannot be decoded as LSC/HSC by renaming.
export function exportedBandType(code:string | number, q:number): PEQFilter['type'] {
  if (!(Number.isFinite(q) && q>0)) throw new Error('Missing or invalid Q');
  switch (code) {
    case 3: case 'PK': case 'PEQ': return 'PK';
    case 4: case 'LSC': return 'LSC';
    case 5: case 'HSC': return 'HSC';
    default: throw new Error('Unsupported filter convention');
  }
}

// Sensitivity experiment only. Do not assume any specific player fixes Q.
export function fixedShelfError(filters:PEQFilter[], freqs:Float64Array, rate:number) {
  const shelves = filters.filter(f=>f.enabled && f.gain!==0 && f.type!=='PK');
  if (!shelves.length) return null;
  const fixed = shelves.map(f=>({...f,q:Math.SQRT1_2}));
  // Restrict the estimate to the requested digital band. Above Nyquist
  // the response folds back, which can give a misleading worst frequency.
  const lo = freqs[0] ?? 0;
  const hi = Math.min(rate / 2, freqs[freqs.length - 1] ?? 0);
  if (!(hi >= lo && lo > 0)) return null;
  const samples = new Set(freqs.filter(hz => hz <= hi));
  samples.add(hi);
  // Uniform log-Hz steps miss narrow lobes near Nyquist. Probe both
  // sides in the prewarped domain of the RBJ bilinear transform.
  for (const shelf of shelves) {
    if (shelf.q <= 1) continue;
    const center = Math.tan(Math.PI * realizedCenterFrequency(shelf.fc, rate) / rate);
    for (let i = -128; i <= 128; i++) {
      const hz = rate / Math.PI * Math.atan(center * 2 ** (i / 128));
      if (hz >= lo && hz <= hi) samples.add(hz);
    }
  }
  const grid = Float64Array.from(samples).sort();
  return deviation(grid, cascadeMagnitudeDb(fixed, grid, rate), cascadeMagnitudeDb(shelves, grid, rate));
}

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

export function readExports(result: Pick<ConsolidationResult,'preampDb'|'filters'>) {
  const [header,...lines] = formatAutoEqPEQ(result).split('\n');
  const txt = {filters:lines.map((line,i)=>{
    const words = line.split(' ');
    const q = Number(words[11]);
    if (words[10]!=='Q' || !['ON','OFF'].includes(words[2]!)) throw new Error('Unexpected PEQ syntax');
    return {id:String(i),enabled:words[2]==='ON',type:exportedBandType(words[3]!,q),
      fc:Number(words[5]),gain:Number(words[8]),q};
  }),preampDb:Number(header!.split(' ')[1])};
  const [preset] = JSON.parse(formatPowerampEQJson('EQ',result)) as {
    preamp:number; bands:{type:number;frequency:number;gain:number;q:number}[]
  }[];
  const poweramp = {filters:preset!.bands.slice(2).map((b,i)=>({
    id:String(i),type:exportedBandType(b.type,b.q),enabled:true,
    fc:b.frequency,q:b.q,gain:b.gain,
  })),preampDb:preset!.preamp};
  return {txt,poweramp};
}

export function auditSerialized(result: Pick<ConsolidationResult,'preampDb'|'filters'>,
  freqs:Float64Array, actual:Float64Array, activePreamp:number, rate:number) {
  function check(filters:PEQFilter[], gain:number) {
    const curve = cascadeMagnitudeDb(filters,freqs,rate).map(v=>v+gain);
    return {error:deviation(freqs,curve,actual.map(v=>v+activePreamp)),
      peak:Math.max(...curve)};
  }
  const {txt,poweramp} = readExports(result);
  return {txt:check(txt.filters,txt.preampDb),poweramp:check(poweramp.filters,poweramp.preampDb)};
}
