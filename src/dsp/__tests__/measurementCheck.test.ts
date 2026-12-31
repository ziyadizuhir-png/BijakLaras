import { it,expect } from 'vitest';
import { benchmarkFilters } from '../accuracy.ts';
import { createLogGrid } from '../grid.ts';
import { cascadeMagnitudeDb } from '../biquad.ts';
import { checkMeasurement } from '../measurementCheck.ts';

it('compares common coverage only and detects reversed ON/OFF',()=>{
  const f=createLogGrid();
  const v=cascadeMagnitudeDb(benchmarkFilters(),f,48000);
  const off=Array.from(f,h=>h<50?'':h+' 85').join('\n');
  const on=Array.from(f,(h,i)=>h>12500?'':h+' '+(80+v[i]!)).join('\n');
  const report=checkMeasurement(off,on,48000);
  expect(report.max).toBeLessThan(.00001);
  expect(report.low).toBeGreaterThanOrEqual(50);
  expect(report.high).toBeLessThanOrEqual(12500);
  expect(checkMeasurement(on,off,48000).max).toBeGreaterThan(10);
  expect(()=>checkMeasurement('',on,48000)).toThrow();
});
