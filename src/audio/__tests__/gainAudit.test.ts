import { expect, it } from 'vitest';
import { gainAudit } from '../gainAudit.ts';
import { referenceDb } from '../../dsp/reference.ts';
import { auditSerialized, readExports } from '../../dsp/exportAudit.ts';

const band = {type:'PK' as const,id:'a',enabled:true,fc:1234,gain:1,q:1.1};
const preset = readExports({filters:[band],preampDb:-1.5});
const path = {settled:true,rate:48000,branch:'preview10Band' as const,tonal:[band],
  gains:[-3,2.2,-1.5,0,-6].map(db=>10**(db/20))};

it('separates makeup from the serialized preamp, track trim and master',()=>{
  const result = gainAudit(path,48000,preset)!;
  expect(result.playback).toBeCloseTo(.7,6);
  expect(result.txtDelta).toBeCloseTo(2.2,6);
  expect(result.powerampDelta).toBeCloseTo(2.2,6);
  expect(result.total).toBeCloseTo(-8.3,6);
});

it('includes A/B gain and uses actual serialized gain for a flat export',()=>{
  const flat = readExports({filters:[],preampDb:-1.5});
  const result = gainAudit({...path,branch:'fullEngine',gains:[1,1,1,.5,1]},48000,flat)!;
  expect(result.powerampDelta).toBeCloseTo(-6.0206,4);
  expect(result.txtDelta).toBeCloseTo(-6.0206,4);
});

it('never compares a muted, transitioning or stale PEQ path',()=>{
  for (const patch of [{settled:false},{rate:44100},{tonal:[]},{gains:[1,1,0,1,1]},
    {tonal:[{...band,q:1.2}]},{gains:[NaN,1,1,1,1]}]) {
    expect(gainAudit({...path,...patch},48000,preset)).toBeNull();
  }
});

it('compares the preamped probe to file values exactly once',()=>{
  const hz = Float64Array.of(20,1234,16000);
  const result = {filters:[band],preampDb:-1.5};
  const measured = referenceDb([band],hz,48000).map(v=>v-1.5);
  const report = auditSerialized(result,hz,measured,0,48000);
  expect(report.txt.error.max).toBeLessThan(1e-7);
  expect(report.poweramp.error.max).toBeLessThan(1e-7);
  const shifted = auditSerialized(result,hz,measured.map(v=>v+2.2),0,48000);
  expect(shifted.poweramp.error.max).toBeCloseTo(2.2,6);
});
