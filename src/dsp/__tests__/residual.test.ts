import { expect,it } from 'vitest';
import { fitResidual } from '../residual.ts';
import { parseFRText } from '../parser.ts';
import target from '../targets/ief-preference-2025-5128.txt?raw';
it('limits residuals to shared coverage, aligns offsets and rejects mixed rigs',()=>{
  const t=parseFRText(target,{rigType:'BK-5128'});
  const r={...t,minMeasuredHz:100,maxMeasuredHz:7000,spl:t.spl.map((x,i)=>x+4+(t.freqs[i]!>5000?2:0))};
  const rows=fitResidual(r,t,[],48000)!;
  expect(rows[0]!.low).toBe(100);
  expect(rows[0]!.max).toBeLessThan(1e-8);
  expect(rows.at(-1)!.high).toBe(7000);
  expect(rows.at(-1)!.max).toBeCloseTo(2);
  expect(fitResidual({...r,rigType:'IEC-711'},t,[],48000)).toBeNull();
});
