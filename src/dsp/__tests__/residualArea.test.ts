import { expect, it } from 'vitest';
import { createLogGrid } from '../grid.ts';
import { residualAreas } from '../measurementSearch.ts';

it('ranks broad coherent errors above a spike, retaining the narrow alternative', () => {
  for (const ppo of [48, 192]) {
    const hz = createLogGrid(20, 20000, ppo);
    const error = hz.map(h => h >= 200 && h < 800 ? -1 : 0);
    error[5] = 9;
    const sites = residualAreas(hz,error,hz.map(()=>1),0.15);
    expect(sites).toHaveLength(2);
    expect(sites[0]!.fc).toBeCloseTo(400,-1);
    expect(sites[0]!.area).toBeCloseTo(2,1);
    expect(sites[1]!.i).toBe(5);
    expect(sites[1]!.q).toBeGreaterThan(sites[0]!.q);
  }
});

it('splits on opposite signs or zero confidence, and excludes masked extremes', () => {
  const hz = Float64Array.of(50,100,200,400,800,1600,3200,6400,12800);
  const error = Float64Array.of(99,1,1,-2,-2,4,0.5,0.5,99);
  const w = Float64Array.of(0,1,1,1,1,0,0.5,0.5,0);
  const a = residualAreas(hz,error,w,0.15);
  expect(a.map(x=>x.fc)).toEqual([566,141,4525]);
  expect(a.map(x=>x.area)).toEqual([4,2,0.5]);
  expect(residualAreas(hz,error,new Float64Array(hz.length),0.15)).toEqual([]);
});
