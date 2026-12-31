import { parseFRText } from './parser.ts';
import { cascadeMagnitudeDb } from './biquad.ts';
import { normalizeAtFrequency } from './grid.ts';
import { benchmarkFilters, deviation } from './accuracy.ts';

// The parser already anchors each input at 1 kHz. This estimates response
// shape, never absolute playback level or the user's in-ear SPL.
export function checkMeasurement(offText:string,onText:string,rate:number) {
  const off=parseFRText(offText), on=parseFRText(onText);
  const min=Math.max(20,off.minMeasuredHz!,on.minMeasuredHz!);
  const max=Math.min(16000,off.maxMeasuredHz!,on.maxMeasuredHz!);
  const f=off.freqs;
  const model=normalizeAtFrequency(f,cascadeMagnitudeDb(benchmarkFilters(),f,rate));
  const inside=(h:number)=> h>=min && h<=max;
  const hz=f.filter(inside);
  const measured=on.spl.map((v,i)=>v-off.spl[i]!).filter((_,i)=>inside(f[i]!));
  const expected=model.filter((_,i)=>inside(f[i]!));
  return {low:hz[0]!,high:hz[hz.length-1]!,...deviation(hz,measured,expected)};
}
