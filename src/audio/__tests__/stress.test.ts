import { expect,it } from 'vitest';
import { benchmarkFilters } from '../../dsp/accuracy.ts';
import { inspectImpulse } from '../impulse.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';

for (const rate of [32000,44100,48000,96000,192000]) {
  const seed = benchmarkFilters()[0]!;
  const profiles = {
    reference: benchmarkFilters(),
    extremes: [
      {...seed,fc:20,gain:-12,q:.3},
      {...seed,fc:Math.min(15500,rate*.48),gain:12,q:10},
      {...seed,fc:50,type:'HSC' as const,q:.5,gain:-6},
      {...seed,fc:85,gain:12,enabled:false},
    ],
    full: Array.from({length:16},(_,i)=>({...seed,fc:100*1.39**i,q:8,gain:i%2 ? 6 : -6})),
  };
  for (const [name,filters] of Object.entries(profiles)) {
    for (const block of [64,128,512]) {
      it(name+' stereo at '+rate+' Hz in '+block+' frames',()=>{
        const Processor = new Function('AudioWorkletProcessor','sampleRate','registerProcessor',
          RBJ_EQ_WORKLET_SOURCE+'\nreturn BijakLarasRbjEqProcessor;')(class {port={};},rate,()=>{});
        const rack = new Processor({processorOptions:{maxSlots:16,
          initialSlots:buildWorkletSlotCoeffs(filters,rate,16)}});
        const tail = new Float32Array(2**Math.ceil(Math.log2(rate)));
        const left = new Float32Array(block), right = new Float32Array(block);
        const l = new Float32Array(block), r = new Float32Array(block);
        let stereoError = 0;
        for (let i=-tail.length;i<tail.length;i+=block) {
          left[0] = i===0 ? .125 : 0;
          right[0] = -left[0]!/2;
          rack.process([[left,right]],[[l,r]]);
          if (i>=0) tail.set(l,i);
          for(let j=0;j<block;j++) stereoError=Math.max(stereoError,Math.abs(r[j]!+l[j]!/2));
        }
        expect(stereoError).toBeLessThan(1e-7);
        expect(inspectImpulse(tail,rate,filters,.125).max).toBeLessThan(.001);
      });
    }
  }
}
