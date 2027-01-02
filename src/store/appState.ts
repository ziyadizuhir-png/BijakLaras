import type { ExportHardwareConstraints } from '../types/index.ts';
import { createDefaultTargetRegistry, createLogGrid, DEFAULT_EXPORT_CONSTRAINTS, DEFAULT_LAYER_A, DEFAULT_MAX_HZ, DEFAULT_MIN_HZ, DEFAULT_PPO, sanitizeExportConstraints } from '../dsp/index.ts';
import { computeAbcNeighborFreqs, sliderToMasterDb, type AudioEngineStatus, type SweepGeneratorState } from '../audio/index.ts';
import { sanitizeListeningTrimDb } from '../db/index.ts';
import type { ActiveIemState, AppState } from './appTypes.ts';

export const DEFAULT_MASTER_VOLUME_NORM = 0.9;

export // ~ -4 dB comfortable startup level with +4 dB upward room
const DEFAULT_LISTENING_TRIM_DB = sanitizeListeningTrimDb(sliderToMasterDb(DEFAULT_MASTER_VOLUME_NORM));

export const DSP_FREQS = createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO);

export const DRAFT_DEBOUNCE_MS = 350;

export const WRITE_RETRY_DELAYS_MS = [1000, 2000] as const;

const INITIAL_ENGINE_STATUS: AudioEngineStatus = {
  initialized: false,
  sampleRate: 48000,
  usingWorklet: false,
  activeBranch: 'fullEngine',
  auditionMode: 'tuned',
  layerBBypassed: false,
  preview10Band: false,
  tuningContext: 'liveLaras',
  loudnessMatchMode: 'auto',
  manualMatchDb: 0,
  refinementHeadroomLocked: false,
  preampFullDb: 0,
  preamp10BandDb: 0,
  abMatchDb: 0,
  isPlaying: false,
  currentTimeSec: 0,
  durationSec: 0,
  trackTrimDb: 0,
  trackNormalizeEnabled: true,
};

export const INITIAL_SWEEP_STATE: SweepGeneratorState = {
  isPlaying: false,
  fcHz: 7800,
  toneMode: 'sine',
  channelMode: 'stereo',
  neighborActive: false,
  neighborPhase: 'B',
  abcFreqs: computeAbcNeighborFreqs(7800),
  activeHz: 7800,
};

export const EMPTY_ACTIVE_IEM: ActiveIemState = {
  id: null,
  name: '',
  rigType: 'BK-5128',
  notes: '',
  rawFR: null,
  listeningTrimDb: DEFAULT_LISTENING_TRIM_DB,
  startingMode: 'ief2025',
  startingMySoundCount: 0,
};

const EXPORT_CONSTRAINTS_STORAGE_KEY = 'bijak-laras:export-constraints';

function loadSavedExportConstraints(): ExportHardwareConstraints {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_EXPORT_CONSTRAINTS;
  }
  try {
    const raw = window.localStorage.getItem(EXPORT_CONSTRAINTS_STORAGE_KEY);
    if (!raw) return DEFAULT_EXPORT_CONSTRAINTS;
    const parsed = JSON.parse(raw) as Partial<ExportHardwareConstraints>;
    return sanitizeExportConstraints(parsed);
  } catch {
    return DEFAULT_EXPORT_CONSTRAINTS;
  }
}

export function saveExportConstraints(constraints: ExportHardwareConstraints): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(EXPORT_CONSTRAINTS_STORAGE_KEY, JSON.stringify(constraints));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export const initialState: AppState = {
  isHydrated: false,
  storageWarning: null,
  activeTab: 'laras',
  activeSheet: 'none',
  activeMySoundRig: 'BK-5128',
  iems: [],
  sessions: [],
  customTargetRecords: [],
  activeIem: EMPTY_ACTIVE_IEM,
  targetRegistry: createDefaultTargetRegistry(),
  layer0Filters: [],
  layerA: DEFAULT_LAYER_A,
  layerB: [],
  layerBStrengthPct: 100,
  tunedAtLayerA: null,
  auditionMode: 'tuned',
  layerBBypassed: false,
  preview10Band: true,
  loudnessMatchMode: 'auto',
  manualMatchDb: 0,
  sweepLockRestore: null,
  consolidationMode: 'full',
  exportConstraints: loadSavedExportConstraints(),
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
  nativeAudioRoute: null,
  errorMessage: null,
  toastMessage: null,
};
