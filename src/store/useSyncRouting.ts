import { selectPreview } from '../audio/previewSelection.ts';
import { useEffect, type Dispatch, type RefObject } from 'react';
import type { LayerBFilter, PEQFilter } from '../types/index.ts';
import { type JointSource } from '../dsp/index.ts';
import { BijakLarasAudioEngine, type TuningAudioContext } from '../audio/index.ts';
import type { Action, AppState } from './appTypes.ts';
import { DSP_FREQS } from './appState.ts';

export function useSyncRouting({
  engineRef,
  state,
  effectiveLayerB,
  neutralPreview,
  joint,
  layer0Filters,
  tuningContext,
  dispatch,
}: {
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  state: AppState;
  effectiveLayerB: LayerBFilter[];
  neutralPreview: boolean;
  joint: JointSource | undefined;
  layer0Filters: PEQFilter[];
  tuningContext: TuningAudioContext;
  dispatch: Dispatch<Action>;
}) {
  // Synchronize EQ & routing state to the Web Audio engine atomically (single graph update per change)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;

    const selected = selectPreview(state.layerA,effectiveLayerB,state.consolidationMode,neutralPreview);
    engine.updateRouting({
      eqState: {
        joint,
        layer0Filters,
        layerA: selected.layerA,
        layerBFilters: effectiveLayerB,
        freqs: DSP_FREQS,
      },
      auditionMode: state.auditionMode,
      layerBBypassed: state.layerBBypassed,
      preview10Band: state.preview10Band,
      consolidationMode: selected.mode,
      exportConstraints: state.exportConstraints,
      tuningContext,
      loudnessMatchMode: state.loudnessMatchMode,
      manualMatchDb: state.manualMatchDb,
    });
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, [
    joint,
    layer0Filters,
    state.layerA,
    neutralPreview,
    effectiveLayerB,
    state.auditionMode,
    state.layerBBypassed,
    state.preview10Band,
    state.consolidationMode,
    state.exportConstraints,
    tuningContext,
    state.loudnessMatchMode,
    state.manualMatchDb,
    engineRef, dispatch,
  ]);
}
