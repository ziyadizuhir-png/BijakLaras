import { selectPreview } from '../audio/previewSelection.ts';
import { exportMessage } from '../utils/fileExport.ts';
import { prepareTrack, prepareClip, type PreparedTrack } from '../audio/preparedTrack.ts';
import { rankTracks, scanTracks, type ListeningSet } from '../audio/rankedLoops.ts';
import { errorKind, recordDiagnostic } from '../diagnostics/log.ts';
import { createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { ConfirmedPEQSnapshot, ConsolidationMode, ConsolidationResult, ExportHardwareConstraints, FRCurve, LayerAAxis, LayerAState, LayerBFilter, LayerBKind, PEQFilter, RigType, TargetKind } from '../types/index.ts';
import { fitAutoEQ, type JointSource, computeBaseResponseAtFc, consolidatePEQ, createLayerBFilter, DEFAULT_DF_MODIFIER, DEFAULT_LAYER_A, getTargetReferenceForRig, hasAnyStaleLayerBFilter, parseCustomDFTarget, PEQ_CONSOLIDATOR_VERSION, quantizeLayerA, resolveBaseTarget, sanitizeExportConstraints, scaleLayerBFilters, type CreateLayerBOverrides, type StartingBaseMode } from '../dsp/index.ts';
import { analyzeAudioBufferSmartLoops, BijakLarasAudioEngine, BijakLarasSweepGenerator, clampSweepOffsetDb, clearSmartLoopCache, masterDbToSlider, shiftLoopWindow, sliderToMasterDb, type AuditionMode, type LoudnessMatchMode, type SmartLoopWindows, type SweepChannelMode, type SweepGeneratorState, type SweepToneMode, type TuningAudioContext, resolvePlayTap } from '../audio/index.ts';
import { computeTargetChecksum, deleteCustomTarget, deleteIEM, deleteSession, deserializeFRCurve, downloadBackupJson, exportBackupPayload, getDefaultDatabase, getSetting, listCustomTargets, listIEMs, listSessions, resetAllData, sanitizeListeningTrimDb, saveConfirmedSessionTx, serializeFRCurve, setSetting, SETTING_KEYS, updateIEMDraft, updateIEMListeningTrim, upsertCustomTarget, upsertIEM, type BijakLarasBackup, type CustomTargetRecord, type IEMRecord, type RestoreMode, type SessionRecord } from '../db/index.ts';
import { releaseFocusWhenIdle } from './playbackFocus.ts';
import { useI18n } from '../i18n/index.tsx';
import { abandonNativeAudioFocus, clearNativeDatabaseMirror, clearPersistedReferenceTrack, loadPersistedReferenceTrack, mirrorDatabaseToNativeStorage, persistReferenceTrack, recoverDatabaseFromNativeMirrorIfEmpty, requestNativeAudioFocus, restoreUserBackup, setNativeKeepAwake, subscribeNativeAudioGuard, updatePersistedReferenceLoopWindows } from '../native/index.ts';
import type { AppTab, LoopPreset, ActiveSheet, NewIemWizardPreset, RigMySoundInfo, SaveIemInput, SaveSessionInput, AppStoreContextValue } from './appTypes.ts';
import { DEFAULT_MASTER_VOLUME_NORM, DEFAULT_LISTENING_TRIM_DB, DSP_FREQS, DRAFT_DEBOUNCE_MS, WRITE_RETRY_DELAYS_MS, INITIAL_SWEEP_STATE, EMPTY_ACTIVE_IEM, saveExportConstraints, initialState } from './appState.ts';
import { normalizeActiveDraftLayerA, buildRegistryFromCustomTargets, computeRigMySoundInfo, computeLayer0ForFR } from './profileMath.ts';
import { reducer } from './appReducer.ts';
import { formatStorageWriteError } from './storageErrors.ts';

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

  const reportStorageError = useCallback((actionLabel: string, err: unknown) => {
    dispatch({ type: 'SET_ERROR', message: formatStorageWriteError(actionLabel, err) });
  }, []);

  const flushPendingWrites = useCallback((automaticRetry = false): Promise<void> => {
    draftDirtyRef.current = false;
    trimDirtyRef.current = false;

    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (trimTimerRef.current !== null) {
      window.clearTimeout(trimTimerRef.current);
      trimTimerRef.current = null;
    }

    if (writeRetryTimerRef.current !== null) {
      window.clearTimeout(writeRetryTimerRef.current);
      writeRetryTimerRef.current = null;
    }
    if (writeBarrierRef.current) return writeBarrierRef.current;

    // A fresh edit or explicit flush starts a new bounded retry sequence.
    if (!automaticRetry) writeRetryCountRef.current = 0;

    const drafts = pendingDraftRef.current;
    const trims = pendingTrimRef.current;
    const persist = async <T,>(queue: Map<string, T>, id: string, edit: T, write: () => Promise<void>, label: string) => {
      try {
        await write();
        // Do not remove a newer edit that arrived during this write.
        if (queue.get(id) === edit) queue.delete(id);
      } catch (err) {
        const message = formatStorageWriteError(label, err);
        pendingWriteErrorRef.current = message;
        dispatch({ type: 'SET_ERROR', message });
        throw err;
      }
    };
    // Timers and explicit flushes share the same result, including any failure.
    const barrier = Promise.resolve().then(async () => {
      try {
        while (drafts.size || trims.size) {
          const results = await Promise.allSettled([
            ...Array.from(drafts, ([id, draft]) =>
              persist(drafts, id, draft, () => updateIEMDraft(id, draft), 'draf IEM')),
            ...Array.from(trims, ([id, trim]) =>
              persist(trims, id, trim, () => updateIEMListeningTrim(id, trim.trimDb), 'paras kelantangan IEM')),
          ]);
          const failure = results.find((result) => result.status === 'rejected');
          if (failure) throw failure.reason;
        }
        if (pendingWriteErrorRef.current !== null) {
          dispatch({ type: 'CLEAR_ERROR_IF_MATCH', message: pendingWriteErrorRef.current });
          pendingWriteErrorRef.current = null;
        }
        writeRetryCountRef.current = 0;
      } catch (err) {
        // Reject this attempt immediately (including explicit save/update barriers).
        // Retain the latest queued edits and retry later, without an infinite loop.
        const delay = WRITE_RETRY_DELAYS_MS[writeRetryCountRef.current];
        if (writeMountedRef.current && delay !== undefined) {
          writeRetryCountRef.current++;
          writeRetryTimerRef.current = window.setTimeout(() => {
            writeRetryTimerRef.current = null;
            void flushPendingWrites(true).catch(() => { /* Already reported. */ });
          }, delay);
        }
        throw err;
      } finally {
        writeBarrierRef.current = null;
      }
    });
    writeBarrierRef.current = barrier;
    return barrier;
  }, []);

  const hydrateFromDb = useCallback(async (startup = false) => {
    try {
      const db = getDefaultDatabase();
      // Android WebView can evict IndexedDB; recover from the Directory.Data mirror
      // only at startup, so an intentional empty restore is never undone by hydration.
      if (startup) await recoverDatabaseFromNativeMirrorIfEmpty(db);

      const [iems, sessions, customTargets, activeIemId, trackNorm, sweepOffset, mySoundRig] =
        await Promise.all([
          listIEMs(db),
          listSessions(undefined, db),
          listCustomTargets(db),
          getSetting<string | null>(SETTING_KEYS.ACTIVE_IEM_ID, null, db),
          getSetting<boolean>(SETTING_KEYS.TRACK_NORMALIZE_ENABLED, true, db),
          getSetting<number>(SETTING_KEYS.SWEEP_OFFSET_DB, 0, db),
          getSetting<RigType>(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-5128', db),
        ]);

      const targetRegistry = buildRegistryFromCustomTargets(customTargets);
      const selected =
        (activeIemId ? iems.find((i) => i.id === activeIemId) : undefined) ?? iems[0] ?? null;

      if (selected) {
        const rawFR = deserializeFRCurve(selected.rawFR);
        const targetRef = getTargetReferenceForRig(targetRegistry, selected.rigType);
        const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
        const currentChecksum = targetRef.isPlaceholder
          ? null
          : computeTargetChecksum(targetRef.curve, targetRef.targetKind);

        // Reuse saved Layer 0 if target checksum still matches, else refit cleanly and persist
        let l0 = selected.layer0Filters;
        let effectiveStartMode: StartingBaseMode = selected.startingMode ?? 'ief2025';
        let usedMySoundCount = selected.startingMySoundCount ?? 0;
        let hydratedIems = iems;
        if (selected.targetChecksum !== currentChecksum) {
          const rigMySound =
            effectiveStartMode === 'mySound'
              ? computeRigMySoundInfo(sessions, targetRegistry, selected.rigType, sr, selected.draftLayerB).result
              : null;
          const fitted = computeLayer0ForFR(rawFR, targetRef, sr, {
            startingMode: effectiveStartMode,
            mySoundResult: rigMySound,
          });
          l0 = fitted.filters;
          effectiveStartMode = fitted.effectiveStartMode;
          usedMySoundCount = fitted.usedMySoundIemCount;
          hydratedIems = iems.map((item) =>
            item.id === selected.id
              ? {
                  ...item,
                  layer0Filters: l0,
                  targetId: fitted.targetId,
                  targetChecksum: fitted.targetChecksum,
                  startingTarget: fitted.startingTarget,
                  startingMode: fitted.effectiveStartMode,
                  startingMySoundCount: fitted.usedMySoundIemCount,
                }
              : item,
          );
          try {
            await updateIEMDraft(selected.id, {
              layer0Filters: l0,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          } catch {
            // Non-blocking persistence on bootstrap
          }
        }

        const trimDb = sanitizeListeningTrimDb(selected.listeningTrimDb);
        dispatch({
          type: 'HYDRATE_SUCCESS',
          iems: hydratedIems,
          sessions,
          customTargets,
          targetRegistry,
          activeIem: {
            id: selected.id,
            name: selected.name,
            rigType: selected.rigType,
            notes: selected.notes,
            rawFR,
            listeningTrimDb: trimDb,
            startingTarget: hydratedIems.find(item => item.id === selected.id)?.startingTarget,
            startingMode: effectiveStartMode,
            startingMySoundCount: usedMySoundCount,
          },
          layer0Filters: l0,
          layerA: normalizeActiveDraftLayerA(selected.draftLayerA),
          layerB: selected.draftLayerB.map((f) => ({
            ...f,
            ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
          })),
          tunedAtLayerA: selected.tunedAtLayerA ? quantizeLayerA(selected.tunedAtLayerA) : null,
          masterVolumeNorm: masterDbToSlider(trimDb),
          trackNormalizeEnabled: Boolean(trackNorm),
          sweepOffsetDb: clampSweepOffsetDb(sweepOffset),
          activeMySoundRig: mySoundRig,
        });
      } else {
        dispatch({
          type: 'HYDRATE_SUCCESS',
          iems,
          sessions,
          customTargets,
          targetRegistry,
          activeIem: EMPTY_ACTIVE_IEM,
          layer0Filters: [],
          layerA: DEFAULT_LAYER_A,
          layerB: [],
          tunedAtLayerA: null,
          masterVolumeNorm: DEFAULT_MASTER_VOLUME_NORM,
          trackNormalizeEnabled: Boolean(trackNorm),
          sweepOffsetDb: clampSweepOffsetDb(sweepOffset),
          activeMySoundRig: mySoundRig,
        });
      }
    } catch {
      dispatch({
        type: 'HYDRATE_FALLBACK',
        warning:
          'Storan IndexedDB tidak dapat dicapai pada pelayar ini. Aplikasi berjalan dalam memori sementara.',
      });
    }
  }, []);

  // Hydrate once on mount
  useEffect(() => {
    void hydrateFromDb(true);
  }, [hydrateFromDb]);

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
  }, [state.isHydrated, state.activeIem.id, state.masterVolumeNorm, flushPendingWrites]);

  // Sync & persist Paras Sweep offset
  useEffect(() => {
    engineRef.current?.setSweepTrimOffsetDb(state.sweepOffsetDb);
    if (!state.isHydrated) return;
    void setSetting(SETTING_KEYS.SWEEP_OFFSET_DB, state.sweepOffsetDb).catch((err) =>
      reportStorageError('tetapan Paras Sweep', err),
    );
  }, [state.isHydrated, state.sweepOffsetDb, reportStorageError]);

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
  }, [state.isHydrated, state.trackNormalizeEnabled, reportStorageError]);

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

  // Flush outgoing IEM draft, stop sweep, load incoming IEM's FR + Layer 0/A/B + listeningTrimDb
  const selectIem = useCallback(
    async (iemId: string, goToLaras = false) => {
      playbackFocusSeqRef.current++;
      try {
        await flushPendingWrites();
      } catch {
        // Error already surfaced via reportStorageError; allow switching after reporting
      }
      sweepGenRef.current?.stop();
      engineRef.current?.pause();
      void abandonNativeAudioFocus();
      engineRef.current?.setRefinementHeadroomLock(false);
      engineRef.current?.releaseTunedSweepLock(false);
      dispatch({ type: 'SET_PLAYING', isPlaying: false });
      if (engineRef.current) {
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
      }

      const record = state.iems.find((i) => i.id === iemId);
      if (!record) return;

      const rawFR = deserializeFRCurve(record.rawFR);
      const targetRef = getTargetReferenceForRig(state.targetRegistry, record.rigType);
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const currentChecksum = targetRef.isPlaceholder
        ? null
        : computeTargetChecksum(targetRef.curve, targetRef.targetKind);

      let l0 = record.layer0Filters;
      let nextRecord = record;
      if (record.targetChecksum !== currentChecksum) {
        const startMode = record.startingMode ?? 'ief2025';
        const rigMySound =
          startMode === 'mySound'
            ? computeRigMySoundInfo(state.sessions, state.targetRegistry, record.rigType, sr, record.draftLayerB).result
            : null;
        const fitted = computeLayer0ForFR(rawFR, targetRef, sr, {
          startingMode: startMode,
          mySoundResult: rigMySound,
        });
        l0 = fitted.filters;
        nextRecord = {
          ...record,
          layer0Filters: l0,
          targetId: fitted.targetId,
          targetChecksum: fitted.targetChecksum,
          startingTarget: fitted.startingTarget,
          startingMode: fitted.effectiveStartMode,
          startingMySoundCount: fitted.usedMySoundIemCount,
        };
        try {
          await updateIEMDraft(record.id, {
            layer0Filters: l0,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          });
        } catch (err) {
          reportStorageError('kemas kini Layer 0 IEM', err);
        }
      }

      dispatch({
        type: 'LOAD_ACTIVE_IEM_RECORD',
        record: nextRecord,
        rawFR,
        layer0Filters: l0,
      });

      if (goToLaras) {
        dispatch({ type: 'SET_TAB', tab: 'laras' });
      }

      try {
        await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, record.id);
      } catch (err) {
        reportStorageError('pilihan IEM aktif', err);
      }
    },
    [flushPendingWrites, state.iems, state.sessions, state.targetRegistry, reportStorageError],
  );

  const saveIemRecord = useCallback(
    async (input: SaveIemInput): Promise<IEMRecord> => {
      await flushPendingWrites();
      const now = Date.now();
      const existing = input.id ? state.iems.find((i) => i.id === input.id) : undefined;
      const targetRef = getTargetReferenceForRig(state.targetRegistry, input.rigType);
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const requestedStartMode: StartingBaseMode =
        input.startingMode ?? existing?.startingMode ?? 'ief2025';
      // Editing labels must not re-seed a profile from today's My Sound.
      const reuse = existing && existing.rigType === input.rigType &&
        requestedStartMode === (existing.startingMode ?? 'ief2025') &&
        existing.targetChecksum === (targetRef.isPlaceholder ? null :
          computeTargetChecksum(targetRef.curve, targetRef.targetKind)) &&
        existing.rawFR.minMeasuredHz === input.rawFR.minMeasuredHz &&
        existing.rawFR.maxMeasuredHz === input.rawFR.maxMeasuredHz &&
        existing.rawFR.freqs.length === input.rawFR.freqs.length &&
        existing.rawFR.freqs.every((f, i) => f === input.rawFR.freqs[i] && existing.rawFR.spl[i] === input.rawFR.spl[i]);
      // A change to L/R confidence can leave the mean curve unchanged.
      // Refit against the captured starting target, preserving My Sound.
      const priorLR = existing?.rawFR.lr;
      const nextLR = input.rawFR.lr;
      const lrChanged = Boolean(priorLR?.weighting) !== Boolean(nextLR?.weighting) ||
        (nextLR?.weighting && nextLR.differenceDb.some((d,i) => d !== priorLR?.differenceDb[i]));
      const frozen = existing?.startingTarget;
      const reuseStart = reuse && (!lrChanged || frozen);
      const rigMySound =
        !reuseStart && requestedStartMode === 'mySound'
          ? computeRigMySoundInfo(state.sessions, state.targetRegistry, input.rigType, sr, existing?.draftLayerB).result
          : null;
      const fitted = reuseStart ? {
        filters: lrChanged && frozen ? fitAutoEQ(input.rawFR, {
          ...resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sr),
          freqs: Float64Array.from(frozen.freqs), spl: Float64Array.from(frozen.targetDb),
        }, {sampleRate:sr}) : existing.layer0Filters,
        targetId: existing.targetId,
        targetChecksum: existing.targetChecksum,
        startingTarget: existing.startingTarget,
        effectiveStartMode: requestedStartMode,
        usedMySoundIemCount: existing.startingMySoundCount ?? 0,
      } : computeLayer0ForFR(input.rawFR, targetRef, sr, {
        startingMode: requestedStartMode,
        mySoundResult: rigMySound,
      });

      const id =
        existing?.id ??
        `iem-${input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'custom'}-${now.toString(36)}`;

      const record: IEMRecord = {
        id,
        name: input.name.trim() || t.storeToasts.unnamedIem,
        rigType: input.rigType,
        notes: input.notes.trim(),
        rawFR: serializeFRCurve(input.rawFR),
        layer0Filters: fitted.filters,
        draftLayerA: existing
          ? normalizeActiveDraftLayerA(existing.draftLayerA)
          : { ...DEFAULT_LAYER_A },
        draftLayerB: existing
          ? existing.draftLayerB.map((f) => ({
              ...f,
              ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
            }))
          : [],
        tunedAtLayerA: existing?.tunedAtLayerA ? quantizeLayerA(existing.tunedAtLayerA) : null,
        listeningTrimDb: existing
          ? sanitizeListeningTrimDb(existing.listeningTrimDb)
          : DEFAULT_LISTENING_TRIM_DB,
        targetId: fitted.targetId,
        targetChecksum: fitted.targetChecksum,
        startingTarget: fitted.startingTarget,
        startingMode: fitted.effectiveStartMode,
        startingMySoundCount: fitted.usedMySoundIemCount,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      try {
        await upsertIEM(record);
      } catch (err) {
        reportStorageError('profil IEM', err);
        throw err;
      }

      const nextIems = [record, ...state.iems.filter((i) => i.id !== record.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
      dispatch({ type: 'SET_IEMS_AND_SESSIONS', iems: nextIems, sessions: state.sessions });

      // Automatically activate if creating a new IEM or updating the currently active one
      if (!existing || state.activeIem.id === record.id) {
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        if (engineRef.current) {
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        dispatch({
          type: 'LOAD_ACTIVE_IEM_RECORD',
          record,
          rawFR: input.rawFR,
          layer0Filters: fitted.filters,
        });
        try {
          await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, record.id);
        } catch (err) {
          reportStorageError('pilihan IEM aktif', err);
        }
      }

      showToast(existing ? t.storeToasts.iemUpdated(record.name) : t.storeToasts.iemAdded(record.name));
      void mirrorDatabaseToNativeStorage();
      return record;
    },
    [
      flushPendingWrites,
      state.iems,
      state.sessions,
      state.targetRegistry,
      state.activeIem.id,
      showToast,
      reportStorageError,
      t,
    ],
  );

  const deleteIemRecord = useCallback(
    async (iemId: string, deleteSessions: boolean) => {
      await flushPendingWrites();
      try {
        await deleteIEM(iemId, { deleteSessions });
      } catch (err) {
        reportStorageError('pemadaman IEM', err);
        throw err;
      }

      const nextIems = state.iems.filter((i) => i.id !== iemId);
      const nextSessions = deleteSessions
        ? state.sessions.filter((s) => s.iemId !== iemId)
        : state.sessions;

      dispatch({ type: 'SET_IEMS_AND_SESSIONS', iems: nextIems, sessions: nextSessions });

      if (state.activeIem.id === iemId) {
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        if (engineRef.current) {
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        const fallback = nextIems[0];
        if (fallback) {
          const rawFR = deserializeFRCurve(fallback.rawFR);
          dispatch({
            type: 'LOAD_ACTIVE_IEM_RECORD',
            record: fallback,
            rawFR,
            layer0Filters: fallback.layer0Filters,
          });
          try {
            await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, fallback.id);
          } catch (err) {
            reportStorageError('pilihan IEM aktif', err);
          }
        } else {
          dispatch({ type: 'CLEAR_ACTIVE_IEM' });
        }
      }

      showToast(t.storeToasts.iemDeleted);
      void mirrorDatabaseToNativeStorage();
    },
    [
      flushPendingWrites,
      state.iems,
      state.sessions,
      state.activeIem.id,
      showToast,
      reportStorageError,
      t,
    ],
  );

  const deleteSessionRecord = useCallback(
    async (sessionId: string) => {
      try {
        await deleteSession(sessionId);
      } catch (err) {
        reportStorageError('pemadaman sesi', err);
        throw err;
      }
      dispatch({ type: 'REMOVE_SESSION_LOCAL', sessionId });
      showToast(t.storeToasts.sessionDeleted);
      void mirrorDatabaseToNativeStorage();
    },
    [showToast, reportStorageError, t],
  );

  const importCustomDFFile = useCallback(
    async (file: File, rigType: RigType, targetKind: TargetKind = 'raw_df') => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const text = await file.text();
        const cleanName = file.name.replace(/\.(txt|csv)$/i, '').trim() || `Target ${rigType}`;
        const customRef = parseCustomDFTarget(text, rigType, cleanName, targetKind);
        const checksum = computeTargetChecksum(customRef.curve, targetKind);
        const record: CustomTargetRecord = {
          id: `${customRef.id}-${Date.now().toString(36)}`,
          name: customRef.name,
          rigType,
          targetKind,
          curve: serializeFRCurve(customRef.curve),
          checksum,
          importedAt: Date.now(),
        };

        await upsertCustomTarget(record);

        const nextRecords = [record, ...state.customTargetRecords.filter((r) => r.id !== record.id)];
        const nextRegistry = buildRegistryFromCustomTargets(nextRecords);

        // If the active IEM matches this rig, refit Layer 0 cleanly while preserving startingMode
        let refitted:
          | {
              layer0Filters: PEQFilter[];
              targetId: string | null;
              startingTarget?: IEMRecord['startingTarget'];
              targetChecksum: string | null;
              startingMode: StartingBaseMode;
              startingMySoundCount: number;
            }
          | undefined;
        if (state.activeIem.rawFR && state.activeIem.rigType === rigType) {
          const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
          const newTargetRef = getTargetReferenceForRig(nextRegistry, rigType);
          const startMode = state.activeIem.startingMode;
          const rigMySound =
            startMode === 'mySound'
              ? computeRigMySoundInfo(state.sessions, nextRegistry, rigType, sr, state.layerB).result
              : null;
          const fitted = computeLayer0ForFR(state.activeIem.rawFR, newTargetRef, sr, {
            startingMode: startMode,
            mySoundResult: rigMySound,
          });
          refitted = {
            layer0Filters: fitted.filters,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          };
          if (state.activeIem.id) {
            await updateIEMDraft(state.activeIem.id, {
              layer0Filters: fitted.filters,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          }
        }

        dispatch({
          type: 'SET_CUSTOM_TARGETS',
          records: nextRecords,
          registry: nextRegistry,
          refitted,
        });
        showToast(t.storeToasts.targetSaved(rigType, cleanName));
        void mirrorDatabaseToNativeStorage();
      } catch (err) {
        const msg = err instanceof Error ? err.message : t.storeToasts.targetReadError;
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.customTargetRecords, state.sessions, state.activeIem, state.layerB, showToast, t],
  );

  const removeCustomTarget = useCallback(
    async (targetId: string, rigType: RigType) => {
      try {
        await deleteCustomTarget(targetId);

        const nextRecords = state.customTargetRecords.filter((r) => r.id !== targetId);
        const nextRegistry = buildRegistryFromCustomTargets(nextRecords);

        let refitted:
          | {
              layer0Filters: PEQFilter[];
              targetId: string | null;
              startingTarget?: IEMRecord['startingTarget'];
              targetChecksum: string | null;
              startingMode: StartingBaseMode;
              startingMySoundCount: number;
            }
          | undefined;
        if (state.activeIem.rawFR && state.activeIem.rigType === rigType) {
          const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
          const newTargetRef = getTargetReferenceForRig(nextRegistry, rigType);
          const startMode = state.activeIem.startingMode;
          const rigMySound =
            startMode === 'mySound'
              ? computeRigMySoundInfo(state.sessions, nextRegistry, rigType, sr, state.layerB).result
              : null;
          const fitted = computeLayer0ForFR(state.activeIem.rawFR, newTargetRef, sr, {
            startingMode: startMode,
            mySoundResult: rigMySound,
          });
          refitted = {
            layer0Filters: fitted.filters,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          };
          if (state.activeIem.id) {
            await updateIEMDraft(state.activeIem.id, {
              layer0Filters: fitted.filters,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          }
        }

        dispatch({
          type: 'SET_CUSTOM_TARGETS',
          records: nextRecords,
          registry: nextRegistry,
          refitted,
        });
        showToast(t.storeToasts.targetRestored(rigType));
        void mirrorDatabaseToNativeStorage();
      } catch (err) {
        reportStorageError('pemulihan target lalai', err);
      }
    },
    [state.customTargetRecords, state.sessions, state.activeIem, state.layerB, showToast, reportStorageError, t],
  );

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

  const saveConfirmedSession = useCallback(
    async ({
      qualityWeight,
      blindVerified,
      saveAsNeutral = false,
    }: SaveSessionInput): Promise<SessionRecord | null> => {
      if (!state.activeIem.rawFR) {
        showToast(t.confirmSheet.noFrSaveNotice);
        return null;
      }

      try {
        await flushPendingWrites();
      } catch {
        // Error already reported by flushPendingWrites
        return null;
      }

      const now = Date.now();
      const savedLayerA: LayerAState = saveAsNeutral
        ? { ...DEFAULT_LAYER_A }
        : quantizeLayerA(state.layerA);

      const rawFR = state.activeIem.rawFR;
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const effectiveMode: ConsolidationMode = effectiveLayerB.some(
        (f) => f.enabled && Math.abs(f.gain) > 1e-9,
      )
        ? state.consolidationMode
        : 'tasteOnly';
      const consolidated = consolidatePEQ({
        joint,
        layer0Filters,
        layerA: savedLayerA,
        layerBFilters: effectiveLayerB,
        freqs: DSP_FREQS,
        mode: effectiveMode,
        constraints: state.exportConstraints,
        sampleRate: sr,
      });

      const peqSnapshot: ConfirmedPEQSnapshot = {
        mode: consolidated.mode,
        filters: consolidated.filters.map((f) => ({ ...f })),
        preampDb: consolidated.preampDb,
        sampleRate: sr,
        solverVersion: consolidated.allocationStrategy === 'joint'
          ? PEQ_CONSOLIDATOR_VERSION + '-joint' : PEQ_CONSOLIDATOR_VERSION,
        bandCount: consolidated.bandCount,
        headroomWarning: consolidated.headroomWarning,
        rmseDb: consolidated.rmseDb,
        maxErrorDb: consolidated.maxErrorDb,
      };

      const iemId =
        state.activeIem.id ??
        `iem-${(state.activeIem.name.trim() || 'tanpa-nama')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'default'}`;

      const record: SessionRecord = {
        sessionId: `sess-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        iemId,
        rigType: state.activeIem.rigType,
        rawFR: serializeFRCurve(rawFR),
        layer0Filters: layer0Filters.map((f) => ({ ...f })),
        layerA: savedLayerA,
        layerB: effectiveLayerB.map((f) => ({
          ...f,
          ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
        })),
        tunedAtLayerA: state.tunedAtLayerA ? quantizeLayerA(state.tunedAtLayerA) : null,
        // Metadata only — NEVER enters My Sound, Auto-Preamp, or PEQ consolidation
        listeningTrimDb: sanitizeListeningTrimDb(state.activeIem.listeningTrimDb),
        targetId: activeTargetRef.isPlaceholder ? null : activeTargetRef.id,
        targetChecksum: activeTargetChecksum,
        startingTarget: structuredClone(state.activeIem.startingTarget),
        startingMode: state.activeIem.startingMode,
        startingMySoundCount: state.activeIem.startingMySoundCount,
        qualityWeight,
        blindVerified,
        consolidatedBandCount: consolidated.bandCount,
        consolidatedPreampDb: consolidated.preampDb,
        peqSnapshot,
        confirmedAt: now,
      };

      try {
        await saveConfirmedSessionTx(
          record,
          state.activeIem.id && saveAsNeutral
            ? { resetIemId: state.activeIem.id, resetDraftLayerA: DEFAULT_LAYER_A }
            : undefined,
        );
      } catch (err) {
        reportStorageError('sesi disahkan', err);
        return null;
      }

      dispatch({ type: 'ADD_SESSION_LOCAL', session: record, resetLayerA: saveAsNeutral });
      const nextCount = state.sessions.length + 1;
      showToast(t.confirmSheet.savedToast(nextCount));
      void mirrorDatabaseToNativeStorage();
      return record;
    },
    [
      flushPendingWrites,
      state.activeIem,
      state.layerA,
      effectiveLayerB,
      state.tunedAtLayerA,
      state.consolidationMode,
      state.exportConstraints,
      state.sessions.length,
      joint,
      layer0Filters,
      activeTargetRef,
      activeTargetChecksum,
      showToast,
      reportStorageError,
      t,
    ],
  );

  const exportBackup = useCallback(async () => {
    try {
      await flushPendingWrites();
      const backup = await exportBackupPayload(getDefaultDatabase());
      showToast(exportMessage(await downloadBackupJson(backup), locale));
    } catch (err) {
      reportStorageError('eksport backup JSON', err);
    }
  }, [flushPendingWrites, showToast, reportStorageError, locale]);

  const applyBackupRestore = useCallback(
    async (backup: BijakLarasBackup, mode: RestoreMode) => {
      try {
        playbackFocusSeqRef.current++;
        await flushPendingWrites();
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        void abandonNativeAudioFocus();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        const summary = await restoreUserBackup(getDefaultDatabase(), backup, mode);
        await hydrateFromDb();
        void mirrorDatabaseToNativeStorage();
        showToast(t.settingsSheet.restoreSuccessToast(mode, summary.iemCount, summary.sessionCount));
        return summary;
      } catch (err) {
        reportStorageError('pemulihan backup JSON', err);
        throw err;
      }
    },
    [flushPendingWrites, hydrateFromDb, showToast, reportStorageError, t],
  );

  const resetAllAppData = useCallback(async () => {
    try {
      playbackFocusSeqRef.current++;
      await flushPendingWrites();
      sweepGenRef.current?.stop();
      engineRef.current?.pause();
      void abandonNativeAudioFocus();
      engineRef.current?.setRefinementHeadroomLock(false);
      engineRef.current?.releaseTunedSweepLock(false);
      dispatch({ type: 'SET_PLAYING', isPlaying: false });
      trackLoadSeqRef.current++;
      clearSmartLoopCache();
      setListeningSet(null);
      setRankedBusy(false);
      // Clear the recovery copy before wiping the primary store: if deletion fails the
      // user keeps their data instead of silently losing it at the next launch.
      await clearNativeDatabaseMirror();
      await resetAllData(getDefaultDatabase());
      await clearPersistedReferenceTrack();
      await hydrateFromDb();
      showToast(t.settingsSheet.resetDoneToast);
    } catch (err) {
      reportStorageError('penetapan semula data lokal', err);
      throw err;
    }
  }, [flushPendingWrites, hydrateFromDb, showToast, reportStorageError, t]);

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
