import { expect, it } from 'vitest';
import { benchmarkFilters, deviation } from '../../dsp/accuracy.ts';
import { cascadeMagnitudeDb } from '../../dsp/biquad.ts';
import { inspectImpulse } from '../impulse.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';

it('checks a known composite notch and rejects invalid data', () => {
  expect(cascadeMagnitudeDb(benchmarkFilters(), Float64Array.of(100),48000)[0]).toBeCloseTo(-5.951918,5);
  expect(() => deviation(Float64Array.of(1),Float64Array.of(NaN),Float64Array.of(0))).toThrow();
});

for (const rate of [44100,48000,96000,192000]) {
  it('renders seven filters in the production processor at ' + rate, () => {
    const filters = benchmarkFilters();
    const Processor = new Function('AudioWorkletProcessor','sampleRate','registerProcessor',
      RBJ_EQ_WORKLET_SOURCE + '\nreturn BijakLarasRbjEqProcessor;')(class { port = {}; },rate,()=>{});
    const rack = new Processor({processorOptions:{maxSlots:16,rampMs:20}});
    rack.port.onmessage({data:{type:'setCoeffs',slots:buildWorkletSlotCoeffs(filters,rate),rampMs:20}});
    const tail = new Float32Array(2 ** Math.ceil(Math.log2(rate)));
    for (let k=-tail.length;k<tail.length;k+=128) {
      const x = new Float32Array(128), y = new Float32Array(128);
      if (k===0) x[0]=.125;
      rack.process([[x]],[[y]]);
      if (k>=0) tail.set(y,k);
    }
    const report = inspectImpulse(tail,rate,filters,.125);
    expect(report.max).toBeLessThan(.001);
    expect(report.rms).toBeLessThan(.0001);
  });
}

it('loads both racks before frame zero even without a message loop',()=>{
  const rate=48000;
  const filters=benchmarkFilters();
  const Processor=new Function('AudioWorkletProcessor','sampleRate','registerProcessor',
    RBJ_EQ_WORKLET_SOURCE+'\nreturn BijakLarasRbjEqProcessor;')(class {port={};},rate,()=>{});
  const racks=[filters.slice(0,5),filters.slice(5)].map(group=>new Processor({
    processorOptions:{maxSlots:16,initialSlots:buildWorkletSlotCoeffs(group,rate)}
  }));
  const tail = new Float32Array(65536);
  for(let i=-2048;i<tail.length;i+=128){
    let x = new Float32Array(128);
    if(i===0) x[0]=.125;
    for(const rack of racks){
      const y = new Float32Array(128);
      rack.process([[x]],[[y]]);
      x=y;
    }
    if(i>=0) tail.set(x,i);
  }
  expect(inspectImpulse(tail,rate,filters,.125).max).toBeLessThan(.001);
});
