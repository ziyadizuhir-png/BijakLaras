import { useCallback, type Dispatch, type RefObject } from 'react';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator } from '../audio/index.ts';
import { abandonNativeAudioFocus } from '../native/index.ts';
import type { Action } from './appTypes.ts';

export function useTransportStops({
  playbackFocusSeqRef,
  sweepGenRef,
  engineRef,
  sweepPlayingRef,
  dispatch,
}: {
  playbackFocusSeqRef: RefObject<number>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  sweepPlayingRef: RefObject<boolean>;
  dispatch: Dispatch<Action>;
}) {

  const stopSweep = useCallback(() => {
    playbackFocusSeqRef.current++;
    sweepGenRef.current?.stop();
    if (!engineRef.current?.getStatus().isPlaying) {
      void abandonNativeAudioFocus();
    }
  }, [playbackFocusSeqRef, sweepGenRef, engineRef]);

  const pauseMusic = useCallback(() => {
    playbackFocusSeqRef.current++;
    const engine = engineRef.current;
    if (!engine) return;
    engine.pause();
    if (!sweepPlayingRef.current) {
      void abandonNativeAudioFocus();
    }
    dispatch({ type: 'SET_PLAYING', isPlaying: false });
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, [playbackFocusSeqRef, engineRef, sweepPlayingRef, dispatch]);

  return {
    stopSweep,
    pauseMusic,
  };
}
