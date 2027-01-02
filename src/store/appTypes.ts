import { type ListeningSet } from '../audio/rankedLoops.ts';
import type { ConsolidationMode, ConsolidationResult, ExportHardwareConstraints, FRCurve, LayerAAxis, LayerAState, LayerBFilter, LayerBKind, MySoundResult, PEQFilter, RigType, TargetKind, TargetReference } from '../types/index.ts';
import { type JointSource, type CreateLayerBOverrides, type StartingBaseMode, type TargetRegistry } from '../dsp/index.ts';
import { BijakLarasAudioEngine, type AudioEngineStatus, type AuditionMode, type LoadedTrackMeta, type LoudnessMatchMode, type SmartLoopWindows, type SweepChannelMode, type SweepGeneratorState, type SweepToneMode } from '../audio/index.ts';
import { type BijakLarasBackup, type CustomTargetRecord, type IEMRecord, type RestoreMode, type SessionRecord } from '../db/index.ts';
import { type NativeAudioRouteInfo } from '../native/index.ts';

export type AppTab = 'laras' | 'iem' | 'mysound';

export type LoopPreset = 'full' | 'bass' | 'vocal' | 'treble';

export type ActiveSheet = 'none' | 'confirm' | 'peakDip' | 'settings';

export interface NewIemWizardPreset {
  rigType: RigType;
  startingMode: StartingBaseMode;
}

export interface RigMySoundInfo {
  result: MySoundResult | null;
  targetRef: TargetReference;
  checksum: string | null;
}

export interface ActiveIemState {
  id: string | null;
  name: string;
  rigType: RigType;
  notes: string;
  rawFR: FRCurve | null;
  /**
   * Engine-only monitoring trim stored per IEM in IndexedDB.
   * Strictly excluded from /src/dsp/, Auto-Preamp, My Sound, and PEQ exports.
   */
  listeningTrimDb: number;
  startingTarget?: IEMRecord['startingTarget'];
  /** Starting baseline used when fitting Layer 0 ('ief2025' or 'mySound'). */
  startingMode: StartingBaseMode;
  /** Unique confirmed IEM count in My Sound when startingMode === 'mySound'. */
  startingMySoundCount: number;
}

export interface SaveIemInput {
  id?: string;
  name: string;
  rigType: RigType;
  notes: string;
  rawFR: FRCurve;
  startingMode?: StartingBaseMode;
}

export interface SaveSessionInput {
  qualityWeight: number;
  blindVerified: boolean;
  saveAsNeutral?: boolean;
}

export interface AppState {
  isHydrated: boolean;
  storageWarning: string | null;
  activeTab: AppTab;
  activeSheet: ActiveSheet;
  activeMySoundRig: RigType;
  iems: IEMRecord[];
  sessions: SessionRecord[];
  customTargetRecords: CustomTargetRecord[];
  activeIem: ActiveIemState;
  targetRegistry: TargetRegistry;
  layer0Filters: PEQFilter[];
  layerA: LayerAState;
  layerB: LayerBFilter[];
  /** Global linear scaling percentage (0..100%) applied cleanly across active Layer B filters. */
  layerBStrengthPct: number;
  tunedAtLayerA: LayerAState | null;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  /** Loudness matching mode during A/B comparisons ('auto' | 'off' | 'manual'). */
  loudnessMatchMode: LoudnessMatchMode;
  /** Relative tuned-vs-baseline trim (-6..+6 dB) when loudnessMatchMode === 'manual'. */
  manualMatchDb: number;
  /** Saved routing flags prior to engaging Tuned Sweep Lock; restored on exiting Peak & Dip. */
  sweepLockRestore: { preview10Band: boolean; layerBBypassed: boolean } | null;
  consolidationMode: ConsolidationMode;
  exportConstraints: ExportHardwareConstraints;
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
  /** Active Android audio output route (null on Web/PWA). */
  nativeAudioRoute: NativeAudioRouteInfo | null;
  errorMessage: string | null;
  toastMessage: string | null;
}

