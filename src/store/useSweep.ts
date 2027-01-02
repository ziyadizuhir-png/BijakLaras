import { errorKind, recordDiagnostic } from '../diagnostics/log.ts';
import { useCallback, type Dispatch, type RefObject } from 'react';
import {
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  type SweepChannelMode,
  type SweepToneMode,
} from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import { abandonNativeAudioFocus, requestNativeAudioFocus } from '../native/index.ts';
import type { Action, AppState } from './appTypes.ts';

export function useSweep({
  engineRef,
  sweepGenRef,
  state,
  dispatch,
  pendingPlaySeqRef,
  playbackFocusSeqRef,
  showToast,
  toastCopyRef,
  t,
}: {
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  state: AppState;
  dispatch: Dispatch<Action>;
  pendingPlaySeqRef: RefObject<number | null>;
  playbackFocusSeqRef: RefObject<number>;
  showToast: (message: string) => void;
  toastCopyRef: RefObject<ReturnType<typeof useI18n>['t']['storeToasts']>;
  t: ReturnType<typeof useI18n>['t'];
}) {

  const startSweep = useCallback(
    async (fcHz?: number, toneMode?: SweepToneMode) => {
      const engine = engineRef.current;
      const gen = sweepGenRef.current;
      if (!engine || !gen) return;
      const prevAuditionMode = state.auditionMode;
      const prevHeadroomLocked = engine.isRefinementHeadroomLocked();
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        if (state.isPlaying || pendingPlaySeqRef.current === playbackFocusSeqRef.current) {
          engine.pause();
          dispatch({ type: 'SET_PLAYING', isPlaying: false });
        }
        const focusSeq = ++playbackFocusSeqRef.current;
        const granted = await requestNativeAudioFocus();
        if (focusSeq !== playbackFocusSeqRef.current) return;
        if (!granted) {
          showToast(toastCopyRef.current.audioFocusDeniedToast);
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
          return;
        }
        // Only the current grant may change the sweep routing.
        engine.engageTunedSweepLock(true);
        dispatch({ type: 'ENGAGE_SWEEP_LOCK' });
        await gen.start(fcHz, toneMode);
        if (focusSeq !== playbackFocusSeqRef.current) return;
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
      } catch (err) {
        gen.stop();
        void abandonNativeAudioFocus();
        engine.releaseTunedSweepLock(true);
        engine.updateRouting({ auditionMode: prevAuditionMode });
        engine.setRefinementHeadroomLock(prevHeadroomLocked, true);
        dispatch({ type: 'RELEASE_SWEEP_LOCK' });
        dispatch({ type: 'SET_AUDITION_MODE', mode: prevAuditionMode });
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
        recordDiagnostic('sweep.error', { kind: errorKind(err) });
        const msg = err instanceof Error ? err.message : t.storeToasts.sweepStartError;
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.isPlaying, state.auditionMode, showToast, t, engineRef, sweepGenRef, dispatch, pendingPlaySeqRef, playbackFocusSeqRef, toastCopyRef],
  );

  const setSweepFrequency = useCallback((fcHz: number) => {
    sweepGenRef.current?.setFrequency(fcHz);
  }, [sweepGenRef]);

  const setSweepToneMode = useCallback((mode: SweepToneMode) => {
    sweepGenRef.current?.setToneMode(mode);
  }, [sweepGenRef]);

  const setSweepChannelMode = useCallback((mode: SweepChannelMode) => {
    sweepGenRef.current?.setChannelMode(mode);
  }, [sweepGenRef]);

  const setSweepNeighborActive = useCallback((active: boolean) => {
    sweepGenRef.current?.setNeighborActive(active);
  }, [sweepGenRef]);

  const setSweepNeighborBounds = useCallback((startHz: number | null, endHz: number | null) => {
    sweepGenRef.current?.setNeighborBounds(startHz, endHz);
  }, [sweepGenRef]);

  const setRefinementHeadroomLock = useCallback((locked: boolean) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (locked) {
      dispatch({ type: 'SET_CONSOLIDATION_MODE', mode: 'full' });
      dispatch({ type: 'SET_PREVIEW_10_BAND', enabled: true });
      dispatch({ type: 'SET_AUDITION_MODE', mode: 'tuned' });
    }
    engine.setRefinementHeadroomLock(locked, true);
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, [engineRef, dispatch]);

  return {
    startSweep,
    setSweepFrequency,
    setSweepToneMode,
    setSweepChannelMode,
    setSweepNeighborActive,
    setSweepNeighborBounds,
    setRefinementHeadroomLock,
  };
}
