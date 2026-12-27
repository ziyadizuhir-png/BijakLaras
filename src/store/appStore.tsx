import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import type {
  ConsolidationMode,
  ConsolidationResult,
  FRCurve,
  LayerAState,
  LayerBFilter,
  PEQFilter,
  RigType,
  TargetKind,
  TargetReference,
} from '../types/index.ts';
import {
  clampLayerA,
  consolidatePEQ,
  createDefaultTargetRegistry,
  createLogGrid,
  DEFAULT_JM1_MODIFIER,
  DEFAULT_LAYER_A,
  DEFAULT_MAX_HZ,
  DEFAULT_MIN_HZ,
  DEFAULT_PPO,
  fitAutoEQ,
  getDefaultTargetForRig,
  getTargetReferenceForRig,
  parseCustomDFTarget,
  parseFRText,
  resolveBaseTarget,
  withTargetReference,
  type TargetRegistry,
} from '../dsp/index.ts';
import {
  BijakLarasAudioEngine,
  sliderToMasterDb,
  type AudioEngineStatus,
  type AuditionMode,
  type LoadedTrackMeta,
} from '../audio/index.ts';

export type AppTab = 'laras' | 'iem' | 'mysound';
export type LoopPreset = 'full' | 'bass' | 'vocal' | 'treble';
export type ActiveSheet = 'none' | 'confirm' | 'peakDip' | 'settings';

export interface ActiveIemState {
  name: string;
  rigType: RigType;
  rawFR: FRCurve | null;
  /**
   * Engine-only monitoring trim stored per IEM (persisted via Dexie in Phase 4).
   * Strictly excluded from /src/dsp/, Auto-Preamp, My Sound, and PEQ exports.
   */
  listeningTrimDb: number;
}

export interface AppState {
  activeTab: AppTab;
  activeSheet: ActiveSheet;
  activeIem: ActiveIemState;
  targetRegistry: TargetRegistry;
  layerA: LayerAState;
  layerB: LayerBFilter[];
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  consolidationMode: ConsolidationMode;
  masterVolumeNorm: number;
  trackNormalizeEnabled: boolean;
  activeLoopPreset: LoopPreset;
  track: LoadedTrackMeta | null;
  isPlaying: boolean;
  currentTimeSec: number;
  engineStatus: AudioEngineStatus;
  errorMessage: string | null;
  toastMessage: string | null;
}

const DEFAULT_MASTER_VOLUME_NORM = 0.8; // ~ -8 dB safe startup level (never 0 dB full scale)
const DSP_FREQS = createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO);

const INITIAL_ENGINE_STATUS: AudioEngineStatus = {
  initialized: false,
  sampleRate: 48000,
  usingWorklet: false,
  activeBranch: 'fullEngine',
  auditionMode: 'tuned',
  layerBBypassed: false,
  preview10Band: false,
  preampFullDb: 0,
  preamp10BandDb: 0,
  abMatchDb: 0,
  isPlaying: false,
  currentTimeSec: 0,
  durationSec: 0,
  trackTrimDb: 0,
  trackNormalizeEnabled: true,
};

const initialState: AppState = {
  activeTab: 'laras',
  activeSheet: 'none',
  activeIem: {
    name: '',
    rigType: 'BK-5128',
    rawFR: null,
    listeningTrimDb: sliderToMasterDb(DEFAULT_MASTER_VOLUME_NORM),
  },
  targetRegistry: createDefaultTargetRegistry(),
  layerA: DEFAULT_LAYER_A,
  layerB: [],
  auditionMode: 'tuned',
  layerBBypassed: false,
  preview10Band: false,
  consolidationMode: 'full',
  masterVolumeNorm: DEFAULT_MASTER_VOLUME_NORM,
  trackNormalizeEnabled: true,
  activeLoopPreset: 'full',
  track: null,
  isPlaying: false,
  currentTimeSec: 0,
  engineStatus: INITIAL_ENGINE_STATUS,
  errorMessage: null,
  toastMessage: null,
};