export type Action =
  | {
      type: 'HYDRATE_SUCCESS';
      iems: IEMRecord[];
      sessions: SessionRecord[];
      customTargets: CustomTargetRecord[];
      targetRegistry: TargetRegistry;
      activeIem: ActiveIemState;
      layer0Filters: PEQFilter[];
      layerA: LayerAState;
      layerB: LayerBFilter[];
      tunedAtLayerA: LayerAState | null;
      masterVolumeNorm: number;
      trackNormalizeEnabled: boolean;
      sweepOffsetDb: number;
      activeMySoundRig: RigType;
    }
  | { type: 'HYDRATE_FALLBACK'; warning: string }
  | { type: 'SET_TAB'; tab: AppTab }
  | { type: 'SET_SHEET'; sheet: ActiveSheet }
  | { type: 'SET_MY_SOUND_RIG'; rigType: RigType }
  | { type: 'SET_IEMS_AND_SESSIONS'; iems: IEMRecord[]; sessions: SessionRecord[] }
  | {
      type: 'LOAD_ACTIVE_IEM_RECORD';
      record: IEMRecord;
      rawFR: FRCurve;
      layer0Filters: PEQFilter[];
    }
  | { type: 'CLEAR_ACTIVE_IEM' }
  | {
      type: 'SET_CUSTOM_TARGETS';
      records: CustomTargetRecord[];
      registry: TargetRegistry;
      refitted?: {
        layer0Filters: PEQFilter[];
        targetId: string | null;
        startingTarget?: IEMRecord['startingTarget'];
        targetChecksum: string | null;
        startingMode: StartingBaseMode;
        startingMySoundCount: number;
      };
    }
  | { type: 'SET_LAYER_A_FIELD'; key: LayerAAxis; value: number }
  | { type: 'RESET_LAYER_A' }
  | { type: 'ADD_LAYER_B'; filter: LayerBFilter }
  | {
      type: 'UPDATE_LAYER_B';
      id: string;
      patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled' | 'reSeatVerified'>>;
    }
  | { type: 'TOGGLE_LAYER_B'; id: string }
  | { type: 'DELETE_LAYER_B'; id: string }
  | { type: 'SET_LAYER_B_STRENGTH'; pct: number }
  | { type: 'MARK_LAYER_B_REVIEWED'; id?: string }
  | { type: 'SET_AUDITION_MODE'; mode: AuditionMode }
  | { type: 'SET_LAYER_B_BYPASSED'; bypassed: boolean }
  | { type: 'SET_PREVIEW_10_BAND'; enabled: boolean }
  | { type: 'SET_LOUDNESS_MATCH_MODE'; mode: LoudnessMatchMode }
  | { type: 'SET_MANUAL_MATCH_DB'; db: number }
  | { type: 'ENGAGE_SWEEP_LOCK' }
  | { type: 'RELEASE_SWEEP_LOCK' }
  | { type: 'SET_CONSOLIDATION_MODE'; mode: ConsolidationMode }
  | { type: 'SET_EXPORT_CONSTRAINTS'; constraints: ExportHardwareConstraints }
  | { type: 'SET_MASTER_VOLUME_NORM'; norm01: number }
  | { type: 'SET_SWEEP_OFFSET_DB'; offsetDb: number }
  | { type: 'SET_TRACK_NORMALIZE'; enabled: boolean }
  | { type: 'SET_LOOP_PRESET'; preset: LoopPreset }
  | { type: 'SET_LOOP_WINDOWS'; windows: SmartLoopWindows | null; analyzing: boolean }
  | { type: 'SET_TRACK'; track: LoadedTrackMeta }
  | { type: 'SET_PLAYING'; isPlaying: boolean }
  | { type: 'SET_CURRENT_TIME'; sec: number }
  | { type: 'SYNC_ENGINE_STATUS'; status: AudioEngineStatus }
  | { type: 'SET_NATIVE_AUDIO_ROUTE'; route: NativeAudioRouteInfo | null }
  | { type: 'ADD_SESSION_LOCAL'; session: SessionRecord; resetLayerA?: boolean }
  | { type: 'REMOVE_SESSION_LOCAL'; sessionId: string }
  | { type: 'SET_ERROR'; message: string | null }
  | { type: 'CLEAR_ERROR_IF_MATCH'; message: string }
  | { type: 'SET_TOAST'; message: string | null };

