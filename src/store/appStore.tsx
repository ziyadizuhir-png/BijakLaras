import {
  createContext,
  useCallback,
  useContext,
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
  FRCurve,
  IEMSessionSnapshot,
  LayerAState,
  LayerBFilter,
  LayerBKind,
  PEQFilter,
  RigType,
  TargetKind,
  TargetReference,
} from '../types/index.ts';
import {
  clampLayerA,
  clampLayerBFilter,
  consolidatePEQ,
  createDefaultTargetRegistry,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_JM1_MODIFIER,
  DEFAULT_LAYER_A,
  DEFAULT_MAX_HZ,
  DEFAULT_MIN_HZ,
  DEFAULT_PPO,
  fitAutoEQ,
  getDefaultTargetForRig,
  getTargetReferenceForRig,
  isLayerBStale,
  parseCustomDFTarget,
  parseFRText,
  resolveBaseTarget,
  withTargetReference,
  type CreateLayerBOverrides,
  type TargetRegistry,
} from '../dsp/index.ts';
import {
  analyzeAudioBufferSmartLoops,
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  clampSweepOffsetDb,
  sliderToMasterDb,
  type AudioEngineStatus,
  type AuditionMode,
  type LoadedTrackMeta,
  type NeighborMode,
  type SmartLoopWindows,
  type SweepGeneratorState,
  type SweepToneMode,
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

export interface SaveSessionInput {
  qualityWeight: number;
  blindVerified: boolean;
  saveAsNeutral?: boolean;
}

export interface AppState {
  activeTab: AppTab;
  activeSheet: ActiveSheet;
  activeIem: ActiveIemState;
  targetRegistry: TargetRegistry;
  layerA: LayerAState;
  layerB: LayerBFilter[];
  tunedAtLayerA: LayerAState | null;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  consolidationMode: ConsolidationMode;
  masterVolumeNorm: number;
  sweepOffsetDb: number;
  trackNormalizeEnabled: boolean;
  activeLoopPreset: LoopPreset;
  loopWindows: SmartLoopWindows | null;
  loopAnalyzing: boolean;
  track: LoadedTrackMeta | null;
  isPlaying: boolean;
  currentTimeSec: number;
  engineStatus: AudioEngineStatus;
  confirmedSessions: IEMSessionSnapshot[];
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

const INITIAL_SWEEP_STATE: SweepGeneratorState = {
  isPlaying: false,
  fcHz: 7800,
  toneMode: 'warble',
  neighborActive: false,
  neighborMode: 'lowerHalfOct',
  neighborPhase: 'target',
  activeHz: 7800,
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
  tunedAtLayerA: null,
  auditionMode: 'tuned',
  layerBBypassed: false,
  preview10Band: false,
  consolidationMode: 'full',
  masterVolumeNorm: DEFAULT_MASTER_VOLUME_NORM,
  sweepOffsetDb: 0,
  trackNormalizeEnabled: true,
  activeLoopPreset: 'full',
  loopWindows: null,
  loopAnalyzing: false,
  track: null,
  isPlaying: false,
  currentTimeSec: 0,
  engineStatus: INITIAL_ENGINE_STATUS,
  confirmedSessions: [],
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
  | { type: 'ADD_LAYER_B'; filter: LayerBFilter }
  | { type: 'UPDATE_LAYER_B'; id: string; patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled'>> }
  | { type: 'TOGGLE_LAYER_B'; id: string }
  | { type: 'DELETE_LAYER_B'; id: string }
  | { type: 'MARK_LAYER_B_REVIEWED' }
  | { type: 'SET_AUDITION_MODE'; mode: AuditionMode }
  | { type: 'SET_LAYER_B_BYPASSED'; bypassed: boolean }
  | { type: 'SET_PREVIEW_10_BAND'; enabled: boolean }
  | { type: 'SET_CONSOLIDATION_MODE'; mode: ConsolidationMode }
  | { type: 'SET_MASTER_VOLUME_NORM'; norm01: number }
  | { type: 'SET_SWEEP_OFFSET_DB'; offsetDb: number }
  | { type: 'SET_TRACK_NORMALIZE'; enabled: boolean }
  | { type: 'SET_LOOP_PRESET'; preset: LoopPreset }
  | { type: 'SET_LOOP_WINDOWS'; windows: SmartLoopWindows | null; analyzing: boolean }
  | { type: 'SET_TRACK'; track: LoadedTrackMeta }
  | { type: 'SET_PLAYING'; isPlaying: boolean }
  | { type: 'SET_CURRENT_TIME'; sec: number }
  | { type: 'SYNC_ENGINE_STATUS'; status: AudioEngineStatus }
  | { type: 'SAVE_CONFIRMED_SESSION'; snapshot: IEMSessionSnapshot; resetLayerA?: boolean }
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
        // Reset IEM-specific Peak & Dip cuts/fills when switching to a different FR curve
        layerB: [],
        tunedAtLayerA: null,
        layerBBypassed: false,
        auditionMode:
          action.rawFR === null && state.auditionMode === 'jm1Base' ? 'tuned' : state.auditionMode,
      };
    case 'SET_TARGET_REGISTRY':
      return { ...state, targetRegistry: action.registry };
    case 'SET_LAYER_A_FIELD': {
      const next = clampLayerA({ ...state.layerA, [action.key]: action.value });
      return { ...state, layerA: next };
    }
    case 'RESET_LAYER_A':
      return { ...state, layerA: DEFAULT_LAYER_A };
    case 'ADD_LAYER_B':
      return {
        ...state,
        layerB: [...state.layerB, action.filter],
        tunedAtLayerA: { ...state.layerA },
      };
    case 'UPDATE_LAYER_B':
      return {
        ...state,
        layerB: state.layerB.map((f) =>
          f.id === action.id ? clampLayerBFilter({ ...f, ...action.patch }) : f,
        ),
        tunedAtLayerA: { ...state.layerA },
      };
    case 'TOGGLE_LAYER_B':
      return {
        ...state,
        layerB: state.layerB.map((f) =>
          f.id === action.id ? { ...f, enabled: !f.enabled } : f,
        ),
      };
    case 'DELETE_LAYER_B': {
      const nextLayerB = state.layerB.filter((f) => f.id !== action.id);
      return {
        ...state,
        layerB: nextLayerB,
        tunedAtLayerA: nextLayerB.length === 0 ? null : state.tunedAtLayerA,
      };
    }
    case 'MARK_LAYER_B_REVIEWED':
      return {
        ...state,
        tunedAtLayerA: { ...state.layerA },
      };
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
    case 'SET_SWEEP_OFFSET_DB':
      return { ...state, sweepOffsetDb: clampSweepOffsetDb(action.offsetDb) };
    case 'SET_TRACK_NORMALIZE':
      return { ...state, trackNormalizeEnabled: action.enabled };
    case 'SET_LOOP_PRESET':
      return { ...state, activeLoopPreset: action.preset };
    case 'SET_LOOP_WINDOWS':
      return { ...state, loopWindows: action.windows, loopAnalyzing: action.analyzing };
    case 'SET_TRACK':
      return {
        ...state,
        track: action.track,
        currentTimeSec: 0,
        activeLoopPreset: 'full',
        loopWindows: {
          full: { startSec: 0, endSec: action.track.durationSec },
          bass: { startSec: 0, endSec: action.track.durationSec },
          vocal: { startSec: 0, endSec: action.track.durationSec },
          treble: { startSec: 0, endSec: action.track.durationSec },
        },
        loopAnalyzing: true,
        errorMessage: null,
      };
    case 'SET_PLAYING':
      return { ...state, isPlaying: action.isPlaying };
    case 'SET_CURRENT_TIME':
      return { ...state, currentTimeSec: action.sec };
    case 'SYNC_ENGINE_STATUS':
      return { ...state, engineStatus: action.status };
    case 'SAVE_CONFIRMED_SESSION':
      return {
        ...state,
        layerA: action.resetLayerA ? DEFAULT_LAYER_A : state.layerA,
        confirmedSessions: [...state.confirmedSessions, action.snapshot],
      };
    case 'SET_ERROR':
      return { ...state, errorMessage: action.message };
    case 'SET_TOAST':
      return { ...state, toastMessage: action.message };
  }
}

export interface AppStoreContextValue {
  state: AppState;
  sweepState: SweepGeneratorState;
  activeTargetRef: TargetReference;
  layer0Filters: PEQFilter[];
  hasRealDfForActiveRig: boolean;
  isJm1BaseActive: boolean;
  hasLayer0Active: boolean;
  layerBStale: boolean;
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
  addLayerBFilter: (
    kind: LayerBKind,
    fc: number,
    overrides?: CreateLayerBOverrides,
  ) => LayerBFilter | null;
  updateLayerBFilter: (
    id: string,
    patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled'>>,
  ) => void;
  toggleLayerBFilter: (id: string) => void;
  deleteLayerBFilter: (id: string) => void;
  markLayerBReviewed: () => void;
  setAuditionMode: (mode: AuditionMode) => void;
  setLayerBBypassed: (bypassed: boolean) => void;
  setPreview10Band: (enabled: boolean) => void;
  setConsolidationMode: (mode: ConsolidationMode) => void;
  setMasterVolumeNorm: (norm01: number) => void;
  setSweepOffsetDb: (offsetDb: number) => void;
  setTrackNormalizeEnabled: (enabled: boolean) => void;
  selectLoopPreset: (preset: LoopPreset) => void;
  loadAudioFile: (file: File) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  ensureMusicPlaying: () => Promise<void>;
  pauseMusic: () => void;
  seekTrack: (sec: number) => void;
  startSweep: (fcHz?: number, toneMode?: SweepToneMode) => Promise<void>;
  stopSweep: () => void;
  setSweepFrequency: (fcHz: number) => void;
  setSweepToneMode: (mode: SweepToneMode) => void;
  setSweepNeighborActive: (active: boolean) => void;
  setSweepNeighborMode: (mode: NeighborMode) => void;
  saveConfirmedSession: (input: SaveSessionInput) => IEMSessionSnapshot;
  showToast: (message: string) => void;
  clearError: () => void;
}

const AppStoreContext = createContext<AppStoreContextValue | null>(null);

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [sweepState, setSweepState] = useState<SweepGeneratorState>(INITIAL_SWEEP_STATE);
  const engineRef = useRef<BijakLarasAudioEngine | null>(null);
  const sweepGenRef = useRef<BijakLarasSweepGenerator | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  if (!engineRef.current) {
    engineRef.current = new BijakLarasAudioEngine();
  }
  if (!sweepGenRef.current) {
    sweepGenRef.current = new BijakLarasSweepGenerator(engineRef.current);
  }

  // Subscribe React state to SweepGenerator updates
  useEffect(() => {
    const gen = sweepGenRef.current;
    if (!gen) return;
    return gen.subscribe((next) => setSweepState(next));
  }, []);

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
  const layer0Filters = useMemo<PEQFilter[]>(() => {
    if (!state.activeIem.rawFR || activeTargetRef.isPlaceholder) {
      return [];
    }
    const sr = state.engineStatus.sampleRate;
    const baseTarget = resolveBaseTarget(activeTargetRef, DEFAULT_JM1_MODIFIER, sr);
    return fitAutoEQ(state.activeIem.rawFR, baseTarget, { sampleRate: sr });
  }, [state.activeIem.rawFR, activeTargetRef, state.engineStatus.sampleRate]);

  const hasLayer0Active = layer0Filters.length > 0;

  const layerBStale = useMemo(
    () =>
      state.layerB.length > 0 &&
      isLayerBStale(state.tunedAtLayerA ?? undefined, state.layerA, 1.0),
    [state.layerB.length, state.tunedAtLayerA, state.layerA],
  );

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
    engineRef.current?.setMasterVolumeNormalized(state.masterVolumeNorm);
  }, [state.masterVolumeNorm]);

  // Sync bounded Paras Sweep offset (0..+12 dB)
  useEffect(() => {
    engineRef.current?.setSweepTrimOffsetDb(state.sweepOffsetDb);
  }, [state.sweepOffsetDb]);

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

  // Dispose engine & sweep generator cleanly on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      sweepGenRef.current?.dispose();
      void engineRef.current?.dispose();
    };
  }, []);

  const stopSweep = useCallback(() => {
    sweepGenRef.current?.stop();
  }, []);

  const pauseMusic = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.pause();
    dispatch({ type: 'SET_PLAYING', isPlaying: false });
    dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
  }, []);

  const setActiveSheet = useCallback(
    (sheet: ActiveSheet) => {
      // Leaving Peak & Dip always stops any running sweep and restores Layer B active
      if (state.activeSheet === 'peakDip' && sheet !== 'peakDip') {
        sweepGenRef.current?.stop();
        dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed: false });
      }
      // Leaving Confirm sheet restores auditionMode to 'tuned' so user hears their active tuning on Laras
      if (state.activeSheet === 'confirm' && sheet !== 'confirm') {
        dispatch({ type: 'SET_AUDITION_MODE', mode: 'tuned' });
      }
      dispatch({ type: 'SET_SHEET', sheet });
    },
    [state.activeSheet],
  );

  const loadAudioFile = useCallback(async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      sweepGenRef.current?.stop();
      const meta = await engine.loadAudioFile(file);
      dispatch({ type: 'SET_TRACK', track: meta });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });

      const buffer = engine.getAudioBuffer();
      if (buffer) {
        const analysis = await analyzeAudioBufferSmartLoops(buffer, meta.name);
        dispatch({ type: 'SET_LOOP_WINDOWS', windows: analysis.windows, analyzing: false });
      } else {
        dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuatkan fail audio.';
      dispatch({ type: 'SET_ERROR', message: msg });
      dispatch({ type: 'SET_LOOP_WINDOWS', windows: null, analyzing: false });
    }
  }, []);

  const ensureMusicPlaying = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !state.track) return;
    // Never overlap sweep and music
    sweepGenRef.current?.stop();
    if (!state.isPlaying) {
      await engine.play();
      dispatch({ type: 'SET_PLAYING', isPlaying: true });
      dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
    }
  }, [state.isPlaying, state.track]);

  const togglePlayPause = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !state.track) return;
    try {
      dispatch({ type: 'SET_ERROR', message: null });
      if (state.isPlaying) {
        engine.pause();
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
      } else {
        // Stop any sweep cleanly before resuming music
        sweepGenRef.current?.stop();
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

  const selectLoopPreset = useCallback(
    (preset: LoopPreset) => {
      const engine = engineRef.current;
      if (!state.track || !engine) {
        showToast('Muat naik lagu lokal dahulu untuk gunakan Smart Loop.');
        return;
      }
      if (state.loopAnalyzing && preset !== 'full') {
        showToast('Menganalisis segmen Smart Loop FFT...');
        return;
      }
      dispatch({ type: 'SET_LOOP_PRESET', preset });
      if (preset === 'full') {
        engine.setLoopWindow(0, null);
        return;
      }
      const win = state.loopWindows?.[preset];
      if (win) {
        engine.setLoopWindow(win.startSec, win.endSec);
        dispatch({ type: 'SET_CURRENT_TIME', sec: engine.getCurrentTimeSec() });
      }
    },
    [state.track, state.loopAnalyzing, state.loopWindows, showToast],
  );

  // Start post-EQ sweep/warble/noise — automatically pauses music first so sources never clash
  const startSweep = useCallback(
    async (fcHz?: number, toneMode?: SweepToneMode) => {
      const engine = engineRef.current;
      const gen = sweepGenRef.current;
      if (!engine || !gen) return;
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        if (state.isPlaying) {
          engine.pause();
          dispatch({ type: 'SET_PLAYING', isPlaying: false });
        }
        await gen.start(fcHz, toneMode);
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engine.getStatus() });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal memulakan nada sweep.';
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.isPlaying],
  );

  const setSweepFrequency = useCallback((fcHz: number) => {
    sweepGenRef.current?.setFrequency(fcHz);
  }, []);

  const setSweepToneMode = useCallback((mode: SweepToneMode) => {
    sweepGenRef.current?.setToneMode(mode);
  }, []);

  const setSweepNeighborActive = useCallback((active: boolean) => {
    sweepGenRef.current?.setNeighborActive(active);
  }, []);

  const setSweepNeighborMode = useCallback((mode: NeighborMode) => {
    sweepGenRef.current?.setNeighborMode(mode);
  }, []);

  const addLayerBFilter = useCallback(
    (
      kind: LayerBKind,
      fc: number,
      overrides?: CreateLayerBOverrides,
    ): LayerBFilter | null => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const created = createLayerBFilter(kind, fc, state.layerB.length, {
          id: `layerB-${kind}-${Math.round(fc)}-${Date.now().toString(36)}`,
          ...overrides,
        });
        dispatch({ type: 'ADD_LAYER_B', filter: created });
        return created;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menambah penapis Peak & Dip.';
        dispatch({ type: 'SET_ERROR', message: msg });
        return null;
      }
    },
    [state.layerB.length],
  );

  const updateLayerBFilter = useCallback(
    (id: string, patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled'>>) => {
      dispatch({ type: 'UPDATE_LAYER_B', id, patch });
    },
    [],
  );

  const toggleLayerBFilter = useCallback((id: string) => {
    dispatch({ type: 'TOGGLE_LAYER_B', id });
  }, []);

  const deleteLayerBFilter = useCallback((id: string) => {
    dispatch({ type: 'DELETE_LAYER_B', id });
  }, []);

  const markLayerBReviewed = useCallback(() => {
    dispatch({ type: 'MARK_LAYER_B_REVIEWED' });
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

  const saveConfirmedSession = useCallback(
    ({ qualityWeight, blindVerified, saveAsNeutral = false }: SaveSessionInput): IEMSessionSnapshot => {
      const iemName = state.activeIem.name.trim() || 'IEM Tanpa Nama';
      const iemId =
        iemName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'iem-default';

      const fallbackRawFR: FRCurve = {
        freqs: new Float64Array(DSP_FREQS),
        spl: new Float64Array(DSP_FREQS.length),
        ppo: 48,
        rigType: state.activeIem.rigType,
        sourceName: iemName,
        normalizedAtHz: 1000,
        extrapolatedLow: false,
        extrapolatedHigh: false,
      };

      const savedLayerA: LayerAState = saveAsNeutral ? { ...DEFAULT_LAYER_A } : { ...state.layerA };

      const snapshot: IEMSessionSnapshot = {
        iemId: `${state.activeIem.rigType.toLowerCase()}-${iemId}`,
        sessionId: `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        rigType: state.activeIem.rigType,
        rawFR: state.activeIem.rawFR ?? fallbackRawFR,
        layer0Filters: layer0Filters.map((f) => ({ ...f })),
        layerA: savedLayerA,
        layerB: state.layerB.map((f) => ({ ...f })),
        // Metadata only for Phase 2/4 engine volume continuity — NEVER enters DSP/PEQ/My Sound
        listeningTrimDb: state.activeIem.listeningTrimDb,
        qualityWeight,
        blindVerified,
        confirmedAt: Date.now(),
      };

      if (state.tunedAtLayerA) {
        snapshot.tunedAtLayerA = { ...state.tunedAtLayerA };
      }

      dispatch({
        type: 'SAVE_CONFIRMED_SESSION',
        snapshot,
        resetLayerA: saveAsNeutral,
      });

      const nextCount = state.confirmedSessions.length + 1;
      showToast(`Sesi disahkan & disimpan dalam memori (${nextCount} sesi).`);
      return snapshot;
    },
    [
      state.activeIem,
      state.layerA,
      state.layerB,
      state.tunedAtLayerA,
      state.confirmedSessions.length,
      layer0Filters,
      showToast,
    ],
  );

  const value = useMemo<AppStoreContextValue>(
    () => ({
      state,
      sweepState,
      activeTargetRef,
      layer0Filters,
      hasRealDfForActiveRig,
      isJm1BaseActive,
      hasLayer0Active,
      layerBStale,
      consolidationResult,
      setActiveTab: (tab) => dispatch({ type: 'SET_TAB', tab }),
      setActiveSheet,
      setIemName: (name) => dispatch({ type: 'SET_IEM_NAME', name }),
      setIemRig: (rigType) => dispatch({ type: 'SET_IEM_RIG', rigType }),
      importIemFRFile,
      clearIemFR,
      importCustomDFFile,
      resetTargetToDefault,
      setLayerAField: (key, val) => dispatch({ type: 'SET_LAYER_A_FIELD', key, value: val }),
      resetLayerA: () => dispatch({ type: 'RESET_LAYER_A' }),
      addLayerBFilter,
      updateLayerBFilter,
      toggleLayerBFilter,
      deleteLayerBFilter,
      markLayerBReviewed,
      setAuditionMode: (mode) => dispatch({ type: 'SET_AUDITION_MODE', mode }),
      setLayerBBypassed: (bypassed) => dispatch({ type: 'SET_LAYER_B_BYPASSED', bypassed }),
      setPreview10Band: (enabled) => dispatch({ type: 'SET_PREVIEW_10_BAND', enabled }),
      setConsolidationMode: (mode) => dispatch({ type: 'SET_CONSOLIDATION_MODE', mode }),
      setMasterVolumeNorm: (norm01) => dispatch({ type: 'SET_MASTER_VOLUME_NORM', norm01 }),
      setSweepOffsetDb: (offsetDb) => dispatch({ type: 'SET_SWEEP_OFFSET_DB', offsetDb }),
      setTrackNormalizeEnabled: (enabled) => dispatch({ type: 'SET_TRACK_NORMALIZE', enabled }),
      selectLoopPreset,
      loadAudioFile,
      togglePlayPause,
      ensureMusicPlaying,
      pauseMusic,
      seekTrack,
      startSweep,
      stopSweep,
      setSweepFrequency,
      setSweepToneMode,
      setSweepNeighborActive,
      setSweepNeighborMode,
      saveConfirmedSession,
      showToast,
      clearError,
    }),
    [
      state,
      sweepState,
      activeTargetRef,
      layer0Filters,
      hasRealDfForActiveRig,
      isJm1BaseActive,
      hasLayer0Active,
      layerBStale,
      consolidationResult,
      setActiveSheet,
      importIemFRFile,
      clearIemFR,
      importCustomDFFile,
      resetTargetToDefault,
      addLayerBFilter,
      updateLayerBFilter,
      toggleLayerBFilter,
      deleteLayerBFilter,
      markLayerBReviewed,
      selectLoopPreset,
      loadAudioFile,
      togglePlayPause,
      ensureMusicPlaying,
      pauseMusic,
      seekTrack,
      startSweep,
      stopSweep,
      setSweepFrequency,
      setSweepToneMode,
      setSweepNeighborActive,
      setSweepNeighborMode,
      saveConfirmedSession,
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
