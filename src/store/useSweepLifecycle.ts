import { recordDiagnostic } from '../diagnostics/log.ts';
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { BijakLarasSweepGenerator, type SweepGeneratorState } from '../audio/index.ts';
import { setNativeKeepAwake } from '../native/index.ts';

export function useSweepLifecycle({
  sweepGenRef,
  sweepPlayingRef,
  setSweepState,
  sweepState,
}: {
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  sweepPlayingRef: RefObject<boolean>;
  setSweepState: Dispatch<SetStateAction<SweepGeneratorState>>;
  sweepState: SweepGeneratorState;
}) {

  useEffect(() => {
    const gen = sweepGenRef.current;
    if (!gen) return;
    return gen.subscribe((next) => {
      if (sweepPlayingRef.current !== next.isPlaying) {
        recordDiagnostic(next.isPlaying ? 'sweep.start' : 'sweep.stop');
      }
      sweepPlayingRef.current = next.isPlaying;
      setSweepState(next);
    });
  }, [sweepGenRef, sweepPlayingRef, setSweepState]);

  // Keep Android screen awake during active Peak & Dip sweeps so tones never drop mid-test
  useEffect(() => {
    void setNativeKeepAwake(sweepState.isPlaying);
    return () => {
      if (sweepState.isPlaying) {
        void setNativeKeepAwake(false);
      }
    };
  }, [sweepState.isPlaying]);
}
