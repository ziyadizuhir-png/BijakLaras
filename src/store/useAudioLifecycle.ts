import { useEffect, type Dispatch, type RefObject } from 'react';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator, clearSmartLoopCache } from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import { abandonNativeAudioFocus } from '../native/index.ts';
import type { Action, AppState } from './appTypes.ts';

export function useAudioLifecycle({
  engineRef,
  sweepGenRef,
  sweepPlayingRef,
  dispatch,
  state,
  t,
  writeMountedRef,
  toastTimerRef,
  flushPendingWrites,
}: {
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  sweepPlayingRef: RefObject<boolean>;
  dispatch: Dispatch<Action>;
  state: AppState;
  t: ReturnType<typeof useI18n>['t'];
  writeMountedRef: RefObject<boolean>;
  toastTimerRef: RefObject<number | null>;
  flushPendingWrites: (automaticRetry?: boolean) => Promise<void>;
}) {

  // Sync OS MediaSession lock-screen controls (play/pause/seek/interruption) back to React state
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setExternalPlaybackListener((isPlaying, currentTimeSec) => {
      if (isPlaying) {
        sweepGenRef.current?.stop();
      } else if (!sweepPlayingRef.current) {
        void abandonNativeAudioFocus();
      }
      dispatch({ type: 'SET_PLAYING', isPlaying });
      dispatch({ type: 'SET_CURRENT_TIME', sec: currentTimeSec });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    });
    return () => {
      engine.setExternalPlaybackListener(null);
    };
  }, [engineRef, sweepGenRef, sweepPlayingRef, dispatch]);

  // Keep lock-screen MediaSession artist subtitle updated with active IEM name
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const iemName = state.activeIem?.name?.trim();
    engine.setMediaArtist(iemName ? `${iemName} · ${t.appName}` : t.appName);
  }, [state.activeIem?.name, t.appName, engineRef]);

  // Poll playback position smoothly while playing
  useEffect(() => {
    if (!state.isPlaying) return;
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine) return;
      dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
      if (state.activeSheet === 'confirm') dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    }, 100);
    return () => window.clearInterval(id);
  }, [state.isPlaying, state.activeSheet, engineRef, dispatch]);

  // Dispose engine & sweep generator cleanly on unmount
  useEffect(() => {
    writeMountedRef.current = true;
    return () => {
      writeMountedRef.current = false;
      if (toastTimerRef.current !== null) {
        // eslint-disable-next-line react-hooks/exhaustive-deps -- Clear the latest timer, not the mount-time value.
        window.clearTimeout(toastTimerRef.current);
      }
      void flushPendingWrites().catch((err) => {
        if (import.meta.env.DEV) {
          console.error('[Bijak Laras] Gagal menulis draf akhir sebelum nyahpasang:', err);
        }
      });
      clearSmartLoopCache();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Dispose the current shared generator.
      sweepGenRef.current?.dispose();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Dispose the current shared engine.
      void engineRef.current?.dispose();
      void abandonNativeAudioFocus();
    };
  }, [flushPendingWrites, engineRef, sweepGenRef, writeMountedRef, toastTimerRef]);
}
