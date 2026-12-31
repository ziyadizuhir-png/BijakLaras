import { it,expect } from 'vitest';
import { buildRoutingSnapshot } from '../math.ts';
import { createLogGrid,EXPORT_HARDWARE_PRESETS } from '../../dsp/index.ts';

it('matches the 1 dB hardware preamp step in preview',()=>{
  const snap=buildRoutingSnapshot({layer0Filters:[],layerA:{bass:2.1,vocal:0,treble:0},
    layerBFilters:[],freqs:createLogGrid(),auditionMode:'tuned',layerBBypassed:false,
    preview10Band:true,constraints:EXPORT_HARDWARE_PRESETS.protocolMicro8});
  expect(snap.active.preampDb).toBe(snap.consolidation.preampDb);
});

import { auditPEQ } from '../../dsp/peqAudit.ts';
import { createLayerBFilter } from '../../dsp/layerB.ts';

it('identifies a missing narrow peak between fitting bins',()=>{
  const peak=createLayerBFilter('peak',6400,0,{gain:-6,q:10});
  const input={layer0Filters:[],layerA:{bass:0,vocal:0,treble:0},layerBFilters:[peak],mode:'full' as const};
  expect(auditPEQ(input,[]).localMax).toBeCloseTo(6,5);
  expect(auditPEQ(input,[peak]).error.max).toBeLessThan(1e-8);
});
