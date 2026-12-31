import type { ConsolidationMode, LayerAState, PEQFilter } from '../types/index.ts';
import { DEFAULT_LAYER_A } from '../dsp/layerA.ts';

// Resolve the same hardware preview as the PEQ card without mutating the draft.
export function selectPreview(layerA: LayerAState, local: readonly PEQFilter[],
  mode: ConsolidationMode, neutral: boolean) {
  return {
    layerA: neutral ? DEFAULT_LAYER_A : layerA,
    mode: local.some(f => f.enabled && Math.abs(f.gain)>1e-9) ? mode : 'tasteOnly' as const,
  };
}
