import { it,expect } from 'vitest';
import { selectPreview } from '../previewSelection.ts';
import { createLayerBFilter } from '../../dsp/layerB.ts';
it('matches neutral save without losing a draft or playing an empty sweep-only preset',()=>{
  const draft={bass:2,vocal:1,treble:-1};
  const peak=createLayerBFilter('peak',6400,0);
  expect(selectPreview(draft,[peak],'full',true).layerA.bass).toBe(0);
  expect(selectPreview(draft,[peak],'sweepOnly',false).mode).toBe('sweepOnly');
  expect(selectPreview(draft,[{...peak,enabled:false}],'sweepOnly',false)).toEqual({mode:'tasteOnly',layerA:draft});
  expect(draft.bass).toBe(2);
});