export interface AppStoreContextValue {
  checkDevice: BijakLarasAudioEngine['checkDevice'];
  captureActivePEQ: BijakLarasAudioEngine['captureActivePEQ'];
  captureMusicPath: BijakLarasAudioEngine['captureMusicPath'];
  state: AppState;
  sweepState: SweepGeneratorState;
  dspFreqs: Float64Array;
  activeTargetRef: TargetReference;
  activeTargetChecksum: string | null;
  layer0Filters: PEQFilter[];
  /** Layer B filters scaled by `state.layerBStrengthPct` (0..100%), used 1:1 by audio, graph, and PEQ export. */
  effectiveLayerB: LayerBFilter[];
  hasRealDfForActiveRig: boolean;
  isBaseTargetActive: boolean;
  hasLayer0Active: boolean;
  layerBStale: boolean;
  consolidationResult: ConsolidationResult;
  jointControl?: { source?: JointSource; select: (enabled: boolean) => void };
  newIemWizardPreset: NewIemWizardPreset | null;
  getMySoundForRig: (rigType: RigType) => RigMySoundInfo;
  openNewIemWizard: (preset?: NewIemWizardPreset) => void;
  clearNewIemWizardPreset: () => void;
  setActiveTab: (tab: AppTab) => void;
  setActiveSheet: (sheet: ActiveSheet) => void;
  setActiveMySoundRig: (rigType: RigType) => void;
  selectIem: (iemId: string, goToLaras?: boolean) => Promise<void>;
  saveIemRecord: (input: SaveIemInput) => Promise<IEMRecord>;
  deleteIemRecord: (iemId: string, deleteSessions: boolean) => Promise<void>;
  deleteSessionRecord: (sessionId: string) => Promise<void>;
  importCustomDFFile: (file: File, rigType: RigType, targetKind?: TargetKind) => Promise<void>;
  removeCustomTarget: (targetId: string, rigType: RigType) => Promise<void>;
  setLayerAField: (key: LayerAAxis, value: number) => void;
  resetLayerA: () => void;
  addLayerBFilter: (
    kind: LayerBKind,
    fc: number,
    overrides?: CreateLayerBOverrides,
  ) => LayerBFilter | null;
  updateLayerBFilter: (
    id: string,
    patch: Partial<Pick<LayerBFilter, 'fc' | 'gain' | 'q' | 'enabled' | 'reSeatVerified'>>,
  ) => void;
  toggleLayerBFilter: (id: string) => void;
  deleteLayerBFilter: (id: string) => void;
  setLayerBStrengthPct: (pct: number) => void;
  markLayerBReviewed: () => void;
  markLayerBFilterReviewed: (id: string) => void;
  setAuditionMode: (mode: AuditionMode) => void;
  setLayerBBypassed: (bypassed: boolean) => void;
  saveAsNeutralChoice: boolean;
  setSaveAsNeutralChoice: (value: boolean) => void;
  setPreview10Band: (enabled: boolean) => void;
  setLoudnessMatchMode: (mode: LoudnessMatchMode) => void;
  setManualMatchDb: (db: number) => void;
  pulseBlindSwitchTransition: () => void;
  applyAuditionRouting: (routing: {
    auditionMode: AuditionMode;
    layerBBypassed: boolean;
    preview10Band: boolean;
    loudnessMatchMode?: LoudnessMatchMode;
  }) => void;
  setConsolidationMode: (mode: ConsolidationMode) => void;
  setExportConstraints: (constraints: ExportHardwareConstraints) => void;
  setMasterVolumeNorm: (norm01: number) => void;
  setSweepOffsetDb: (offsetDb: number) => void;
  setTrackNormalizeEnabled: (enabled: boolean) => void;
  selectLoopPreset: (preset: LoopPreset, options?: { restartFromWindowStart?: boolean }) => void;
  shiftActiveLoopWindow: (deltaSec: number) => void;
  flushPendingWrites: () => Promise<void>;
  listeningSet: ListeningSet | null;
  rankedBusy: boolean;
  scanProgress: string;
  selectRankedLoop: (category: LoopPreset, rank?: number, whole?: boolean, files?: File[]) => Promise<void>;
  loadAudioFile: (file: File) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  ensureMusicPlaying: () => Promise<void>;
  pauseMusic: () => void;
  seekTrack: (sec: number) => void;
  startSweep: (fcHz?: number, toneMode?: SweepToneMode) => Promise<void>;
  stopSweep: () => void;
  setSweepFrequency: (fcHz: number) => void;
  setSweepToneMode: (mode: SweepToneMode) => void;
  setSweepChannelMode: (mode: SweepChannelMode) => void;
  setSweepNeighborActive: (active: boolean) => void;
  setSweepNeighborBounds: (startHz: number | null, endHz: number | null) => void;
  setRefinementHeadroomLock: (locked: boolean) => void;
  saveConfirmedSession: (input: SaveSessionInput) => Promise<SessionRecord | null>;
  exportBackup: () => Promise<void>;
  applyBackupRestore: (
    backup: BijakLarasBackup,
    mode: RestoreMode,
  ) => Promise<{ iemCount: number; sessionCount: number; targetCount: number }>;
  resetAllAppData: () => Promise<void>;
  showToast: (message: string) => void;
  clearError: () => void;
}
