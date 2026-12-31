import { it,expect } from 'vitest';
import { fitGuard } from '../fitGuard.ts';

it('rejects local regressions and spill even if total squared error falls',()=>{
  const accept=fitGuard(Float64Array.of(50,500,12000),Float64Array.of(2,0,0),new Float64Array(3),20,16000,false);
  expect(accept(Float64Array.of(2,.3,0))).toBe(false);
  expect(accept(Float64Array.of(2,0,.2))).toBe(false);
  expect(accept(Float64Array.of(1,0,0))).toBe(true);
  expect(accept(Float64Array.of(.5,0,0))).toBe(false);
});
