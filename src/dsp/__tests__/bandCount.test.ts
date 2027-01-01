import { expect, it } from 'vitest';
import { bandCountReport } from '../bandCount.ts';
import { consolidatePEQ, createLayerBFilter, EXPORT_HARDWARE_PRESETS, getDefaultTargetForRig } from '../index.ts';

const target = getDefaultTargetForRig('BK-5128').curve;
const peak = createLayerBFilter('peak',6217,0,{gain:-3,q:10});
const input = {joint:{raw:target,target},layer0Filters:[],layerA:{bass:3,vocal:1,treble:-1},
  layerBFilters:[peak,{...peak,enabled:false}],freqs:target.freqs,mode:'full' as const,
  constraints:EXPORT_HARDWARE_PRESETS.tws5pk,sampleRate:44100};

it('re-fits each hardware budget with manual slots and the same target',()=>{
  const {rows,reserved,near} = bandCountReport(input);
  expect(reserved).toBe(1);
  expect(rows.map(r=>r.budget)).toEqual([2,3,4,5]);
  for (const [i,row] of rows.entries()) {
    const fit = consolidatePEQ({...input,constraints:{...input.constraints,maxBands:row.budget}});
    expect(row.rms).toBe(fit.rmseDb);
    expect(row.used).toBe(fit.bandCount);
    expect(row.improvement).toBe(i ? rows[i-1]!.rms! - row.rms! : null);
  }
  const best = Math.min(...rows.map(r=>r.rms!));
  expect(near).toBe(rows.find(r=>r.rms! <= best+.05)?.budget);
});

it('accounts for disabled and excluded peaks and distinguishes used from allowed',()=>{
  const result = bandCountReport({...input,joint:undefined,mode:'tasteOnly',
    layerA:{bass:0,vocal:1,treble:0},constraints:EXPORT_HARDWARE_PRESETS.standard10});
  expect(result.reserved).toBe(0);
  expect(result.rows.at(-1)).toMatchObject({budget:10,used:1,improvement:0});
  expect(result.near).toBe(1);
});

it('does not recommend a fallback target or drop the manual band',()=>{
  expect(bandCountReport({...input,constraints:{maxBands:1}}).rows).toEqual([]);
  const invalid = bandCountReport({...input,joint:{raw:{...target,rigType:'IEC-711'},target}});
  expect(invalid.near).toBeUndefined();
  expect(invalid.rows.every(r=>r.rms===null)).toBe(true);
  expect(()=>bandCountReport({...input,mode:'sweepOnly'})).toThrow('No tonal fit');
});
