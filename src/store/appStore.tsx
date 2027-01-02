import { type PreparedTrack } from '../audio/preparedTrack.ts';
import { type ListeningSet } from '../audio/rankedLoops.ts';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LayerAState, LayerBFilter, PEQFilter } from '../types/index.ts';
import {
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  type SweepGeneratorState,
} from '../audio/index.ts';
import { useI18n } from '../i18n/index.tsx';
import type { NewIemWizardPreset, AppStoreContextValue } from './appTypes.ts';
import { DSP_FREQS, INITIAL_SWEEP_STATE, initialState } from './appState.ts';
import { reducer } from './appReducer.ts';

import { useSweepLifecycle } from './useSweepLifecycle.ts';
import { useAudioGuard } from './useAudioGuard.ts';
import { usePersistence } from './usePersistence.ts';
import { useReferenceRestore } from './useReferenceRestore.ts';
import { useTuningPreview } from './useTuningPreview.ts';
import { useSyncRouting } from './useSyncRouting.ts';
import { usePersistSettings } from './usePersistSettings.ts';
import { useAudioLifecycle } from './useAudioLifecycle.ts';
import { useTransportStops } from './useTransportStops.ts';
import { useNavigation } from './useNavigation.ts';
import { useIemProfiles } from './useIemProfiles.ts';
import { usePlayback } from './usePlayback.ts';
import { useSweep } from './useSweep.ts';
import { useTuningActions } from './useTuningActions.ts';
import { useSessionExport } from './useSessionExport.ts';

// The provider owns all shared handles and the reducer. Hooks below are called
// in the original order so hydration, routing, persistence and teardown retain
// their lifecycle ordering. Do not create a second engine or write barrier.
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

  useSweepLifecycle({ sweepGenRef, sweepPlayingRef, setSweepState, sweepState });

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

  useAudioGuard({
    playbackFocusSeqRef, engineRef, sweepPlayingRef, sweepGenRef, dispatch, showToast,
    toastCopyRef, state,
  });

  const clearError = useCallback(() => {
    dispatch({ type: 'SET_ERROR', message: null });
  }, []);

  const {
    reportStorageError, flushPendingWrites, hydrateFromDb,
  } = usePersistence({
    dispatch, draftDirtyRef, trimDirtyRef, draftTimerRef, trimTimerRef, writeRetryTimerRef,
    writeBarrierRef, writeRetryCountRef, pendingDraftRef, pendingTrimRef,
    pendingWriteErrorRef, writeMountedRef, engineRef,
  });

  useReferenceRestore({ engineRef, trackLoadSeqRef, dispatch });

  const {
    activeTargetRef, activeTargetChecksum, hasRealDfForActiveRig, isBaseTargetActive,
    layer0Filters, hasLayer0Active, layerBStale, effectiveLayerB, tuningContext, joint,
    jointControl, saveAsNeutralChoice, setSaveAsNeutralChoice, consolidationResult,
    neutralPreview,
  } = useTuningPreview({
    state,
  });

  useSyncRouting({
    engineRef, state, effectiveLayerB, neutralPreview, joint, layer0Filters, tuningContext,
    dispatch,
  });

  usePersistSettings({
    draftDirtyRef, state, pendingDraftRef, draftTimerRef, flushPendingWrites, engineRef,
    trimDirtyRef, pendingTrimRef, trimTimerRef, reportStorageError, dispatch,
  });

  useAudioLifecycle({
    engineRef, sweepGenRef, sweepPlayingRef, dispatch, state, t, writeMountedRef,
    toastTimerRef, flushPendingWrites,
  });

  const {
    stopSweep, pauseMusic,
  } = useTransportStops({
    playbackFocusSeqRef, sweepGenRef, engineRef, sweepPlayingRef, dispatch,
  });

  const {
    setActiveSheet, setActiveMySoundRig, getMySoundForRig, openNewIemWizard,
    clearNewIemWizardPreset,
  } = useNavigation({
    rankedBusy, trackLoadSeqRef, setRankedBusy, state, engineRef, dispatch,
    playbackFocusSeqRef, sweepGenRef, setSaveAsNeutralChoice, reportStorageError,
    setNewIemWizardPreset,
  });

  const {
    selectIem, saveIemRecord, deleteIemRecord, deleteSessionRecord, importCustomDFFile,
    removeCustomTarget,
  } = useIemProfiles({
    playbackFocusSeqRef, flushPendingWrites, sweepGenRef, engineRef, dispatch, state,
    reportStorageError, t, showToast,
  });

  const {
    selectRankedLoop, loadAudioFile, ensureMusicPlaying, togglePlayPause, seekTrack,
    selectLoopPreset, shiftActiveLoopWindow,
  } = usePlayback({
    engineRef, rankedBusy, state, showToast, t, trackLoadSeqRef, setScanProgress,
    setRankedBusy, listeningSet, preparedTracks, dispatch, setListeningSet,
    playbackFocusSeqRef, sweepGenRef, reportStorageError, loopEditSeqRef, toastCopyRef,
    sweepPlayingRef, pendingPlaySeqRef,
  });

  const {
    startSweep, setSweepFrequency, setSweepToneMode, setSweepChannelMode,
    setSweepNeighborActive, setSweepNeighborBounds, setRefinementHeadroomLock,
  } = useSweep({
    engineRef, sweepGenRef, state, dispatch, pendingPlaySeqRef, playbackFocusSeqRef,
    showToast, toastCopyRef, t,
  });

  const {
    setActiveTab, setLayerAField, resetLayerA, setAuditionMode, setLayerBBypassed,
    setPreview10Band, setLoudnessMatchMode, setManualMatchDb, pulseBlindSwitchTransition,
    applyAuditionRouting, setConsolidationMode, setExportConstraints, setMasterVolumeNorm,
    setSweepOffsetDb, setTrackNormalizeEnabled, addLayerBFilter, updateLayerBFilter,
    toggleLayerBFilter, deleteLayerBFilter, setLayerBStrengthPct, markLayerBReviewed,
    markLayerBFilterReviewed,
  } = useTuningActions({
    rankedBusy, trackLoadSeqRef, setRankedBusy, dispatch, draftDirtyRef, engineRef,
    trimDirtyRef, state, layer0Filters, t,
  });

  const {
    saveConfirmedSession, exportBackup, applyBackupRestore, resetAllAppData,
  } = useSessionExport({
    state, showToast, t, flushPendingWrites, engineRef, effectiveLayerB, joint,
    layer0Filters, activeTargetRef, activeTargetChecksum, reportStorageError, dispatch,
    locale, playbackFocusSeqRef, sweepGenRef, hydrateFromDb, trackLoadSeqRef,
    setListeningSet, setRankedBusy,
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