type Action =
  | { type: 'SET_TAB'; tab: AppTab }
  | { type: 'SET_SHEET'; sheet: ActiveSheet }
  | { type: 'SET_IEM_NAME'; name: string }
  | { type: 'SET_IEM_RIG'; rigType: RigType }
  | { type: 'SET_IEM_FR'; rawFR: FRCurve | null; name?: string }
  | { type: 'SET_TARGET_REGISTRY'; registry: TargetRegistry }
  | { type: 'SET_LAYER_A_FIELD'; key: keyof LayerAState; value: number }
  | { type: 'RESET_LAYER_A' }
  | { type: 'SET_AUDITION_MODE'; mode: AuditionMode }
  | { type: 'SET_LAYER_B_BYPASSED'; bypassed: boolean }
  | { type: 'SET_PREVIEW_10_BAND'; enabled: boolean }
  | { type: 'SET_CONSOLIDATION_MODE'; mode: ConsolidationMode }
  | { type: 'SET_MASTER_VOLUME_NORM'; norm01: number }
  | { type: 'SET_TRACK_NORMALIZE'; enabled: boolean }
  | { type: 'SET_LOOP_PRESET'; preset: LoopPreset }
  | { type: 'SET_TRACK'; track: LoadedTrackMeta }
  | { type: 'SET_PLAYING'; isPlaying: boolean }
  | { type: 'SET_CURRENT_TIME'; sec: number }
  | { type: 'SYNC_ENGINE_STATUS'; status: AudioEngineStatus }
  | { type: 'SET_ERROR'; message: string | null }
  | { type: 'SET_TOAST'; message: string | null };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_TAB':
      return { ...state, activeTab: action.tab };
    case 'SET_SHEET':
      return { ...state, activeSheet: action.sheet };
    case 'SET_IEM_NAME':
      return { ...state, activeIem: { ...state.activeIem, name: action.name } };
    case 'SET_IEM_RIG':
      return { ...state, activeIem: { ...state.activeIem, rigType: action.rigType } };
    case 'SET_IEM_FR':
      return {
        ...state,
        activeIem: {
          ...state.activeIem,
          rawFR: action.rawFR,
          name: action.name ?? state.activeIem.name,
        },
        auditionMode: action.rawFR === null && state.auditionMode === 'jm1Base' ? 'tuned' : state.auditionMode,
      };
    case 'SET_TARGET_REGISTRY':
      return { ...state, targetRegistry: action.registry };
    case 'SET_LAYER_A_FIELD': {
      const next = clampLayerA({ ...state.layerA, [action.key]: action.value });
      return { ...state, layerA: next };
    }
    case 'RESET_LAYER_A':
      return { ...state, layerA: DEFAULT_LAYER_A };
    case 'SET_AUDITION_MODE':
      return { ...state, auditionMode: action.mode };
    case 'SET_LAYER_B_BYPASSED':
      return { ...state, layerBBypassed: action.bypassed };
    case 'SET_PREVIEW_10_BAND':
      return { ...state, preview10Band: action.enabled };
    case 'SET_CONSOLIDATION_MODE':
      return { ...state, consolidationMode: action.mode };
    case 'SET_MASTER_VOLUME_NORM': {
      const clamped = Math.max(0, Math.min(1, action.norm01));
      return {
        ...state,
        masterVolumeNorm: clamped,
        activeIem: {
          ...state.activeIem,
          listeningTrimDb: sliderToMasterDb(clamped),
        },
      };
    }
    case 'SET_TRACK_NORMALIZE':
      return { ...state, trackNormalizeEnabled: action.enabled };
    case 'SET_LOOP_PRESET':
      return { ...state, activeLoopPreset: action.preset };
    case 'SET_TRACK':
      return { ...state, track: action.track, currentTimeSec: 0, errorMessage: null };
    case 'SET_PLAYING':
      return { ...state, isPlaying: action.isPlaying };
    case 'SET_CURRENT_TIME':
      return { ...state, currentTimeSec: action.sec };
    case 'SYNC_ENGINE_STATUS':
      return { ...state, engineStatus: action.status };
    case 'SET_ERROR':
      return { ...state, errorMessage: action.message };
    case 'SET_TOAST':
      return { ...state, toastMessage: action.message };
  }
}

