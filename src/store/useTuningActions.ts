import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type {
  ConsolidationMode,
  ExportHardwareConstraints,
  LayerAAxis,
  LayerBFilter,
  LayerBKind,
  PEQFilter,
} from '../types/index.ts';
import {
  computeBaseResponseAtFc,
  createLayerBFilter,
  quantizeLayerA,
  sanitizeExportConstraints,
  type CreateLayerBOverrides,
} from '../dsp/index.ts';
import { BijakLarasAudioEngine, type AuditionMode, type LoudnessMatchMode } from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import type { Action, AppTab, AppState } from './appTypes.ts';
import { saveExportConstraints } from './appState.ts';

export function useTuningActions({
  rankedBusy,
  trackLoadSeqRef,
  setRankedBusy,
  dispatch,
  draftDirtyRef,
  engineRef,
  trimDirtyRef,
  state,
  layer0Filters,
  t,
}: {
  rankedBusy: boolean;
  trackLoadSeqRef: RefObject<number>;
  setRankedBusy: Dispatch<SetStateAction<boolean>>;
  dispatch: Dispatch<Action>;
  draftDirtyRef: RefObject<boolean>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  trimDirtyRef: RefObject<boolean>;
  state: AppState;
  layer0Filters: PEQFilter[];
  t: ReturnType<typeof useI18n>['t'];
}) {

  const setActiveTab = useCallback((tab: AppTab) => {
    if (rankedBusy && tab !== 'laras') {
      trackLoadSeqRef.current++;
      setRankedBusy(false);
    }
    dispatch({ type: 'SET_TAB', tab });
  }, [rankedBusy, trackLoadSeqRef, setRankedBusy, dispatch]);

  const setLayerAField = useCallback((key: LayerAAxis, value: number) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'SET_LAYER_A_FIELD', key, value });
  }, [dispatch, draftDirtyRef]);

  const resetLayerA = useCallback(() => {
    draftDirtyRef.current = true;
    dispatch({ type: 'RESET_LAYER_A' });
  }, [dispatch, draftDirtyRef]);

  const setAuditionMode = useCallback((mode: AuditionMode) => {
    dispatch({ type: 'SET_AUDITION_MODE', mode });
  }, [dispatch]);

  const setLayerBBypassed = useCallback((bypassed: boolean) => {
    dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed });
  }, [dispatch]);

  const setPreview10Band = useCallback((enabled: boolean) => {
    dispatch({ type: 'SET_PREVIEW_10_BAND', enabled });
  }, [dispatch]);

  const setLoudnessMatchMode = useCallback((mode: LoudnessMatchMode) => {
    dispatch({ type: 'SET_LOUDNESS_MATCH_MODE', mode });
  }, [dispatch]);

  const setManualMatchDb = useCallback((db: number) => {
    dispatch({ type: 'SET_MANUAL_MATCH_DB', db });
  }, [dispatch]);

  const pulseBlindSwitchTransition = useCallback(() => {
    engineRef.current?.pulseBlindSwitchTransition();
  }, [engineRef]);

  const applyAuditionRouting = useCallback(
    (routing: {
      auditionMode: AuditionMode;
      layerBBypassed: boolean;
      preview10Band: boolean;
      loudnessMatchMode?: LoudnessMatchMode;
    }) => {
      engineRef.current?.updateRouting(routing);
      dispatch({ type: 'SET_PREVIEW_10_BAND', enabled: routing.preview10Band });
      dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed: routing.layerBBypassed });
      dispatch({ type: 'SET_AUDITION_MODE', mode: routing.auditionMode });
      if (routing.loudnessMatchMode !== undefined) {
        dispatch({ type: 'SET_LOUDNESS_MATCH_MODE', mode: routing.loudnessMatchMode });
      }
    },
    [dispatch, engineRef],
  );

  const setConsolidationMode = useCallback((mode: ConsolidationMode) => {
    dispatch({ type: 'SET_CONSOLIDATION_MODE', mode });
  }, [dispatch]);

  const setExportConstraints = useCallback((constraints: ExportHardwareConstraints) => {
    const sanitized = sanitizeExportConstraints(constraints);
    saveExportConstraints(sanitized);
    dispatch({ type: 'SET_EXPORT_CONSTRAINTS', constraints: sanitized });
  }, [dispatch]);

  const setMasterVolumeNorm = useCallback((norm01: number) => {
    trimDirtyRef.current = true;
    dispatch({ type: 'SET_MASTER_VOLUME_NORM', norm01 });
  }, [dispatch, trimDirtyRef]);

  const setSweepOffsetDb = useCallback((offsetDb: number) => {
    dispatch({ type: 'SET_SWEEP_OFFSET_DB', offsetDb });
  }, [dispatch]);

  const setTrackNormalizeEnabled = useCallback((enabled: boolean) => {
    dispatch({ type: 'SET_TRACK_NORMALIZE', enabled });
  }, [dispatch]);

  const addLayerBFilter = useCallback(
    (kind: LayerBKind, fc: number, overrides?: CreateLayerBOverrides): LayerBFilter | null => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const quantizedA = quantizeLayerA(state.layerA);
        const created = createLayerBFilter(kind, fc, state.layerB.length, {
          id: `layerB-${kind}-${Math.round(fc)}-${Date.now().toString(36)}`,
          tunedAtLayerA: quantizedA,
          tunedBaseDbAtFc: computeBaseResponseAtFc(
            layer0Filters,
            quantizedA,
            fc,
            state.engineStatus.sampleRate,
          ),
          ...overrides,
        });
        draftDirtyRef.current = true;
        dispatch({ type: 'ADD_LAYER_B', filter: created });
        return created;
      } catch (err) {
        const msg = err instanceof Error ? err.message : t.storeToasts.layerBAddError;
        dispatch({ type: 'SET_ERROR', message: msg });
        return null;
      }
    },
    [state.layerB.length, state.layerA, layer0Filters, state.engineStatus.sampleRate, t, dispatch, draftDirtyRef],
  );

  const updateLayerBFilter = useCallback(
    (
      id: string,
      patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled' | 'reSeatVerified'>>,
    ) => {
      draftDirtyRef.current = true;
      dispatch({ type: 'UPDATE_LAYER_B', id, patch });
    },
    [dispatch, draftDirtyRef],
  );

  const toggleLayerBFilter = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'TOGGLE_LAYER_B', id });
  }, [dispatch, draftDirtyRef]);

  const deleteLayerBFilter = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'DELETE_LAYER_B', id });
  }, [dispatch, draftDirtyRef]);

  const setLayerBStrengthPct = useCallback((pct: number) => {
    dispatch({ type: 'SET_LAYER_B_STRENGTH', pct });
  }, [dispatch]);

  const markLayerBReviewed = useCallback(() => {
    draftDirtyRef.current = true;
    dispatch({ type: 'MARK_LAYER_B_REVIEWED' });
  }, [dispatch, draftDirtyRef]);

  const markLayerBFilterReviewed = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'MARK_LAYER_B_REVIEWED', id });
  }, [dispatch, draftDirtyRef]);

  return {
    setActiveTab,
    setLayerAField,
    resetLayerA,
    setAuditionMode,
    setLayerBBypassed,
    setPreview10Band,
    setLoudnessMatchMode,
    setManualMatchDb,
    pulseBlindSwitchTransition,
    applyAuditionRouting,
    setConsolidationMode,
    setExportConstraints,
    setMasterVolumeNorm,
    setSweepOffsetDb,
    setTrackNormalizeEnabled,
    addLayerBFilter,
    updateLayerBFilter,
    toggleLayerBFilter,
    deleteLayerBFilter,
    setLayerBStrengthPct,
    markLayerBReviewed,
    markLayerBFilterReviewed,
  };
}
