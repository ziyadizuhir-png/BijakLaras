import { useEffect, type Dispatch, type RefObject } from 'react';
import type { LayerAState, LayerBFilter, PEQFilter } from '../types/index.ts';
import { BijakLarasAudioEngine, sliderToMasterDb } from '../audio/index.ts';
import { sanitizeListeningTrimDb, setSetting, SETTING_KEYS } from '../db/index.ts';
import type { Action, AppState } from './appTypes.ts';
import { DRAFT_DEBOUNCE_MS } from './appState.ts';

export function usePersistSettings({
  draftDirtyRef,
  state,
  pendingDraftRef,
  draftTimerRef,
  flushPendingWrites,
  engineRef,
  trimDirtyRef,
  pendingTrimRef,
  trimTimerRef,
  reportStorageError,
  dispatch,
}: {
  draftDirtyRef: RefObject<boolean>;
  state: AppState;
  pendingDraftRef: RefObject<Map<string, { layer0Filters: PEQFilter[]; draftLayerA: LayerAState; draftLayerB: LayerBFilter[]; tunedAtLayerA: LayerAState | null; }>>;
  draftTimerRef: RefObject<number | null>;
  flushPendingWrites: (automaticRetry?: boolean) => Promise<void>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  trimDirtyRef: RefObject<boolean>;
  pendingTrimRef: RefObject<Map<string, { trimDb: number; }>>;
  trimTimerRef: RefObject<number | null>;
  reportStorageError: (actionLabel: string, err: unknown) => void;
  dispatch: Dispatch<Action>;
}) {

  // Debounced persistence of active IEM draft (Layer 0 / A / B / tunedAtLayerA)
  useEffect(() => {
    if (!draftDirtyRef.current || !state.isHydrated || !state.activeIem.id) return;
    pendingDraftRef.current.set(state.activeIem.id, {
      layer0Filters: state.layer0Filters,
      draftLayerA: state.layerA,
      draftLayerB: state.layerB,
      tunedAtLayerA: state.tunedAtLayerA,
    });

    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
    }
    draftTimerRef.current = window.setTimeout(() => {
      void flushPendingWrites().catch(() => { /* Already reported by the barrier. */ });
    }, DRAFT_DEBOUNCE_MS);
  }, [
    state.isHydrated,
    state.activeIem.id,
    state.layer0Filters,
    state.layerA,
    state.layerB,
    state.tunedAtLayerA,
    flushPendingWrites,
    draftDirtyRef, pendingDraftRef, draftTimerRef,
  ]);

  // Sync Master Volume (engine-only) + debounced isolated listeningTrimDb write
  useEffect(() => {
    engineRef.current?.setMasterVolumeNormalized(state.masterVolumeNorm);

    if (!trimDirtyRef.current || !state.isHydrated || !state.activeIem.id) return;
    const trimDb = sanitizeListeningTrimDb(sliderToMasterDb(state.masterVolumeNorm));
    pendingTrimRef.current.set(state.activeIem.id, { trimDb });

    if (trimTimerRef.current !== null) {
      window.clearTimeout(trimTimerRef.current);
    }
    trimTimerRef.current = window.setTimeout(() => {
      void flushPendingWrites().catch(() => { /* Already reported by the barrier. */ });
    }, DRAFT_DEBOUNCE_MS);
  }, [state.isHydrated, state.activeIem.id, state.masterVolumeNorm, flushPendingWrites, engineRef, trimDirtyRef, pendingTrimRef, trimTimerRef]);

  // Sync & persist Paras Sweep offset
  useEffect(() => {
    engineRef.current?.setSweepTrimOffsetDb(state.sweepOffsetDb);
    if (!state.isHydrated) return;
    void setSetting(SETTING_KEYS.SWEEP_OFFSET_DB, state.sweepOffsetDb).catch((err) =>
      reportStorageError('tetapan Paras Sweep', err),
    );
  }, [state.isHydrated, state.sweepOffsetDb, reportStorageError, engineRef]);

  // Sync & persist Track Loudness Trim toggle
  useEffect(() => {
    const engine = engineRef.current;
    if (engine) {
      engine.setTrackNormalizeEnabled(state.trackNormalizeEnabled);
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    }
    if (!state.isHydrated) return;
    void setSetting(SETTING_KEYS.TRACK_NORMALIZE_ENABLED, state.trackNormalizeEnabled).catch(
      (err) => reportStorageError('tetapan normalisasi lagu', err),
    );
  }, [state.isHydrated, state.trackNormalizeEnabled, reportStorageError, engineRef, dispatch]);
}