export interface AppStoreContextValue {
  state: AppState;
  activeTargetRef: TargetReference;
  layer0Filters: PEQFilter[];
  hasRealDfForActiveRig: boolean;
  isJm1BaseActive: boolean;
  hasLayer0Active: boolean;
  consolidationResult: ConsolidationResult;
  setActiveTab: (tab: AppTab) => void;
  setActiveSheet: (sheet: ActiveSheet) => void;
  setIemName: (name: string) => void;
  setIemRig: (rigType: RigType) => void;
  importIemFRFile: (file: File) => Promise<void>;
  clearIemFR: () => void;
  importCustomDFFile: (file: File, rigType: RigType, targetKind?: TargetKind) => Promise<void>;
  resetTargetToDefault: (rigType: RigType) => void;
  setLayerAField: (key: keyof LayerAState, value: number) => void;
  resetLayerA: () => void;
  setAuditionMode: (mode: AuditionMode) => void;
  setLayerBBypassed: (bypassed: boolean) => void;
  setPreview10Band: (enabled: boolean) => void;
  setConsolidationMode: (mode: ConsolidationMode) => void;
  setMasterVolumeNorm: (norm01: number) => void;
  setTrackNormalizeEnabled: (enabled: boolean) => void;
  loadAudioFile: (file: File) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  seekTrack: (sec: number) => void;
  showToast: (message: string) => void;
  clearError: () => void;
}

