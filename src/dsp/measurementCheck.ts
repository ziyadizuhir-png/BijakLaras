import { parseFRText } from './parser.ts';
import { referenceDb } from './reference.ts';
import type { PEQFilter } from '../types/index.ts';
import { normalizeAtFrequency } from './grid.ts';
import { benchmarkFilters, deviation } from './accuracy.ts';

// The parser already anchors each input at 1 kHz. This estimates response
// shape, never absolute playback level or the user's in-ear SPL.
export function checkMeasurement(offText:string,onText:string,rate:number,filters:readonly PEQFilter[]=benchmarkFilters()) {
  const off=parseFRText(offText), on=parseFRText(onText);
  const min=Math.max(20,off.minMeasuredHz!,on.minMeasuredHz!);
  const max=Math.min(16000,rate*.49,off.maxMeasuredHz!,on.maxMeasuredHz!);
  if (min>1000 || max<1000) throw new Error('Missing alignment range');
  const f=off.freqs.filter(h=>h<rate/2);
  const model=normalizeAtFrequency(f,referenceDb(filters,f,rate));
  const inside=(h:number)=> h>=min && h<=max;
  const hz=f.filter(inside);
  const measured=on.spl.slice(0,f.length).map((v,i)=>v-off.spl[i]!).filter((_,i)=>inside(f[i]!));
  const expected=model.filter((_,i)=>inside(f[i]!));
  return {low:hz[0]!,high:hz[hz.length-1]!,...deviation(hz,measured,expected)};
}
