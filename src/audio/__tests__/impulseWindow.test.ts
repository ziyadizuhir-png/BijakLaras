import { it,expect } from 'vitest';
import { benchmarkFilters } from '../../dsp/accuracy.ts';
import { inspectImpulse, probeSize } from '../impulse.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';

it('keeps the full decay of a narrow sub-bass boost and reports only in-range FFT bins',()=>{
  const rate=48000;
  const filters=[{...benchmarkFilters()[0]!,fc:20,q:10,gain:3}];
  const Processor=new Function('AudioWorkletProcessor','sampleRate','registerProcessor',
    RBJ_EQ_WORKLET_SOURCE+'\nreturn BijakLarasRbjEqProcessor;')(class {port={};},rate,()=>{});
  const rack=new Processor({processorOptions:{maxSlots:16,initialSlots:buildWorkletSlotCoeffs(filters,rate)}});
  const tail=new Float32Array(probeSize(rate,filters));
  const x=new Float32Array(128);
  for(let i=-8192;i<tail.length;i+=128){
    x[0]=i===0 ? .125 : 0;
    rack.process([[x]],[[i<0 ? new Float32Array(128) : tail.subarray(i,i+128)]]);
  }
  const report=inspectImpulse(tail,rate,filters,.125);
  expect(report.max).toBeLessThan(.00001);
  expect(report.hz[0]).toBeGreaterThanOrEqual(20);
  expect(report.hz.at(-1)).toBeLessThanOrEqual(16000);
});
