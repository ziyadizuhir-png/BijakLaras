import { recordDiagnostic } from '../diagnostics/log.ts';
import { useEffect, type Dispatch, type RefObject } from 'react';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator } from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import { abandonNativeAudioFocus, subscribeNativeAudioGuard } from '../native/index.ts';
import type { Action, AppState } from './appTypes.ts';

export function useAudioGuard({
  playbackFocusSeqRef,
  engineRef,
  sweepPlayingRef,
  sweepGenRef,
  dispatch,
  showToast,
  toastCopyRef,
  state,
}: {
  playbackFocusSeqRef: RefObject<number>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  sweepPlayingRef: RefObject<boolean>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  dispatch: Dispatch<Action>;
  showToast: (message: string) => void;
  toastCopyRef: RefObject<ReturnType<typeof useI18n>['t']['storeToasts']>;
  state: AppState;
}) {

  // Android AudioGuard: auto-pause music & stop sweep on headphone/DAC unplug or focus loss,
  // and keep the subtle Android-only audio route pill synchronized (no-op on Web/PWA).
  useEffect(() => {
    const handleInterruption = (toastMessage: string, reason: "focus" | "unplug") => {
      playbackFocusSeqRef.current++;
      const engine = engineRef.current;
      const wasActive = sweepPlayingRef.current || Boolean(engine?.getStatus().isPlaying);
      recordDiagnostic('audio.interrupted', { reason, playing: Boolean(engine?.getStatus().isPlaying), sweep: sweepPlayingRef.current, position: engine?.getStatus().currentTimeSec });
      sweepGenRef.current?.stop();
      engine?.pause();
      void abandonNativeAudioFocus();
      dispatch({ type: 'SET_PLAYING', isPlaying: false });
      if (engine) {
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
      }
      if (wasActive) {
        showToast(toastMessage);
      }
    };

    return subscribeNativeAudioGuard({
      onRouteChanged: (route) => {
        dispatch({ type: 'SET_NATIVE_AUDIO_ROUTE', route });
      },
      onBecomingNoisy: () => {
        handleInterruption(toastCopyRef.current.audioUnpluggedToast, "unplug");
      },
      onAudioFocusLost: (event) => {
        handleInterruption(event.permanent ? toastCopyRef.current.audioFocusLostToast : toastCopyRef.current.audioFocusTransientToast, "focus");
      },
    });
  }, [showToast, playbackFocusSeqRef, engineRef, sweepPlayingRef, sweepGenRef, dispatch, toastCopyRef]);

  useEffect(() => {
    if (state.errorMessage) recordDiagnostic('app.error_state');
  }, [state.errorMessage]);
}
