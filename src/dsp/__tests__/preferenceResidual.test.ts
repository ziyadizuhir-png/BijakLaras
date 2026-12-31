import { expect,it } from 'vitest';
import { personalTargets } from '../mysound.ts';
import { getDefaultTargetForRig } from '../targets/registry.ts';
import type { IEMSessionSnapshot } from '../../types/index.ts';

it('reduces only opposing votes for matching IEF starts and preserves realized FR',()=>{
  const base=getDefaultTargetForRig('BK-5128').curve;
  const a:IEMSessionSnapshot={iemId:'a',sessionId:'a',targetChecksum:'same',startingMode:'ief2025',
    rigType:'BK-5128',rawFR:base,layer0Filters:[],layerA:{bass:0,vocal:0,treble:0},
    layerB:[],qualityWeight:1,blindVerified:false,confirmedAt:1};
  const b={...a,iemId:'b',sessionId:'b',layerA:{...a.layerA,bass:-3},
    rawFR:{...base,spl:base.spl.map((v,i)=>v+(base.freqs[i]!<150 ? 3 : 0))}};
  const run=(hash:string)=>personalTargets([a,b],'BK-5128',base,48000,[],hash);
  const old=run('unknown'), next=run('same');
  expect(next.raw.meanDelta[0]).toBeGreaterThan(old.raw.meanDelta[0]!);
  expect(next.realized.meanDelta).toEqual(old.realized.meanDelta);
  expect(next.raw.meanDelta.at(-1)).toBe(old.raw.meanDelta.at(-1));
  expect(next.raw.iemCount).toBe(2);
});
