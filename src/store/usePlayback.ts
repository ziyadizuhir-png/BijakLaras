import { prepareTrack, prepareClip, type PreparedTrack } from '../audio/preparedTrack.ts';
import { rankTracks, scanTracks, type ListeningSet } from '../audio/rankedLoops.ts';
import { errorKind, recordDiagnostic } from '../diagnostics/log.ts';
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  analyzeAudioBufferSmartLoops,
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  shiftLoopWindow,
  type SmartLoopWindows,
  resolvePlayTap,
} from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import {
  abandonNativeAudioFocus,
  persistReferenceTrack,
  requestNativeAudioFocus,
  updatePersistedReferenceLoopWindows,
} from '../native/index.ts';
import type { Action, LoopPreset, AppState } from './appTypes.ts';
import { DSP_FREQS } from './appState.ts';

export function usePlayback({
  engineRef,
  rankedBusy,
  state,
  showToast,
  t,
  trackLoadSeqRef,
  setScanProgress,
  setRankedBusy,
  listeningSet,
  preparedTracks,
  dispatch,
  setListeningSet,
  playbackFocusSeqRef,
  sweepGenRef,
  reportStorageError,
  loopEditSeqRef,
  toastCopyRef,
  sweepPlayingRef,
  pendingPlaySeqRef,
}: {
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  rankedBusy: boolean;
  state: AppState;
  showToast: (message: string) => void;
  t: ReturnType<typeof useI18n>['t'];
  trackLoadSeqRef: RefObject<number>;
  setScanProgress: Dispatch<SetStateAction<string>>;
  setRankedBusy: Dispatch<SetStateAction<boolean>>;
  listeningSet: ListeningSet | null;
  preparedTracks: RefObject<WeakMap<File, PreparedTrack>>;
  dispatch: Dispatch<Action>;
  setListeningSet: Dispatch<SetStateAction<ListeningSet | null>>;
  playbackFocusSeqRef: RefObject<number>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  reportStorageError: (actionLabel: string, err: unknown) => void;
  loopEditSeqRef: RefObject<number>;
  toastCopyRef: RefObject<ReturnType<typeof useI18n>['t']['storeToasts']>;
  sweepPlayingRef: RefObject<boolean>;
  pendingPlaySeqRef: RefObject<number | null>;
}) {

  // Session-only playlist. Keep File handles and prepared clips, never a bank
  // of decoded songs. The single-track Android reference remains untouched.
  const selectRankedLoop = useCallback(async (
    category: LoopPreset,
    rank?: number,
    whole = false,
    files?: File[],
    shift?: number,
  ) => {
    const engine = engineRef.current;
    if (!engine || rankedBusy || state.loopAnalyzing || state.activeSheet !== 'none') return;
    if (files && files.length > 3) {
      showToast(t.laras.maxTracks);
      return;
    }
    const seq = ++trackLoadSeqRef.current;
    const current = () => seq === trackLoadSeqRef.current;
    setScanProgress('');
    setRankedBusy(true);
    try {
      let tracks = listeningSet?.tracks;
      if (files) {
        const ctx = await engine.ensureContext();
        tracks = await scanTracks(files, async (file) => {
          setScanProgress(`${files.indexOf(file) + 1}/${files.length}`);
          const data = await file.arrayBuffer();
          const decodeStart = performance.now();
          const buffer = await ctx.decodeAudioData(data);
          recordDiagnostic('audio.decode',{ms:performance.now()-decodeStart});
          const result = await analyzeAudioBufferSmartLoops(buffer, file.name);
          if (current()) {
            const prepStart = performance.now();
            preparedTracks.current.set(file, prepareTrack(ctx, buffer,
              { ...result.windows, full: result.balanced }, DSP_FREQS));
            recordDiagnostic('loop.prepare',{ms:performance.now()-prepStart});
          }
          return result;
        }, current);
        if (!current()) return;
        if (!tracks.length) throw new Error();
        if (tracks.length !== files.length) showToast(t.laras.skippedTracks);
      }
      if (!tracks) return;
      const ranks = files || !listeningSet
        ? { full: 0, bass: 0, vocal: 0, treble: 0 }
        : { ...listeningSet.ranks };
      ranks[category] = rank ?? ranks[category];
      let song = rankTracks(tracks, category)[ranks[category]];
      if (!song || !current()) return;
      const switchStart = performance.now();
      let prepared = preparedTracks.current.get(song.file);
      recordDiagnostic('loop.cache',{hit:!!prepared && shift===undefined && !whole});
      if (!prepared) throw new Error();
      if (shift !== undefined) {
        const win = shiftLoopWindow(song.windows[category], shift, prepared.durationSec);
        const ctx = await engine.ensureContext();
        const data = await song.file.arrayBuffer();
        const decodeStart = performance.now();
        const audio = await ctx.decodeAudioData(data);
        recordDiagnostic('audio.decode',{ms:performance.now()-decodeStart});
        if (!current()) return;
        const clip = prepareClip(ctx, audio, win, DSP_FREQS);
        prepared = { ...prepared, clips: { ...prepared.clips, [category]: clip } };
        preparedTracks.current.set(song.file, prepared);
        const updated = { ...song, windows: { ...song.windows, [category]: win } };
        tracks = tracks.map(item => item === song ? updated : item);
        song = updated;
      }
      const meta = whole
        ? await engine.loadAudioFile(song.file, undefined, current)
        : await engine.activateClip(song.file.name, prepared, category);
      if (!meta || !current()) return;
      dispatch({ type: 'SET_TRACK', track: meta });
      const bytes = tracks.reduce((total,item)=>{
        const entry = preparedTracks.current.get(item.file);
        return total + (entry ? Object.values(entry.clips).reduce((n,c)=>
          n + c.buffer.length*c.buffer.numberOfChannels*4 + (c.weights?.byteLength ?? 0),0) : 0);
      },0);
      recordDiagnostic('loop.switch',{ms:performance.now()-switchStart,tracks:tracks.length,bytes});
      setListeningSet({ tracks, current: song, category, ranks, whole });
      dispatch({ type: 'SET_ERROR', message: null });
      dispatch({ type: 'SET_LOOP_WINDOWS', windows: song.windows, analyzing: false });
      dispatch({ type: 'SET_LOOP_PRESET', preset: whole ? 'full' : category });
      dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    } catch (error) {
      if (!current()) return;
      recordDiagnostic('audio.load_error', { kind: errorKind(error) });
      showToast(t.laras.rankedError);
    } finally {
      if (current()) setRankedBusy(false);
    }
  }, [listeningSet, rankedBusy, state.loopAnalyzing, state.activeSheet, showToast, t, engineRef, trackLoadSeqRef, setScanProgress, setRankedBusy, dispatch, setListeningSet, preparedTracks]);

  const loadAudioFile = useCallback(async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    const seq = ++trackLoadSeqRef.current;
    setScanProgress('');
    setRankedBusy(true);
    let replaced = false;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      // The previous track's pending playback must not start the replacement.
      playbackFocusSeqRef.current++;
      sweepGenRef.current?.stop();
      if (!engine.getStatus().isPlaying) {
        engine.pause();
        void abandonNativeAudioFocus();
      }
      const meta = await engine.loadAudioFile(file, undefined, () => seq === trackLoadSeqRef.current);
      if (!meta || seq !== trackLoadSeqRef.current) return;
      dispatch({ type: 'SET_TRACK', track: meta });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });

      replaced = true;
      setListeningSet(null);
      setRankedBusy(false);
      // Persist reference track silently on Capacitor Android (no-op on Web/PWA)
      const persistPromise = persistReferenceTrack(file, null).catch((err: unknown) => {
        if (seq === trackLoadSeqRef.current) reportStorageError('simpanan trek rujukan', err);
        return false;
      });

      const buffer = engine.getAudioBuffer();
      if (buffer) {
        const analysis = await analyzeAudioBufferSmartLoops(buffer, meta.name);
        if (seq !== trackLoadSeqRef.current) return;
        engine.prepareSpectra(analysis.windows);
        dispatch({ type: 'SET_LOOP_WINDOWS', windows: analysis.windows, analyzing: false });
        // A slow file write may finish after another import or manual loop edit.
        const loopEdit = loopEditSeqRef.current;
        void persistPromise.then((saved) => {
          if (saved && seq === trackLoadSeqRef.current && loopEdit === loopEditSeqRef.current) {
            void updatePersistedReferenceLoopWindows(meta.name, analysis.windows);
          }
        });
      } else {
        dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
      }
    } catch (err) {
      if (seq !== trackLoadSeqRef.current) return;
      recordDiagnostic('audio.load_error', { kind: errorKind(err) });
      const msg = err instanceof Error ? err.message : t.storeToasts.audioLoadError;
      dispatch({ type: 'SET_ERROR', message: msg });
      if (replaced) dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
    } finally {
      if (seq === trackLoadSeqRef.current) setRankedBusy(false);
    }
  }, [t, reportStorageError, engineRef, trackLoadSeqRef, setScanProgress, setRankedBusy, dispatch, setListeningSet, playbackFocusSeqRef, sweepGenRef, loopEditSeqRef]);

  const ensureMusicPlaying = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !state.track) return;
    sweepGenRef.current?.stop();
    if (!engine.getStatus().isPlaying) {
      const focusSeq = ++playbackFocusSeqRef.current;
      const granted = await requestNativeAudioFocus();
      if (!granted || focusSeq !== playbackFocusSeqRef.current) {
        if (!granted && focusSeq === playbackFocusSeqRef.current) {
          showToast(toastCopyRef.current.audioFocusDeniedToast);
        }
        return;
      }
      await engine.play();
      if (focusSeq !== playbackFocusSeqRef.current) {
        engine.pause();
        return;
      }
      dispatch({ type: 'SET_PLAYING', isPlaying: true });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    }
  }, [state.track, showToast, engineRef, dispatch, playbackFocusSeqRef, sweepGenRef, toastCopyRef]);

  // OS media controls must pass through the same focus gate as the Play button.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.externalPlayRequest = () => {
      if (sweepPlayingRef.current) return;
      void ensureMusicPlaying().catch(() => {
        void abandonNativeAudioFocus();
        dispatch({ type: 'SET_ERROR', message: t.storeToasts.audioPlayError });
      });
    };
    return () => { engine.externalPlayRequest = null; };
  }, [ensureMusicPlaying, t, engineRef, dispatch, sweepPlayingRef]);

  const togglePlayPause = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !state.track) return;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      const action = resolvePlayTap({
        isPlaying: state.isPlaying,
        playPending: pendingPlaySeqRef.current === playbackFocusSeqRef.current,
      });
      if (action !== 'play') {
        // A second tap while the first is still awaiting focus must cancel it,
        // not queue a second source: the rendered isPlaying flag has not flipped yet.
        playbackFocusSeqRef.current++;
        pendingPlaySeqRef.current = null;
        engine.pause();
        if (!sweepPlayingRef.current) {
          void abandonNativeAudioFocus();
        }
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
        return;
      }
      {
        sweepGenRef.current?.stop();
        const focusSeq = ++playbackFocusSeqRef.current;
        pendingPlaySeqRef.current = focusSeq;
        try {
          const granted = await requestNativeAudioFocus();
          if (!granted || focusSeq !== playbackFocusSeqRef.current) {
            if (!granted && focusSeq === playbackFocusSeqRef.current) {
              showToast(toastCopyRef.current.audioFocusDeniedToast);
            }
            dispatch({ type: 'SET_PLAYING', isPlaying: false });
            dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
            return;
          }
          await engine.play();
          if (focusSeq !== playbackFocusSeqRef.current) {
            engine.pause();
            return;
          }
          dispatch({ type: 'SET_PLAYING', isPlaying: true });
        } finally {
          if (focusSeq === playbackFocusSeqRef.current) pendingPlaySeqRef.current = null;
        }
      }
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    } catch (err) {
      pendingPlaySeqRef.current = null;
      recordDiagnostic('audio.play_error', { kind: errorKind(err) });
      void abandonNativeAudioFocus();
      const msg = err instanceof Error ? err.message : t.storeToasts.audioPlayError;
      dispatch({ type: 'SET_ERROR', message: msg });
    }
  }, [state.isPlaying, state.track, showToast, t, engineRef, dispatch, playbackFocusSeqRef, sweepGenRef, toastCopyRef, sweepPlayingRef, pendingPlaySeqRef]);

  const seekTrack = useCallback((sec: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(sec);
    dispatch({ type: 'SET_CURRENT_TIME', sec:engine.getCurrentTimeSec() });
  }, [engineRef, dispatch]);

  const selectLoopPreset = useCallback(
    (preset: LoopPreset, options?: { restartFromWindowStart?: boolean }) => {
      const engine = engineRef.current;
      if (!state.track || !engine) {
        showToast(t.laras.smartLoopNeedTrackToast);
        return;
      }
      if (state.loopAnalyzing && preset !== 'full') {
        showToast(t.laras.smartLoopAnalyzingToast);
        return;
      }
      const restart = options?.restartFromWindowStart === true;
      const whole = preset === 'full' && (!listeningSet || listeningSet.whole);
      const win = whole ? { startSec: 0, endSec: null } : state.loopWindows?.[preset];
      if (!win || !engine.setLoopWindow(win.startSec, win.endSec, restart)) return;
      dispatch({ type: 'SET_LOOP_PRESET', preset });
      dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
    },
    [state.track, state.loopAnalyzing, state.loopWindows, listeningSet, showToast, t, engineRef, dispatch],
  );

  const shiftActiveLoopWindow = useCallback(
    (deltaSec: number) => {
      const engine = engineRef.current;
      if (!state.track || !engine || !state.loopWindows || (state.activeLoopPreset === 'full' && (!listeningSet || listeningSet.whole))) {
        return;
      }
      const preset = state.activeLoopPreset;
      if (listeningSet) {
        void selectRankedLoop(preset, undefined, false, undefined, deltaSec);
        return;
      }
      const currentWin = state.loopWindows[preset];
      if (!currentWin) return;
      const shifted = shiftLoopWindow(currentWin, deltaSec, state.track.durationSec);
      const nextWindows: SmartLoopWindows = {
        ...state.loopWindows,
        [preset]: shifted,
      };
      if (!engine.setLoopWindow(shifted.startSec, shifted.endSec)) return;
      dispatch({ type: 'SET_LOOP_WINDOWS', windows: nextWindows, analyzing: false });
      dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
      loopEditSeqRef.current++;
      void updatePersistedReferenceLoopWindows(state.track.name, nextWindows);
    },
    [state.track, state.loopWindows, state.activeLoopPreset, listeningSet, selectRankedLoop, engineRef, dispatch, loopEditSeqRef],
  );

  return {
    selectRankedLoop,
    loadAudioFile,
    ensureMusicPlaying,
    togglePlayPause,
    seekTrack,
    selectLoopPreset,
    shiftActiveLoopWindow,
  };
}
