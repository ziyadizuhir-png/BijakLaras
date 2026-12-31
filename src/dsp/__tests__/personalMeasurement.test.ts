import { expect,it } from 'vitest';
import { createLogGrid } from '../grid.ts';
import { cascadeMagnitudeDb } from '../biquad.ts';
import { checkMeasurement } from '../measurementCheck.ts';
import { layerAToFilters } from '../layerA.ts';

for (const rate of [32000,44100,48000,96000]) {
  it('distinguishes personal EQ from benchmark at '+rate,()=>{
    const filters=layerAToFilters({bass:4,vocal:-2,treble:3});
    const f=createLogGrid();
    const v=cascadeMagnitudeDb(filters,f,rate);
    const off=Array.from(f,h=>h+' 83').join('\n');
    const on=Array.from(f,(h,i)=>h+' '+(75+v[i]!)).join('\n');
    const result=checkMeasurement(off,on,rate,filters);
    expect(result.max).toBeLessThan(.00001);
    expect(result.high).toBeLessThan(rate/2);
    expect(checkMeasurement(off,on,rate).max).toBeGreaterThan(3);
    expect(checkMeasurement(on,off,rate,filters).max).toBeGreaterThan(3);
    expect(checkMeasurement(off,off,rate,[]).max).toBeCloseTo(0);
  });
}
