import { it,expect } from 'vitest';
import { blindRouteReady,createBlindABSession,getBlindABSlotRouting } from '../blindAB.ts';
import { buildRoutingSnapshot } from '../math.ts';
import { benchmarkFilters } from '../../dsp/accuracy.ts';
import { createLayerBFilter, createLogGrid } from '../../dsp/index.ts';

it('requires a settled tonal route and matched levels in either order',()=>{
  for(const hasBase of [true,false]){
    const trial=createBlindABSession(hasBase,Math.random,5)[0]!;
    for(const slot of ['A','B','A'] as const){
      const route=getBlindABSlotRouting(trial,slot);
      const snap=buildRoutingSnapshot({...route,layer0Filters:hasBase?benchmarkFilters():[],
        layerA:{bass:1,vocal:-2,treble:2},layerBFilters:[createLayerBFilter('peak',6400,0)],
        freqs:createLogGrid(),tuningContext:'compareAB'});
      const status={...snap,blindDeltaDb:snap.branches.layerBBypass.midbandLoudnessDb-
        snap.branches.ief2025Base.midbandLoudnessDb};
      expect(blindRouteReady(status,route.auditionMode)).toBe(true);
      expect(blindRouteReady({...status,blindDeltaDb:.51},route.auditionMode)).toBe(false);
      expect(blindRouteReady({...status,activeBranch:'fullEngine'},route.auditionMode)).toBe(false);
      expect(snap.active.filters.some(f=>f.fc===6400)).toBe(false);
    }
  }
});
