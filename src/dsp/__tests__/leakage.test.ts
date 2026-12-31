import { expect,it } from 'vitest';
import { fitResidual } from '../residual.ts';
import { benchmarkFilters } from '../accuracy.ts';
import { parseFRText } from '../parser.ts';
import target from '../targets/ief-preference-2025-5128.txt?raw';

it('separates out-of-band EQ from existing target error',()=>{
  const t=parseFRText(target,{rigType:'BK-5128'});
  const raw={...t,spl:t.spl.map((v,i)=>v+(t.freqs[i]!>9900 ? 3 : 0))};
  const flat=fitResidual(raw,t,[],48000)!.at(-1)!;
  expect(flat.beforeRms).toBeCloseTo(3);
  expect(flat.leakage!.max).toBe(0);
  const hf={...benchmarkFilters()[0]!,type:'HSC' as const,fc:8000,gain:-3};
  const corrected=fitResidual(raw,t,[hf],48000)!.at(-1)!;
  expect(corrected.leakage!.max).toBeGreaterThan(2);
  expect(corrected.rms).toBeLessThan(corrected.beforeRms);
  expect(fitResidual({...raw,maxMeasuredHz:8500},t,[hf],48000)!.some(r=>r.leakage)).toBe(false);
});
