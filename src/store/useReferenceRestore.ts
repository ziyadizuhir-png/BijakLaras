import { useEffect, type Dispatch, type RefObject } from 'react';
import { analyzeAudioBufferSmartLoops, BijakLarasAudioEngine } from '../audio/index.ts';
import { loadPersistedReferenceTrack, updatePersistedReferenceLoopWindows } from '../native/index.ts';
import type { Action } from './appTypes.ts';

export function useReferenceRestore({
  engineRef,
  trackLoadSeqRef,
  dispatch,
}: {
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  trackLoadSeqRef: RefObject<number>;
  dispatch: Dispatch<Action>;
}) {

  // Restore last imported reference track & Smart Loop windows on Capacitor Android
  useEffect(() => {
    let cancelled = false;
    void loadPersistedReferenceTrack().then(async (saved) => {
      if (cancelled || !saved) return;
      const engine = engineRef.current;
      if (!engine || engine.getAudioBuffer() || trackLoadSeqRef.current > 0) return;
      const seq = ++trackLoadSeqRef.current;
      try {
        const meta = await engine.loadAudioFile(saved.file, undefined, () => !cancelled && seq === trackLoadSeqRef.current);
        if (cancelled || !meta || seq !== trackLoadSeqRef.current) return;
        dispatch({ type: 'SET_TRACK', track: meta });
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
        if (saved.loopWindows) {
          engine.prepareSpectra(saved.loopWindows);
          dispatch({ type: 'SET_LOOP_WINDOWS', windows: saved.loopWindows, analyzing: false });
        } else {
          const buffer = engine.getAudioBuffer();
          if (buffer) {
            const analysis = await analyzeAudioBufferSmartLoops(buffer, meta.name);
            if (cancelled || seq !== trackLoadSeqRef.current) return;
            engine.prepareSpectra(analysis.windows);
            dispatch({ type: 'SET_LOOP_WINDOWS', windows: analysis.windows, analyzing: false });
            void updatePersistedReferenceLoopWindows(meta.name, analysis.windows);
          } else {
            dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
          }
        }
      } catch {
        if (!cancelled && seq === trackLoadSeqRef.current) {
          dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
        }
        // Non-fatal: user can re-import a reference track anytime
      }
    });
    return () => {
      cancelled = true;
    };
  }, [engineRef, trackLoadSeqRef, dispatch]);
}
