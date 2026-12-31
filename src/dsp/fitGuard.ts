import { computeBandMedian } from './grid.ts';

// Compare actual unsmoothed residuals on the measured, corrected range.
// The reference stays fixed across passes so small regressions cannot accumulate.
export function fitGuard(hz:Float64Array, desired:Float64Array, seed:Float64Array,
  low:number, high:number, align:boolean) {
  function metrics(response:Float64Array) {
    const err = desired.map((v,i)=>v-response[i]!);
    const offset = align ? computeBandMedian(hz,err,Math.max(200,low),Math.min(3000,high)) : 0;
    const regions = Array.from({length:5},()=>({n:0,sum:0,max:0}));
    let total=0, spill=0;
    for(let i=0;i<hz.length;i++) {
      const h=hz[i]!;
      if(h<low || h>high || h>=10000) {
        spill=Math.max(spill,Math.abs(response[i]!));
        continue;
      }
      const band=regions[h<200?0:h<1000?1:h<5000?2:h<8000?3:4]!;
      const magnitude=Math.abs(err[i]!-offset);
      band.max=Math.max(band.max,magnitude);
      band.n++;
      band.sum+=magnitude**2;
      total+=magnitude**2;
    }
    return {total,spill,regions};
  }
  const original=metrics(seed);
  let accepted=original.total;
  return (trial:Float64Array)=>{
    const next=metrics(trial);
    // Small rounding tolerances in dB for regional RMS, peaks and spill.
    if (!(next.total<accepted && next.spill<=original.spill+.02)) return false;
    if (next.regions.some(({n,sum,max},i)=>{
      const ref=original.regions[i]!;
      return n>0 && (Math.sqrt(sum/n)>Math.sqrt(ref.sum/n)+.01 || max>ref.max+.05);
    })) return false;
    accepted=next.total;
    return true;
  };
}
