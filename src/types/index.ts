/**
 * Strict core data contracts for Bijak Laras (Phase 1 DSP & future Phases 2–5).
 */

export type RigType = 'BK-5128' | 'IEC-711' | 'OTHER';

export type FilterType = 'PK' | 'LSC' | 'HSC';

export interface PEQFilter {
  id: string;
  enabled: boolean;
  type: FilterType;
  /** Center or corner frequency in Hz. */
  fc: number;
  /** Filter gain in dB. */
  gain: number;
  /** Quality factor (RBJ / AutoEq shelf Q convention). */
  q: number;
}

export type LayerBKind = 'peak' | 'dip';

export interface LayerBFilter extends PEQFilter {
  kind: LayerBKind;
  /** Snapshot of Layer A when this specific Layer B filter was created, edited, or reviewed. */
  tunedAtLayerA?: LayerAState;
  /**
   * Combined Layer 0 + Layer A magnitude response (dB) evaluated at `fc` when this filter
   * was created or hearing-reviewed (quantized to 0.1 dB). Enables frequency-aware stale checks.
   */
  tunedBaseDbAtFc?: number;
  /**
   * Combined Layer 0 + Layer A magnitude response (dB) across the filter's -3 dB bandwidth
   * (`[fLow, fc, fHigh]`) when created or hearing-reviewed. Catches skirt/bandwidth shifts.
   */
  tunedBaseBandDb?: {
    low: number;
    center: number;
    high: number;
  };
  /** Optional 1-tap Re-Seat check confirming a 6–14 kHz resonance persists after removing & re-inserting the IEM. */
  reSeatVerified?: boolean;
}

/**
 * Active Phase 1 macro slider axes (Hibrid C: 3 orthogonal bands).
 */
export type LayerAAxis = 'bass' | 'vocal' | 'treble';

/**
 * Layer A: 3 fixed orthogonal macro taste controls (Hibrid C on IEF Preference 2025).
 * Optional `schema: 'v1_4slider'` + `legacyTilt`/`legacyAir` fields are read-only
 * compatibility metadata preserved for historical v1 sessions & backups.
 */
export interface LayerAState {
  /** Low shelf at 85 Hz, Q = 0.707 (-6.0 to +5.0 dB). */
  bass: number;
  /** Peaking at 2000 Hz, Q = 0.8 (-3.5 to +3.5 dB). */
  vocal: number;
  /** High shelf at 4800 Hz, Q = 0.707 (-5.0 to +6.0 dB). */
  treble: number;
  /** Optional schema version marker; omitted or `'v2_3slider'` uses Hibrid C 3-slider DSP. */
  schema?: 'v1_4slider' | 'v2_3slider';
  /** Read-only legacy v1 tilt (-3..+3 dB) for bit-exact historical v1 session playback/My Sound. */
  legacyTilt?: number;
  /** Read-only legacy v1 air (-4.5..+4.5 dB) for bit-exact historical v1 session playback/My Sound. */
  legacyAir?: number;
}

export type ConsolidationMode = 'full' | 'tasteOnly' | 'sweepOnly';

export interface FRCurve {
  /** Absolute L/R difference after midband alignment, only for paired imports. */
  lr?: { differenceDb: Float64Array; weighting: boolean };
  freqs: Float64Array;
  spl: Float64Array;
  ppo: 48;
  rigType?: RigType;
  sourceName?: string;
  normalizedAtHz: 1000;
  extrapolatedLow: boolean;
  extrapolatedHigh: boolean;
  /** Lowest originally measured frequency in Hz before grid interpolation/extrapolation. */
  minMeasuredHz?: number;
  /** Highest originally measured frequency in Hz before grid interpolation/extrapolation. */
  maxMeasuredHz?: number;
}

export type TargetKind = 'raw_df' | 'final_base_target';

export type TargetSource = 'builtin' | 'user_provided' | 'custom_import';

export interface TargetReference {
  id: string;
  name: string;
  rigType: RigType;
  curve: FRCurve;
  isPlaceholder: boolean;
  source: TargetSource;
  /**
   * Distinguishes raw Diffuse Field curves (`raw_df`, requiring tilt + bass modifier)
   * from pre-tilted/pre-shelved final base targets (`final_base_target`, used directly
   * without re-applying modifiers to prevent double-tilt / double-bass).
   */
  targetKind: TargetKind;
}

export interface TargetModifier {
  /** Spectral tilt slope in dB per octave (default: -1.0). */
  tiltDbPerOct: number;
  /** Low-shelf bass boost in dB (default: +2.0). */
  bassShelfDb: number;
  /** Low-shelf corner frequency in Hz (default: 105). */
  bassShelfFc: number;
  /** Low-shelf Q factor in AutoEq/RBJ convention (default: 0.707). */
  bassShelfQ: number;
}

export type ExportPresetId = 'standard10' | 'protocolMicro8' | 'tws5pk' | 'custom';

