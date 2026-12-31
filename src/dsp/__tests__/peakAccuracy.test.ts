import { expect,it } from 'vitest';
import { peakAudit, createLayerBFilter, scaleLayerBFilters } from '../layerB.ts';
import { cascadeMagnitudeDb } from '../biquad.ts';
import { benchmarkFilters } from '../accuracy.ts';

it.each([44100,48000,96000,192000])('verifies digital edges and incremental sweep response at %i', rate=>{
  for(const fc of [1000,4000,6400,8000,10000,12000]){
    const f=createLayerBFilter('peak',fc,0,{gain:-6,q:10});
    const nearby=createLayerBFilter('peak',fc*1.01,1,{gain:-2,q:8});
    const local=scaleLayerBFilters([f,nearby],50);
    const report=peakAudit(local[0]!,local,rate)!;
    for(const edge of report.edges) expect(edge).toBeCloseTo(-1.5,6);
    expect(report.total).toBeLessThan(-3);
    const hz=Float64Array.of(fc);
    const base=[...benchmarkFilters(),local[1]!];
    const off=cascadeMagnitudeDb(base,hz,rate)[0]!;
    const on=cascadeMagnitudeDb([...base,local[0]!],hz,rate)[0]!;
    expect(on-off).toBeCloseTo(-3,6);
    expect(peakAudit({...f,enabled:false},local,rate)).toBeNull();
  }
});
