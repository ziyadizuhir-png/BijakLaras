import { expect,it } from 'vitest';
import { fitAutoEQ } from '../autoeq.ts';
import { createDefaultTargetRegistry,getTargetReferenceForRig } from '../targets/registry.ts';
import { referenceDb } from '../reference.ts';

it('refines rounded bands deterministically within the original budget',()=>{
  const t=getTargetReferenceForRig(createDefaultTargetRegistry(),'BK-5128').curve;
  const delta=t.freqs.map(h=>h<4000 ? 2*Math.sin(Math.log(h)*3)*Math.min(1,Math.log(4000/h)) : 0);
  const raw={...t,spl:t.spl.map((v,i)=>v-delta[i]!)};
  const seed=fitAutoEQ(raw,t,{maxFilters:5,baselineOnly:true});
  const fitted=fitAutoEQ(raw,t,{maxFilters:5});
  const loss=(bands:typeof seed)=>referenceDb(bands,t.freqs,48000)
    .reduce((s,v,i)=>s+(delta[i]!-v)**2,0);
  expect(fitted.length).toBeLessThanOrEqual(5);
  expect(fitted).toEqual(fitAutoEQ(raw,t,{maxFilters:5}));
  expect(loss(fitted)).toBeLessThan(loss(seed));
  expect(fitAutoEQ(t,t)).toEqual([]);
});
