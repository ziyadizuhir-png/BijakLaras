import { selectPreview } from '../audio/previewSelection.ts';
import { prepareTrack, prepareClip, type PreparedTrack } from '../audio/preparedTrack.ts';
import { rankTracks, scanTracks, type ListeningSet } from '../audio/rankedLoops.ts';
import { errorKind, recordDiagnostic } from '../diagnostics/log.ts';
import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  ConsolidationMode,
  ConsolidationResult,
  ExportHardwareConstraints,
  FRCurve,
  LayerAAxis,
  LayerAState,
  LayerBFilter,
  LayerBKind,
  PEQFilter,
  RigType,
} from '../types/index.ts';
import {
  type JointSource,
  computeBaseResponseAtFc,
  consolidatePEQ,
  createLayerBFilter,
  DEFAULT_DF_MODIFIER,
  getTargetReferenceForRig,
  hasAnyStaleLayerBFilter,
  quantizeLayerA,
  resolveBaseTarget,
  sanitizeExportConstraints,
  scaleLayerBFilters,
  type CreateLayerBOverrides,
} from '../dsp/index.ts';
import {
  analyzeAudioBufferSmartLoops,
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  clearSmartLoopCache,
  shiftLoopWindow,
  type AuditionMode,
  type LoudnessMatchMode,
  type SmartLoopWindows,
  type SweepChannelMode,
  type SweepGeneratorState,
  type SweepToneMode,
  type TuningAudioContext,
  resolvePlayTap,
} from '../audio/index.ts';
import { computeTargetChecksum, setSetting, SETTING_KEYS } from '../db/index.ts';
import { releaseFocusWhenIdle } from './playbackFocus.ts';
import { useI18n } from '../i18n/index.tsx';
import {
  abandonNativeAudioFocus,
  loadPersistedReferenceTrack,
  persistReferenceTrack,
  requestNativeAudioFocus,
  setNativeKeepAwake,
  subscribeNativeAudioGuard,
  updatePersistedReferenceLoopWindows,
} from '../native/index.ts';
import type {
  AppTab,
  LoopPreset,
  ActiveSheet,
  NewIemWizardPreset,
  RigMySoundInfo,
  AppStoreContextValue,
} from './appTypes.ts';
import { DSP_FREQS, INITIAL_SWEEP_STATE, saveExportConstraints, initialState } from './appState.ts';
import { computeRigMySoundInfo } from './profileMath.ts';
import { reducer } from './appReducer.ts';

import { usePersistence } from './usePersistence.ts';
import { usePersistSettings } from './usePersistSettings.ts';
import { useIemProfiles } from './useIemProfiles.ts';
import { useSessionExport } from './useSessionExport.ts';

