import { expect,it } from 'vitest';
import { fitResidual } from '../residual.ts';
import { parseFRText } from '../parser.ts';
import target from '../targets/ief-preference-2025-5128.txt?raw';

it('reports the sign at the largest absolute deviation after alignment',()=>{
  const t=parseFRText(target,{rigType:'BK-5128'});
  for(const sign of [1,-1]) {
    const r={...t,spl:t.spl.map((x,i)=>x+5+sign*(t.freqs[i]!<50 ? -3 : 1))};
    const band=fitResidual(r,t,[],48000)![0]!;
    expect(band.signedWorst).toBeCloseTo(-4*sign);
    expect(band.max).toBeCloseTo(4);
    expect(band.worstHz).toBeLessThan(50);
  }
});