export interface ExportHardwareConstraints {
  presetId: ExportPresetId;
  /** Maximum PEQ filters allowed by target hardware (1..10). */
  maxBands: number;
  /** Whether low/high shelf filters (LSC/HSC) are supported; false = PK only. */
  allowShelves: boolean;
  /** Minimum gain in dB (e.g. -12). */
  minGain: number;
  /** Maximum gain in dB (e.g. +10 or +12). */
  maxGain: number;
  /** Minimum Q factor (e.g. 0.5). */
  minQ: number;
  /** Maximum Q factor (e.g. 10.0). */
  maxQ: number;
  /** Preamp rounding step in dB (default 0.1; 1.0 for whole-dB hardware like CrinEar Protocol Micro). */
  preampStepDb?: number;
}

export interface ConsolidationResult {
  mode: ConsolidationMode;
  filters: PEQFilter[];
  preampDb: number;
  bandCount: number;
  maxBands: number;
  reservedLayerBCount: number;
  tonalBudget: number;
  tonalSlotsExhausted: boolean;
  dialedOnTunedCurve: boolean;
  headroomWarning: boolean;
  rmseDb: number;
  maxErrorDb: number;
  /** Perceptually weighted RMSE (1.0 <= 6 kHz, 0.5 @ 10 kHz, 0.2 @ 20 kHz). */
  weightedRmseDb?: number;
  /** Estimated band-mean errors on the current fit grid, before preamp. */
  erb?: { rmseDb: number; worstDb: number; lowHz: number; highHz: number };
  /** Local RMSE inside active Layer B resonance -3 dB bandwidths (0 when no active Layer B). */
  localResonanceErrorDb?: number;
  /** Allocation strategy selected for this export ('hybrid' fast-path or 'adaptive' constrained fallback). */
  allocationStrategy?: 'hybrid' | 'adaptive' | 'joint';
}

/**
 * Immutable consolidated PEQ snapshot captured at the exact moment a session is confirmed.
 * Guarantees historical sessions export the exact filters, preamp, sampleRate, and solver version
 * verified by the user even if solver heuristics evolve later.
 */
export interface ConfirmedPEQSnapshot {
  mode: ConsolidationMode;
  filters: PEQFilter[];
  preampDb: number;
  sampleRate: number;
  solverVersion: string;
  bandCount: number;
  headroomWarning: boolean;
  rmseDb: number;
  maxErrorDb: number;
}

/** JSON-safe copy of the actual fit inputs. All dB arrays share the base grid. */
export interface StartingTarget {
  readonly rigType: RigType;
  readonly sampleRate: number;
  readonly freqs: readonly number[];
  readonly baseDb: readonly number[];
  readonly targetDb: readonly number[];
  readonly resonanceDb: readonly number[];
}

export interface IEMSessionSnapshot {
  startingTarget?: StartingTarget;
  targetChecksum?: string | null;
  iemId: string;
  sessionId: string;
  rigType: RigType;
  rawFR: FRCurve;
  layer0Filters: PEQFilter[];
  layerA: LayerAState;
  layerB: LayerBFilter[];
  /** Snapshot of Layer A at the time Layer B Peak & Dip filters were dialed. */
  tunedAtLayerA?: LayerAState;
  /**
   * Engine & IndexedDB monitoring volume metadata only (Phases 2 & 4).
   * STRICTLY PROHIBITED from entering /src/dsp/, Auto-Preamp, My Sound,
   * or exported Personal PEQ / Wavelet GraphicEQ calculations.
   */
  listeningTrimDb?: number;
  /** Immutable consolidated PEQ snapshot saved at session confirmation time. */
  peqSnapshot?: ConfirmedPEQSnapshot;
  /** Starting AutoEQ baseline mode used when tuning this session (guards against circular learning). */
  startingMode?: 'ief2025' | 'jm1' | 'mySound' | 'my_sound';
  qualityWeight: number;
  blindVerified: boolean;
  confirmedAt: number;
}

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type MySoundProfileStatus = 'provisional' | 'verified' | 'high_confidence';

export interface MySoundResult {
  rigType: RigType;
  /** Number of unique IEMs with positive effective weight (w_i > 0). */
  iemCount: number;
  /** Total deduplicated sessions in this rig (including zero-weight sessions). */
  totalDeduplicatedCount?: number;
  /** Number of legacy JM-1 / v1_4slider sessions excluded from IEF 2025 aggregation. */
  excludedLegacyCount?: number;
  /** Effective sample size N_eff = (sum(w_i))^2 / sum(w_i^2) over sessions with w_i > 0. */
  effectiveSampleSize: number;
  /** Sum of effective weights across valid sessions (w_i > 0). */
  totalWeight: number;
  /** Number of independently confirmed unique IEMs contributing to this profile. */
  verifiedIemCount: number;
  /** Honest overall profile status based on N_eff, independent IEM count, and controlled variance. */
  profileStatus: MySoundProfileStatus;
  freqs: Float64Array;
  baseTarget: Float64Array;
  meanDelta: Float64Array;
  stdDev: Float64Array;
  mySound: Float64Array;
  confidence: ConfidenceLevel[];
  /** Derived for Smooth only. Never persisted. Resonance is already weighted. */
  autoEq?: { tonal: Float64Array; resonance: Float64Array };
}