const AppStoreContext = createContext<AppStoreContextValue | null>(null);

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const engineRef = useRef<BijakLarasAudioEngine | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  if (!engineRef.current) {
    engineRef.current = new BijakLarasAudioEngine();
  }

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

  const clearError = useCallback(() => {
    dispatch({ type: 'SET_ERROR', message: null });
  }, []);

  const activeTargetRef = useMemo(
    () => getTargetReferenceForRig(state.targetRegistry, state.activeIem.rigType),
    [state.targetRegistry, state.activeIem.rigType],
  );
  const hasRealDfForActiveRig = !activeTargetRef.isPlaceholder;
  const isJm1BaseActive = state.activeIem.rawFR !== null && !activeTargetRef.isPlaceholder;

  // Compute Layer 0 silently whenever BOTH a real FR curve AND a real target reference exist.
  // Uses resolveBaseTarget() to prevent double-tilt / double-bass on `final_base_target` files.
  const layer0Filters = useMemo<PEQFilter[]>(() => {
    if (!state.activeIem.rawFR || activeTargetRef.isPlaceholder) {
      return [];
    }
    const sr = state.engineStatus.sampleRate;
    const baseTarget = resolveBaseTarget(activeTargetRef, DEFAULT_JM1_MODIFIER, sr);
    return fitAutoEQ(state.activeIem.rawFR, baseTarget, { sampleRate: sr });
  }, [state.activeIem.rawFR, activeTargetRef, state.engineStatus.sampleRate]);

  const hasLayer0Active = layer0Filters.length > 0;

  // Reactive <= 10-band Personal PEQ consolidation using real device sampleRate
  const consolidationResult = useMemo<ConsolidationResult>(() => {
    return consolidatePEQ({
      layer0Filters,
      layerA: state.layerA,
      layerBFilters: state.layerB,
      freqs: DSP_FREQS,
      mode: state.consolidationMode,
      sampleRate: state.engineStatus.sampleRate,
    });
  }, [
    layer0Filters,
    state.layerA,
    state.layerB,
    state.consolidationMode,
    state.engineStatus.sampleRate,
  ]);

  // Synchronize EQ & routing state to the Web Audio engine continuously without stopping playback
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;

    engine.setEqState({
      layer0Filters,
      layerA: state.layerA,
      layerBFilters: state.layerB,
      freqs: DSP_FREQS,
    });
    engine.setAuditionMode(state.auditionMode);
    engine.setLayerBBypassed(state.layerBBypassed);
    engine.setPreview10Band(state.preview10Band, state.consolidationMode);
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, [
    layer0Filters,
    state.layerA,
    state.layerB,
    state.auditionMode,
    state.layerBBypassed,
    state.preview10Band,
    state.consolidationMode,
  ]);

  // Sync Master Volume (engine-only monitoring control)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setMasterVolumeNormalized(state.masterVolumeNorm);
  }, [state.masterVolumeNorm]);

  // Sync Track Loudness Trim toggle
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setTrackNormalizeEnabled(state.trackNormalizeEnabled);
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, [state.trackNormalizeEnabled]);

  // Poll playback position smoothly while playing
  useEffect(() => {
    if (!state.isPlaying) return;
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine) return;
      dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
    }, 100);
    return () => window.clearInterval(id);
  }, [state.isPlaying]);

  // Dispose engine cleanly on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      void engineRef.current?.dispose();
    };
  }, []);

  const loadAudioFile = useCallback(async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      const meta = await engine.loadAudioFile(file);
      dispatch({ type: 'SET_TRACK', track: meta });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuatkan fail audio.';
      dispatch({ type: 'SET_ERROR', message: msg });
    }
  }, []);

  const togglePlayPause = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !state.track) return;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      if (state.isPlaying) {
        engine.pause();
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
      } else {
        await engine.play();
        dispatch({ type: 'SET_PLAYING', isPlaying: true });
      }
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memulakan main balik audio.';
      dispatch({ type: 'SET_ERROR', message: msg });
    }
  }, [state.isPlaying, state.track]);

  const seekTrack = useCallback((sec: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(sec);
    dispatch({ type: 'SET_CURRENT_TIME', sec });
  }, []);

  const importIemFRFile = useCallback(
    async (file: File) => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const text = await file.text();
        const inferredName =
          state.activeIem.name.trim() || file.name.replace(/\.(txt|csv)$/i, '').trim();
        const curve = parseFRText(text, {
          rigType: state.activeIem.rigType,
          sourceName: inferredName,
        });
        dispatch({ type: 'SET_IEM_FR', rawFR: curve, name: inferredName });
        showToast(`FR dimuatkan: ${inferredName}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal membaca fail FR.';
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.activeIem.name, state.activeIem.rigType, showToast],
  );

  const clearIemFR = useCallback(() => {
    dispatch({ type: 'SET_IEM_FR', rawFR: null });
  }, []);

  const importCustomDFFile = useCallback(
    async (file: File, rigType: RigType, targetKind: TargetKind = 'raw_df') => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const text = await file.text();
        const cleanName = file.name.replace(/\.(txt|csv)$/i, '').trim() || `Target ${rigType}`;
        const customTarget = parseCustomDFTarget(text, rigType, cleanName, targetKind);
        const updated = withTargetReference(state.targetRegistry, customTarget);
        dispatch({ type: 'SET_TARGET_REGISTRY', registry: updated });
        showToast(`Target ${rigType} dikemas kini: ${cleanName}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal membaca fail target.';
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.targetRegistry, showToast],
  );

  const resetTargetToDefault = useCallback(
    (rigType: RigType) => {
      const def = getDefaultTargetForRig(rigType);
      const updated = withTargetReference(state.targetRegistry, def);
      dispatch({ type: 'SET_TARGET_REGISTRY', registry: updated });
      showToast(`Target ${rigType} dipulihkan ke lalai.`);
    },
    [state.targetRegistry, showToast],
  );

  const value = useMemo<AppStoreContextValue>(
    () => ({
      state,
      activeTargetRef,
      layer0Filters,
      hasRealDfForActiveRig,
      isJm1BaseActive,
      hasLayer0Active,
      consolidationResult,
      setActiveTab: (tab) => dispatch({ type: 'SET_TAB', tab }),
      setActiveSheet: (sheet) => dispatch({ type: 'SET_SHEET', sheet }),
      setIemName: (name) => dispatch({ type: 'SET_IEM_NAME', name }),
      setIemRig: (rigType) => dispatch({ type: 'SET_IEM_RIG', rigType }),
      importIemFRFile,
      clearIemFR,
      importCustomDFFile,
      resetTargetToDefault,
      setLayerAField: (key, val) => dispatch({ type: 'SET_LAYER_A_FIELD', key, value: val }),
      resetLayerA: () => dispatch({ type: 'RESET_LAYER_A' }),
      setAuditionMode: (mode) => dispatch({ type: 'SET_AUDITION_MODE', mode }),
      setLayerBBypassed: (bypassed) => dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed }),
      setPreview10Band: (enabled) => dispatch({ type: 'SET_PREVIEW_10_BAND', enabled }),
      setConsolidationMode: (mode) => dispatch({ type: 'SET_CONSOLIDATION_MODE', mode }),
      setMasterVolumeNorm: (norm01) => dispatch({ type: 'SET_MASTER_VOLUME_NORM', norm01 }),
      setTrackNormalizeEnabled: (enabled) => dispatch({ type: 'SET_TRACK_NORMALIZE', enabled }),
      loadAudioFile,
      togglePlayPause,
      seekTrack,
      showToast,
      clearError,
    }),
    [
      state,
      activeTargetRef,
      layer0Filters,
      hasRealDfForActiveRig,
      isJm1BaseActive,
      hasLayer0Active,
      consolidationResult,
      importIemFRFile,
      clearIemFR,
      importCustomDFFile,
      resetTargetToDefault,
      loadAudioFile,
      togglePlayPause,
      seekTrack,
      showToast,
      clearError,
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
