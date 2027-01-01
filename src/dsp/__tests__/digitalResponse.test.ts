import { expect, it } from 'vitest';
import { inspectImpulse } from '../../audio/impulse.ts';
import { cascadeMagnitudeDb } from '../biquad.ts';
import { digitalResponse } from '../digitalResponse.ts';

const filters = [{id:'s',type:'HSC' as const,enabled:true,fc:1560,gain:1.7,q:.51}];
const grid = Float64Array.from({length:1025},(_,i)=>20*800**(i/1024));
const values = cascadeMagnitudeDb(filters,grid,48000);
function capture(offset:number) {
  return ['# rate=48000',...Array.from(grid,(f,i)=>[f,values[i]!-2,values[i]!-2+offset].join(', '))].join('\n');
}

it('compares absolute stereo levels and detects a unilateral preamp error',()=>{
  expect(digitalResponse(capture(0),48000,filters,-2).max).toBeLessThan(1e-7);
  expect(digitalResponse(capture(2.2),48000,filters,-2).rms).toBeCloseTo(2.2,6);
  expect(digitalResponse(capture(0),48000,filters,0).rms).toBeCloseTo(2,6);
});

it('rejects wrong rates, empty fields, duplicate bins, gaps and missing edges',()=>{
  const text = capture(0);
  expect(()=>digitalResponse(text,44100,filters,-2)).toThrow();
  const lines = text.split('\n');
  for (const bad of [text.replace('20, ','20,, '),text.replace('20, ','20,NaN, '),
    lines.slice(0,-2).join('\n'),lines.slice(0,5).concat(lines.slice(20)).join('\n'),
    text+'\n16000,0,0',text.replace('# rate=48000','')])
    expect(()=>digitalResponse(bad,48000,filters,-2)).toThrow();
});

it('measures preamp in the impulse, without normalizing away a missing stage',()=>{
  const samples = new Float32Array(65536);
  samples[0] = .125;
  expect(inspectImpulse(samples,48000,[],.125,-6).max).toBeCloseTo(6,6);
  samples[0] = .125*10**(-6/20);
  expect(inspectImpulse(samples,48000,[],.125,-6).max).toBeLessThan(1e-6);
});
