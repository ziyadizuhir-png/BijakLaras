import { expect,it } from 'vitest';
import { createLogGrid } from '../grid.ts';
import { trebleEvidence } from '../trebleEvidence.ts';

it('prefers broad peaks over dips, isolated spikes and missing data',()=>{
  const hz=createLogGrid();
  const evidence=(error:Float64Array)=>trebleEvidence(hz,error,7600,5500,10000);
  expect(evidence(hz.map(()=>-2))).toBe(-1);
  expect(evidence(hz.map(()=>2))).toBe(.5);
  expect(evidence(hz.map(f=>Math.abs(f-7600)<60 ? -12 : 0))).toBe(0);
  expect(trebleEvidence(hz,hz.map(()=>-2),7600,5500,6500)).toBe(0);
});