const AppStoreContext = createContext<AppStoreContextValue | null>(null);

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const { t, locale } = useI18n();
  const [state, dispatch] = useReducer(reducer, initialState);
  const [sweepState, setSweepState] = useState<SweepGeneratorState>(INITIAL_SWEEP_STATE);
  const [newIemWizardPreset, setNewIemWizardPreset] = useState<NewIemWizardPreset | null>(null);
  const engineRef = useRef<BijakLarasAudioEngine | null>(null);
  const captureActivePEQ = useCallback(() => engineRef.current?.captureActivePEQ() ?? null, []);
  const sweepGenRef = useRef<BijakLarasSweepGenerator | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [listeningSet, setListeningSet] = useState<ListeningSet | null>(null);
  const preparedTracks = useRef(new WeakMap<File, PreparedTrack>());
  const [scanProgress, setScanProgress] = useState('');
  const [rankedBusy, setRankedBusy] = useState(false);
  const trackLoadSeqRef = useRef<number>(0);
  const loopEditSeqRef = useRef(0);
  const playbackFocusSeqRef = useRef<number>(0);
  // Pending Play belongs to one focus generation; invalidation also makes the
  // next tap a fresh Play rather than a cancellation of the obsolete request.
  const pendingPlaySeqRef = useRef<number | null>(null);

  // Debounced IndexedDB persistence refs (draft vs isolated listeningTrimDb)
  const draftDirtyRef = useRef<boolean>(false);
  const draftTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef(new Map<string, {
    layer0Filters: PEQFilter[];
    draftLayerA: LayerAState;
    draftLayerB: LayerBFilter[];
    tunedAtLayerA: LayerAState | null;
  }>());

  const trimDirtyRef = useRef<boolean>(false);
  const trimTimerRef = useRef<number | null>(null);
  const pendingTrimRef = useRef(new Map<string, { trimDb: number }>());
  const writeBarrierRef = useRef<Promise<void> | null>(null);
  const writeRetryTimerRef = useRef<number | null>(null);
  const writeRetryCountRef = useRef(0);
  const writeMountedRef = useRef(true);
  const pendingWriteErrorRef = useRef<string | null>(null);

  if (!engineRef.current) {
    engineRef.current = new BijakLarasAudioEngine();
  }
  if (!sweepGenRef.current) {
    sweepGenRef.current = new BijakLarasSweepGenerator(engineRef.current);
  }

  const sweepPlayingRef = useRef<boolean>(false);
  const toastCopyRef = useRef(t.storeToasts);
  toastCopyRef.current = t.storeToasts;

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
  }, []);

  // Keep Android screen awake during active Peak & Dip sweeps so tones never drop mid-test
  useEffect(() => {
    void setNativeKeepAwake(sweepState.isPlaying);
    return () => {
      if (sweepState.isPlaying) {
        void setNativeKeepAwake(false);
      }
    };
  }, [sweepState.isPlaying]);

  const showToast = useCallback((message: string) => {
    dispatch({ type: 'SET_TOAST', message });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      dispatch({ type: 'SET_TOAST', message: null });
      toastTimerRef.current = null;
    }, 2600);
  }, []);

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
  }, [showToast]);

  useEffect(() => {
    if (state.errorMessage) recordDiagnostic('app.error_state');
  }, [state.errorMessage]);

  const clearError = useCallback(() => {
    dispatch({ type: 'SET_ERROR', message: null });
  }, []);

  const {
    reportStorageError,
    flushPendingWrites,
    hydrateFromDb,
  } = usePersistence({
    dispatch,
    draftDirtyRef,
    trimDirtyRef,
    draftTimerRef,
    trimTimerRef,
    writeRetryTimerRef,
    writeBarrierRef,
    writeRetryCountRef,
    pendingDraftRef,
    pendingTrimRef,
    pendingWriteErrorRef,
    writeMountedRef,
    engineRef,
  });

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
  }, []);

  const activeTargetRef = useMemo(
    () => getTargetReferenceForRig(state.targetRegistry, state.activeIem.rigType),
    [state.targetRegistry, state.activeIem.rigType],
  );
  const activeTargetChecksum = useMemo(
    () =>
      activeTargetRef.isPlaceholder
        ? null
        : computeTargetChecksum(activeTargetRef.curve, activeTargetRef.targetKind),
    [activeTargetRef],
  );
  const hasRealDfForActiveRig = !activeTargetRef.isPlaceholder;
  const isBaseTargetActive = state.activeIem.rawFR !== null && !activeTargetRef.isPlaceholder;
  const layer0Filters = state.layer0Filters;
  const hasLayer0Active = layer0Filters.length > 0;

  const layerBStale = useMemo(
    () =>
      hasAnyStaleLayerBFilter(
        state.layerB,
        state.layerA,
        state.tunedAtLayerA ?? undefined,
        1.0,
        {
          layer0Filters,
          sampleRate: state.engineStatus.sampleRate,
        },
      ),
    [state.layerB, state.tunedAtLayerA, state.layerA, layer0Filters, state.engineStatus.sampleRate],
  );

  const effectiveLayerB = useMemo(
    () => scaleLayerBFilters(state.layerB, state.layerBStrengthPct),
    [state.layerB, state.layerBStrengthPct],
  );

  // Context-aware loudness matching:
  //  - 'compareAB' when Confirm/Blind sheet is open (engages Auto/Off/Manual A/B matching)
  //  - 'liveLaras' on Laras/Peak&Dip (keeps vocals rock-steady while dragging sliders)
  const tuningContext: TuningAudioContext =
    state.activeSheet === 'confirm' ? 'compareAB' : 'liveLaras';

  // A Joint Fit belongs to this particular measurement and starting reference.
  // Never guess a missing historical My Sound target from the current profile.
  const { rawFR, startingTarget, startingMode } = state.activeIem;
  const jointSource = useMemo<JointSource | undefined>(() => {
    if (!rawFR || activeTargetRef.isPlaceholder || rawFR.rigType !== activeTargetRef.rigType ||
        (startingMode === 'mySound' && !startingTarget)) return undefined;
    const reference = resolveBaseTarget(activeTargetRef, DEFAULT_DF_MODIFIER, state.engineStatus.sampleRate);
    if (startingTarget && (startingTarget.rigType !== rawFR.rigType ||
        startingTarget.freqs.length !== rawFR.freqs.length ||
        !startingTarget.freqs.every((f, i) => f === rawFR.freqs[i]))) return undefined;
    const target = startingTarget
      ? { ...reference, freqs: rawFR.freqs, spl: Float64Array.from(startingTarget.targetDb) }
      : reference;
    return { raw: rawFR, target };
  }, [rawFR, startingTarget, startingMode, activeTargetRef, state.engineStatus.sampleRate]);
  const [matchedMeasurement, setMatchedMeasurement] = useState<FRCurve>();
  const joint = matchedMeasurement === rawFR ? undefined : jointSource;
  const jointControl = useMemo(() => jointSource ? {
    source: joint,
    select: (enabled: boolean) => setMatchedMeasurement(enabled ? undefined : jointSource.raw),
  } : undefined, [jointSource, joint]);

  const [saveAsNeutralChoice,setSaveAsNeutralChoice] = useState(false);
  // Deferred EQ inputs for reactive PEQ consolidation so slider drags stay smooth
  const deferredLayerA = useDeferredValue(state.layerA);
  const deferredLayerB = useDeferredValue(effectiveLayerB);

  // Reactive hardware-aware Personal PEQ consolidation (NEVER depends on masterVolumeNorm or listeningTrimDb!)
  const consolidationResult = useMemo<ConsolidationResult>(() => {
    const selected = selectPreview(deferredLayerA, deferredLayerB, state.consolidationMode,
      state.activeSheet === 'confirm' && saveAsNeutralChoice);
    return consolidatePEQ({
      joint,
      layer0Filters,
      layerA: selected.layerA,
      layerBFilters: deferredLayerB,
      freqs: DSP_FREQS,
      mode: selected.mode,
      constraints: state.exportConstraints,
      sampleRate: state.engineStatus.sampleRate,
    });
  }, [
    joint,
    layer0Filters,
    deferredLayerA,
    deferredLayerB,
    state.activeSheet,
    saveAsNeutralChoice,
    state.consolidationMode,
    state.exportConstraints,
    state.engineStatus.sampleRate,
  ]);

  const neutralPreview = state.activeSheet === 'confirm' && saveAsNeutralChoice && state.preview10Band;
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
  ]);

  usePersistSettings({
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
  });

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
  }, []);

  // Keep lock-screen MediaSession artist subtitle updated with active IEM name
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const iemName = state.activeIem?.name?.trim();
    engine.setMediaArtist(iemName ? `${iemName} · ${t.appName}` : t.appName);
  }, [state.activeIem?.name, t.appName]);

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
  }, [state.isPlaying, state.activeSheet]);

  // Dispose engine & sweep generator cleanly on unmount
  useEffect(() => {
    writeMountedRef.current = true;
    return () => {
      writeMountedRef.current = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      void flushPendingWrites().catch((err) => {
        if (import.meta.env.DEV) {
          console.error('[Bijak Laras] Gagal menulis draf akhir sebelum nyahpasang:', err);
        }
      });
      clearSmartLoopCache();
      sweepGenRef.current?.dispose();
      void engineRef.current?.dispose();
      void abandonNativeAudioFocus();
    };
  }, [flushPendingWrites]);

  const stopSweep = useCallback(() => {
    playbackFocusSeqRef.current++;
    sweepGenRef.current?.stop();
    if (!engineRef.current?.getStatus().isPlaying) {
      void abandonNativeAudioFocus();
    }
  }, []);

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
  }, []);

  const setActiveSheet = useCallback(
    (sheet: ActiveSheet) => {
      if (rankedBusy && sheet !== 'none') {
        trackLoadSeqRef.current++;
        setRankedBusy(false);
      }
      if (sheet === 'peakDip' && state.activeSheet !== 'peakDip') {
        // Safety: always reset sweep level offset to 0 dB whenever a new Peak & Dip session begins
        engineRef.current?.resetSweepTrimOffset();
        dispatch({ type: 'SET_SWEEP_OFFSET_DB', offsetDb: 0 });
      }
      if (state.activeSheet === 'peakDip' && sheet !== 'peakDip') {
        playbackFocusSeqRef.current++;
        sweepGenRef.current?.stop();
        if (engineRef.current) {
          engineRef.current.setRefinementHeadroomLock(false);
          engineRef.current.releaseTunedSweepLock(true);
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        dispatch({ type: 'RELEASE_SWEEP_LOCK' });
        // The sweep owned the focus request. Closing the sheet without handing it
        // back leaves Android ducking other media until the app exits.
        releaseFocusWhenIdle({
          musicPlaying: Boolean(engineRef.current?.getStatus().isPlaying),
          abandon: abandonNativeAudioFocus,
        });
      }
      if (state.activeSheet === 'confirm' && sheet !== 'confirm') {
        setSaveAsNeutralChoice(false);
        dispatch({ type: 'SET_AUDITION_MODE', mode: 'tuned' });
      }
      dispatch({ type: 'SET_SHEET', sheet });
    },
    [state.activeSheet, rankedBusy],
  );

  const setActiveMySoundRig = useCallback(
    (rigType: RigType) => {
      dispatch({ type: 'SET_MY_SOUND_RIG', rigType });
      void setSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, rigType).catch((err) =>
        reportStorageError('pilihan rig My Sound', err),
      );
    },
    [reportStorageError],
  );

  const getMySoundForRig = useCallback(
    (rigType: RigType): RigMySoundInfo => {
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      return computeRigMySoundInfo(state.sessions, state.targetRegistry, rigType, sr);
    },
    [state.sessions, state.targetRegistry],
  );

  const openNewIemWizard = useCallback((preset?: NewIemWizardPreset) => {
    setNewIemWizardPreset(
      preset ?? {
        rigType: state.activeIem.rigType,
        startingMode: 'ief2025',
      },
    );
    dispatch({ type: 'SET_TAB', tab: 'iem' });
  }, [state.activeIem.rigType]);

  const clearNewIemWizardPreset = useCallback(() => {
    setNewIemWizardPreset(null);
  }, []);

  const {
    selectIem,
    saveIemRecord,
    deleteIemRecord,
    deleteSessionRecord,
    importCustomDFFile,
    removeCustomTarget,
  } = useIemProfiles({
    playbackFocusSeqRef,
    flushPendingWrites,
    sweepGenRef,
    engineRef,
    dispatch,
    state,
    reportStorageError,
    t,
    showToast,
  });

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
  }, [listeningSet, rankedBusy, state.loopAnalyzing, state.activeSheet, showToast, t]);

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
  }, [t, reportStorageError]);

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
  }, [state.track, showToast]);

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
  }, [ensureMusicPlaying, t]);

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
  }, [state.isPlaying, state.track, showToast, t]);

  const seekTrack = useCallback((sec: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(sec);
    dispatch({ type: 'SET_CURRENT_TIME', sec:engine.getCurrentTimeSec() });
  }, []);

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
    [state.track, state.loopAnalyzing, state.loopWindows, listeningSet, showToast, t],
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
    [state.track, state.loopWindows, state.activeLoopPreset, listeningSet, selectRankedLoop],
  );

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
    [state.isPlaying, state.auditionMode, showToast, t],
  );

  const setSweepFrequency = useCallback((fcHz: number) => {
    sweepGenRef.current?.setFrequency(fcHz);
  }, []);

  const setSweepToneMode = useCallback((mode: SweepToneMode) => {
    sweepGenRef.current?.setToneMode(mode);
  }, []);

  const setSweepChannelMode = useCallback((mode: SweepChannelMode) => {
    sweepGenRef.current?.setChannelMode(mode);
  }, []);

  const setSweepNeighborActive = useCallback((active: boolean) => {
    sweepGenRef.current?.setNeighborActive(active);
  }, []);

  const setSweepNeighborBounds = useCallback((startHz: number | null, endHz: number | null) => {
    sweepGenRef.current?.setNeighborBounds(startHz, endHz);
  }, []);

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
  }, []);

  const setActiveTab = useCallback((tab: AppTab) => {
    if (rankedBusy && tab !== 'laras') {
      trackLoadSeqRef.current++;
      setRankedBusy(false);
    }
    dispatch({ type: 'SET_TAB', tab });
  }, [rankedBusy]);

  const setLayerAField = useCallback((key: LayerAAxis, value: number) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'SET_LAYER_A_FIELD', key, value });
  }, []);

  const resetLayerA = useCallback(() => {
    draftDirtyRef.current = true;
    dispatch({ type: 'RESET_LAYER_A' });
  }, []);

  const setAuditionMode = useCallback((mode: AuditionMode) => {
    dispatch({ type: 'SET_AUDITION_MODE', mode });
  }, []);

  const setLayerBBypassed = useCallback((bypassed: boolean) => {
    dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed });
  }, []);

  const setPreview10Band = useCallback((enabled: boolean) => {
    dispatch({ type: 'SET_PREVIEW_10_BAND', enabled });
  }, []);

  const setLoudnessMatchMode = useCallback((mode: LoudnessMatchMode) => {
    dispatch({ type: 'SET_LOUDNESS_MATCH_MODE', mode });
  }, []);

  const setManualMatchDb = useCallback((db: number) => {
    dispatch({ type: 'SET_MANUAL_MATCH_DB', db });
  }, []);

  const pulseBlindSwitchTransition = useCallback(() => {
    engineRef.current?.pulseBlindSwitchTransition();
  }, []);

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
    [],
  );

  const setConsolidationMode = useCallback((mode: ConsolidationMode) => {
    dispatch({ type: 'SET_CONSOLIDATION_MODE', mode });
  }, []);

  const setExportConstraints = useCallback((constraints: ExportHardwareConstraints) => {
    const sanitized = sanitizeExportConstraints(constraints);
    saveExportConstraints(sanitized);
    dispatch({ type: 'SET_EXPORT_CONSTRAINTS', constraints: sanitized });
  }, []);

  const setMasterVolumeNorm = useCallback((norm01: number) => {
    trimDirtyRef.current = true;
    dispatch({ type: 'SET_MASTER_VOLUME_NORM', norm01 });
  }, []);

  const setSweepOffsetDb = useCallback((offsetDb: number) => {
    dispatch({ type: 'SET_SWEEP_OFFSET_DB', offsetDb });
  }, []);

  const setTrackNormalizeEnabled = useCallback((enabled: boolean) => {
    dispatch({ type: 'SET_TRACK_NORMALIZE', enabled });
  }, []);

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
    [state.layerB.length, state.layerA, layer0Filters, state.engineStatus.sampleRate, t],
  );

  const updateLayerBFilter = useCallback(
    (
      id: string,
      patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled' | 'reSeatVerified'>>,
    ) => {
      draftDirtyRef.current = true;
      dispatch({ type: 'UPDATE_LAYER_B', id, patch });
    },
    [],
  );

  const toggleLayerBFilter = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'TOGGLE_LAYER_B', id });
  }, []);

  const deleteLayerBFilter = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'DELETE_LAYER_B', id });
  }, []);

  const setLayerBStrengthPct = useCallback((pct: number) => {
    dispatch({ type: 'SET_LAYER_B_STRENGTH', pct });
  }, []);

  const markLayerBReviewed = useCallback(() => {
    draftDirtyRef.current = true;
    dispatch({ type: 'MARK_LAYER_B_REVIEWED' });
  }, []);

  const markLayerBFilterReviewed = useCallback((id: string) => {
    draftDirtyRef.current = true;
    dispatch({ type: 'MARK_LAYER_B_REVIEWED', id });
  }, []);

  const {
    saveConfirmedSession,
    exportBackup,
    applyBackupRestore,
    resetAllAppData,
  } = useSessionExport({
    state,
    showToast,
    t,
    flushPendingWrites,
    engineRef,
    effectiveLayerB,
    joint,
    layer0Filters,
    activeTargetRef,
    activeTargetChecksum,
    reportStorageError,
    dispatch,
    locale,
    playbackFocusSeqRef,
    sweepGenRef,
    hydrateFromDb,
    trackLoadSeqRef,
    setListeningSet,
    setRankedBusy,
  });

  const value = useMemo<AppStoreContextValue>(
    () => ({
      checkDevice: async () => {
        if (!engineRef.current) throw new Error('Inactive engine');
        return engineRef.current.checkDevice();
      },
      captureActivePEQ,
      captureMusicPath: () => engineRef.current?.captureMusicPath() ?? null,
      state,
      sweepState,
      dspFreqs: DSP_FREQS,
      activeTargetRef,
      activeTargetChecksum,
      layer0Filters,
      effectiveLayerB,
      hasRealDfForActiveRig,
      isBaseTargetActive,
      hasLayer0Active,
      layerBStale,
      consolidationResult,
      jointControl,
      newIemWizardPreset,
      getMySoundForRig,
      openNewIemWizard,
      clearNewIemWizardPreset,
      setActiveTab,
      setActiveSheet,
      setActiveMySoundRig,
      selectIem,
      saveIemRecord,
      deleteIemRecord,
      deleteSessionRecord,
      importCustomDFFile,
      removeCustomTarget,
      setLayerAField,
      resetLayerA,
      addLayerBFilter,
      updateLayerBFilter,
      toggleLayerBFilter,
      deleteLayerBFilter,
      setLayerBStrengthPct,
      markLayerBReviewed,
      markLayerBFilterReviewed,
      setAuditionMode,
      setLayerBBypassed,
      saveAsNeutralChoice,
      setSaveAsNeutralChoice,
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
      selectLoopPreset,
      shiftActiveLoopWindow,
      flushPendingWrites,
      listeningSet,
      rankedBusy,
      scanProgress,
      selectRankedLoop,
      loadAudioFile,
      togglePlayPause,
      ensureMusicPlaying,
      pauseMusic,
      seekTrack,
      startSweep,
      stopSweep,
      setSweepFrequency,
      setSweepToneMode,
      setSweepChannelMode,
      setSweepNeighborActive,
      setSweepNeighborBounds,
      setRefinementHeadroomLock,
      saveConfirmedSession,
      exportBackup,
      applyBackupRestore,
      resetAllAppData,
      showToast,
      clearError,
    }),
    [
      state,
      sweepState,
      activeTargetRef,
      activeTargetChecksum,
      layer0Filters,
      effectiveLayerB,
      hasRealDfForActiveRig,
      isBaseTargetActive,
      hasLayer0Active,
      layerBStale,
      consolidationResult,
      jointControl,
      newIemWizardPreset,
      getMySoundForRig,
      openNewIemWizard,
      clearNewIemWizardPreset,
      setActiveTab,
      setActiveSheet,
      setActiveMySoundRig,
      selectIem,
      saveIemRecord,
      deleteIemRecord,
      deleteSessionRecord,
      importCustomDFFile,
      removeCustomTarget,
      setLayerAField,
      resetLayerA,
      addLayerBFilter,
      updateLayerBFilter,
      toggleLayerBFilter,
      deleteLayerBFilter,
      setLayerBStrengthPct,
      markLayerBReviewed,
      markLayerBFilterReviewed,
      setAuditionMode,
      setLayerBBypassed,
      saveAsNeutralChoice,
      setSaveAsNeutralChoice,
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
      selectLoopPreset,
      shiftActiveLoopWindow,
      flushPendingWrites,
      listeningSet,
      rankedBusy,
      scanProgress,
      selectRankedLoop,
      loadAudioFile,
      togglePlayPause,
      ensureMusicPlaying,
      pauseMusic,
      seekTrack,
      startSweep,
      stopSweep,
      setSweepFrequency,
      setSweepToneMode,
      setSweepChannelMode,
      setSweepNeighborActive,
      setSweepNeighborBounds,
      setRefinementHeadroomLock,
      saveConfirmedSession,
      exportBackup,
      applyBackupRestore,
      resetAllAppData,
      showToast,
      clearError,
      captureActivePEQ,
    ],
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStoreContextValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) {
    throw new Error('useAppStore mesti digunakan di dalam AppStoreProvider.');
  }
  return ctx;
}

export type { AppTab, LoopPreset, ActiveSheet, NewIemWizardPreset, RigMySoundInfo, ActiveIemState, SaveIemInput, SaveSessionInput, AppState, AppStoreContextValue } from './appTypes.ts';
