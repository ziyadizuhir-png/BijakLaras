/**
 * JSON- and IndexedDB-safe serialization & validation schemas for Bijak Laras.
 * Pure TypeScript — zero DOM/Web Audio dependencies.
 */

import type {
  ConfirmedPEQSnapshot,
  ConsolidationMode,
  FilterType,
  FRCurve,
  LayerAState,
  LayerBFilter,
  LayerBKind,
  PEQFilter,
  RigType,
  StartingTarget,
  TargetKind,
} from '../types/index.ts';
import { quantizeLayerA } from '../dsp/layerA.ts';
import { MAX_LAYER_B_FILTERS, quantizeBaseDb, validateLayerBFilterBounds } from '../dsp/layerB.ts';
import { MAX_PEQ_BANDS } from '../dsp/consolidator.ts';

export interface SerializedFRCurve {
  lr?: { differenceDb: number[]; weighting: boolean };
  freqs: number[];
  spl: number[];
  ppo: 48;
  rigType?: RigType;
  sourceName?: string;
  normalizedAtHz: 1000;
  extrapolatedLow: boolean;
  extrapolatedHigh: boolean;
  minMeasuredHz?: number;
  maxMeasuredHz?: number;
}

function validateLR(values: ArrayLike<number>, weighting: boolean, n: number) {
  if (typeof weighting !== 'boolean' || values.length !== n ||
      Array.from(values).some(v => !Number.isFinite(v) || v < 0)) {
    throw new Error('Data perbezaan L/R tidak sah.');
  }
}

export function serializeStartingTarget(
  rigType: RigType, sampleRate: number, base: FRCurve, target: FRCurve, resonance?: Float64Array,
): StartingTarget {
  if (base.freqs.length !== target.freqs.length || base.freqs.some((f, i) => f !== target.freqs[i]) ||
      (resonance && resonance.length !== base.freqs.length)) {
    throw new Error('Grid sasaran permulaan tidak sepadan.');
  }
  // Canonical +0 keeps the stored snapshot identical across JSON and IndexedDB.
  const copy = (values: Float64Array) => Array.from(values, v => v === 0 ? 0 : v);
  return {
    rigType, sampleRate, freqs: Array.from(base.freqs),
    baseDb: copy(base.spl), targetDb: copy(target.spl),
    resonanceDb: copy(resonance ?? new Float64Array(base.freqs.length)),
  };
}

export interface IEMRecord {
  id: string;
  name: string;
  rigType: RigType;
  notes: string;
  rawFR: SerializedFRCurve;
  layer0Filters: PEQFilter[];
  draftLayerA: LayerAState;
  draftLayerB: LayerBFilter[];
  tunedAtLayerA: LayerAState | null;
  /**
   * Engine-only per-IEM monitoring volume trim (finite [-40, 0] dB; -40 = mute).
   * STRICTLY excluded from /src/dsp/, Auto-Preamp, My Sound, and PEQ exports.
   */
  listeningTrimDb: number;
  targetId: string | null;
  targetChecksum: string | null;
  startingTarget?: StartingTarget;
  startingMode?: 'ief2025' | 'mySound';
  startingMySoundCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SessionRecord {
  sessionId: string;
  iemId: string;
  rigType: RigType;
  rawFR: SerializedFRCurve;
  layer0Filters: PEQFilter[];
  layerA: LayerAState;
  layerB: LayerBFilter[];
  tunedAtLayerA: LayerAState | null;
  /**
   * Engine-only monitoring metadata; MUST NEVER enter computeMySound or consolidatePEQ.
   */
  listeningTrimDb: number;
  targetId: string | null;
  targetChecksum: string | null;
  startingTarget?: StartingTarget;
  /**
   * `'jm1'` marks a session tuned against the deprecated 4-slider base. It must
   * survive import: `isLegacyJm1Session()` reads it to keep those curves out of
   * the IEF 2025 My Sound average.
   */
  startingMode?: 'ief2025' | 'jm1' | 'mySound';
  startingMySoundCount?: number;
  qualityWeight: number;
  blindVerified: boolean;
  consolidatedBandCount: number;
  consolidatedPreampDb: number;
  /** Immutable consolidated PEQ snapshot captured at confirmation time (v2+). */
  peqSnapshot?: ConfirmedPEQSnapshot;
  confirmedAt: number;
}

export interface CustomTargetRecord {
  id: string;
  name: string;
  rigType: RigType;
  targetKind: TargetKind;
  curve: SerializedFRCurve;
  checksum: string;
  importedAt: number;
}

export interface AppSettingRecord {
  key: string;
  value: unknown;
}

const VALID_RIGS = new Set<RigType>(['BK-5128', 'IEC-711', 'OTHER']);
const VALID_FILTER_TYPES = new Set<FilterType>(['PK', 'LSC', 'HSC']);
const VALID_LAYER_B_KINDS = new Set<LayerBKind>(['peak', 'dip']);
const VALID_TARGET_KINDS = new Set<TargetKind>(['raw_df', 'final_base_target']);
const VALID_CONSOLIDATION_MODES = new Set<ConsolidationMode>(['full', 'tasteOnly', 'sweepOnly']);

export function isValidRigType(v: unknown): v is RigType {
  return typeof v === 'string' && VALID_RIGS.has(v as RigType);
}

export function isValidTargetKind(v: unknown): v is TargetKind {
  return typeof v === 'string' && VALID_TARGET_KINDS.has(v as TargetKind);
}

/**
 * Sanitizes per-IEM listeningTrimDb to a JSON-safe finite value in [-40, 0] dB.
 * Maps `-Infinity` (muted) cleanly to `-40` (which restores slider to 0 / mute).
 */
export function sanitizeListeningTrimDb(db: number): number {
  if (!Number.isFinite(db) || db <= -40) {
    return -40;
  }
  if (db >= 0) {
    return 0;
  }
  return Math.round(db * 100) / 100;
}

/**
 * Converts a Float64Array-backed FRCurve into a plain JSON/IndexedDB-safe object.
 * Rejects NaN/Infinity, non-ascending frequencies, or invalid grid metadata with clear Bahasa Melayu errors.
 */
export function serializeFRCurve(curve: FRCurve): SerializedFRCurve {
  if (curve.ppo !== 48 || curve.normalizedAtHz !== 1000) {
    throw new Error('Metadata lengkung FR tidak sah (mesti 48 PPO dan dinormalisasi pada 1,000 Hz).');
  }
  const n = curve.freqs.length;
  if (n < 20 || n !== curve.spl.length) {
    throw new Error('Panjang tatasusunan lengkung FR tidak sah atau kurang daripada 20 titik.');
  }

  const freqs = new Array<number>(n);
  const spl = new Array<number>(n);
  let prevFreq = 0;
  for (let i = 0; i < n; i++) {
    const f = curve.freqs[i];
    const s = curve.spl[i];
    if (f === undefined || s === undefined || !Number.isFinite(f) || !Number.isFinite(s) || f <= 0) {
      throw new Error('Lengkung FR mengandungi nilai tidak sah (NaN/Infinity) dan tidak boleh disimpan.');
    }
    if (i > 0 && f <= prevFreq) {
      throw new Error(
        `Tatasusunan frekuensi lengkung FR mestilah menaik secara ketat (indeks ${i}: ${f} Hz <= ${prevFreq} Hz).`,
      );
    }
    prevFreq = f;
    freqs[i] = f;
    spl[i] = s === 0 ? 0 : s;
  }

  const out: SerializedFRCurve = {
    freqs,
    spl,
    ppo: 48,
    normalizedAtHz: 1000,
    extrapolatedLow: Boolean(curve.extrapolatedLow),
    extrapolatedHigh: Boolean(curve.extrapolatedHigh),
  };
  if (curve.lr !== undefined) {
    const {differenceDb, weighting} = curve.lr;
    validateLR(differenceDb, weighting, n);
    out.lr = {differenceDb: Array.from(differenceDb), weighting};
  }
  if (curve.rigType !== undefined) {
    out.rigType = curve.rigType;
  }
  if (curve.sourceName !== undefined) {
    out.sourceName = curve.sourceName;
  }
  if (
    curve.minMeasuredHz !== undefined &&
    Number.isFinite(curve.minMeasuredHz) &&
    curve.minMeasuredHz > 0
  ) {
    out.minMeasuredHz = curve.minMeasuredHz;
  }
  if (
    curve.maxMeasuredHz !== undefined &&
    Number.isFinite(curve.maxMeasuredHz) &&
    curve.maxMeasuredHz > 0
  ) {
    out.maxMeasuredHz = curve.maxMeasuredHz;
  }
  if (
    out.minMeasuredHz !== undefined &&
    out.maxMeasuredHz !== undefined &&
    out.minMeasuredHz > out.maxMeasuredHz
  ) {
    throw new Error('Julat liputan pengukuran FR tidak sah (minMeasuredHz > maxMeasuredHz).');
  }
  return out;
}

/**
 * Restores a SerializedFRCurve back into a Float64Array-backed FRCurve with strict validation
 * (strictly ascending positive finite frequencies and finite SPL values).
 */
export function deserializeFRCurve(raw: SerializedFRCurve): FRCurve {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Objek lengkung FR tiada atau rosak.');
  }
  if (raw.ppo !== 48 || raw.normalizedAtHz !== 1000) {
    throw new Error('Metadata lengkung FR tersimpan tidak sah (mesti 48 PPO, 1,000 Hz).');
  }
  if (!Array.isArray(raw.freqs) || !Array.isArray(raw.spl)) {
    throw new Error('Tatasusunan frekuensi atau SPL tidak ditemui dalam lengkung FR.');
  }
  const n = raw.freqs.length;
  if (n < 20 || n !== raw.spl.length) {
    throw new Error('Panjang frekuensi dan SPL lengkung FR tidak sepadan atau terlalu pendek.');
  }

  const freqs = new Float64Array(n);
  const spl = new Float64Array(n);
  let prevFreq = 0;
  for (let i = 0; i < n; i++) {
    const f = raw.freqs[i];
    const s = raw.spl[i];
    if (typeof f !== 'number' || typeof s !== 'number' || !Number.isFinite(f) || !Number.isFinite(s) || f <= 0) {
      throw new Error('Lengkung FR tersimpan mengandungi nilai NaN atau Infinity.');
    }
    if (i > 0 && f <= prevFreq) {
      throw new Error(
        `Tatasusunan frekuensi lengkung FR mestilah menaik secara ketat (indeks ${i}: ${f} Hz <= ${prevFreq} Hz).`,
      );
    }
    prevFreq = f;
    freqs[i] = f;
    spl[i] = s === 0 ? 0 : s;
  }

  if (raw.rigType !== undefined && !isValidRigType(raw.rigType)) {
    throw new Error(`Jenis rig lengkung FR tidak sah: "${String(raw.rigType)}".`);
  }

  const out: FRCurve = {
    freqs,
    spl,
    ppo: 48,
    normalizedAtHz: 1000,
    extrapolatedLow: Boolean(raw.extrapolatedLow),
    extrapolatedHigh: Boolean(raw.extrapolatedHigh),
  };
  if (raw.lr !== undefined) {
    if (!Array.isArray(raw.lr?.differenceDb)) throw new Error('Data L/R tidak sah.');
    const {differenceDb, weighting} = raw.lr;
    validateLR(differenceDb, weighting, n);
    out.lr = {differenceDb: Float64Array.from(differenceDb), weighting};
  }
  if (raw.rigType !== undefined) {
    out.rigType = raw.rigType;
  }
  if (typeof raw.sourceName === 'string') {
    out.sourceName = raw.sourceName;
  }
  if (raw.minMeasuredHz !== undefined) {
    if (typeof raw.minMeasuredHz !== 'number' || !Number.isFinite(raw.minMeasuredHz) || raw.minMeasuredHz <= 0) {
      throw new Error('Nilai minMeasuredHz lengkung FR tidak sah.');
    }
    out.minMeasuredHz = raw.minMeasuredHz;
  }
  if (raw.maxMeasuredHz !== undefined) {
    if (typeof raw.maxMeasuredHz !== 'number' || !Number.isFinite(raw.maxMeasuredHz) || raw.maxMeasuredHz <= 0) {
      throw new Error('Nilai maxMeasuredHz lengkung FR tidak sah.');
    }
    out.maxMeasuredHz = raw.maxMeasuredHz;
  }
  if (
    out.minMeasuredHz !== undefined &&
    out.maxMeasuredHz !== undefined &&
    out.minMeasuredHz > out.maxMeasuredHz
  ) {
    throw new Error('Julat liputan pengukuran FR tidak sah (minMeasuredHz > maxMeasuredHz).');
  }
  return out;
}

export function validateLayerAState(raw: unknown, label: string): LayerAState {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${label} tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;

  // Explicit legacy v1_4slider format (already migrated with schema + legacyTilt/legacyAir)
  if (obj.schema === 'v1_4slider') {
    const bass = obj.bass;
    const vocal = obj.vocal;
    const legacyTilt = obj.legacyTilt ?? 0;
    const legacyAir = obj.legacyAir ?? 0;
    if (
      typeof bass !== 'number' ||
      !Number.isFinite(bass) ||
      typeof vocal !== 'number' ||
      !Number.isFinite(vocal) ||
      typeof legacyTilt !== 'number' ||
      !Number.isFinite(legacyTilt) ||
      typeof legacyAir !== 'number' ||
      !Number.isFinite(legacyAir)
    ) {
      throw new Error(`${label} (v1) mengandungi nilai bukan nombor sah.`);
    }
    return quantizeLayerA({
      bass,
      vocal,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt,
      legacyAir,
    });
  }

  // Raw legacy v1 backup JSON format: { bass, tilt, vocal, air } without `treble`
  if ('tilt' in obj && 'air' in obj && !('treble' in obj)) {
    const legacyFields = ['bass', 'tilt', 'vocal', 'air'] as const;
    for (const key of legacyFields) {
      const val = obj[key];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`${label}.${key} mengandungi nilai bukan nombor sah.`);
      }
    }
    return quantizeLayerA({
      bass: obj.bass as number,
      vocal: obj.vocal as number,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: obj.tilt as number,
      legacyAir: obj.air as number,
    });
  }

  // Standard Hibrid C 3-slider format: { bass, vocal, treble }
  const fields = ['bass', 'vocal', 'treble'] as const;
  for (const key of fields) {
    const val = obj[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`${label}.${key} mengandungi nilai bukan nombor sah.`);
    }
  }
  return quantizeLayerA({
    bass: obj.bass as number,
    vocal: obj.vocal as number,
    treble: obj.treble as number,
  });
}

export function validatePEQFilter(raw: unknown, label: string): PEQFilter {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Penapis ${label} tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.length === 0) {
    throw new Error(`ID penapis ${label} hilang.`);
  }
  if (typeof obj.enabled !== 'boolean') {
    throw new Error(`Status aktif penapis ${label} tidak sah.`);
  }
  if (typeof obj.type !== 'string' || !VALID_FILTER_TYPES.has(obj.type as FilterType)) {
    throw new Error(`Jenis penapis ${label} tidak sah.`);
  }
  if (
    typeof obj.fc !== 'number' ||
    !Number.isFinite(obj.fc) ||
    obj.fc <= 0 ||
    typeof obj.gain !== 'number' ||
    !Number.isFinite(obj.gain) ||
    typeof obj.q !== 'number' ||
    !Number.isFinite(obj.q) ||
    obj.q <= 0
  ) {
    throw new Error(`Parameter frekuensi/gain/Q penapis ${label} tidak sah (NaN/Infinity).`);
  }
  return {
    id: obj.id,
    enabled: obj.enabled,
    type: obj.type as FilterType,
    fc: obj.fc,
    gain: obj.gain,
    q: obj.q,
  };
}

export function validateLayerBFilters(
  raw: unknown,
  label: string,
  source: 'draft' | 'session' = 'draft',
): LayerBFilter[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Senarai ${label} mestilah tatasusunan.`);
  }
  if (raw.length > MAX_LAYER_B_FILTERS) {
    throw new Error(
      `${label} melebihi had maksimum ${MAX_LAYER_B_FILTERS} penapis Peak & Dip (ditemui ${raw.length}).`,
    );
  }
  return raw.map((item, idx) => {
    const itemLabel = `${label}[${idx}]`;
    const base = validatePEQFilter(item, itemLabel);
    const obj = item as Record<string, unknown>;
    const kind = obj.kind;
    if (typeof kind !== 'string' || !VALID_LAYER_B_KINDS.has(kind as LayerBKind)) {
      throw new Error(`Jenis Peak/Dip pada ${itemLabel} tidak sah.`);
    }
    const candidate: LayerBFilter = {
      ...base,
      kind: kind as LayerBKind,
    };
    // Enforce PK-only and strict asymmetric Peak/Dip Fc, Gain, and Q bounds from layerB.ts
    validateLayerBFilterBounds(candidate, itemLabel, source);

    if (obj.tunedAtLayerA !== undefined && obj.tunedAtLayerA !== null) {
      candidate.tunedAtLayerA = validateLayerAState(obj.tunedAtLayerA, `${itemLabel}.tunedAtLayerA`);
    }
    if (obj.tunedBaseDbAtFc !== undefined && obj.tunedBaseDbAtFc !== null) {
      if (typeof obj.tunedBaseDbAtFc !== 'number' || !Number.isFinite(obj.tunedBaseDbAtFc)) {
        throw new Error(`${itemLabel}.tunedBaseDbAtFc mengandungi nilai bukan nombor sah.`);
      }
      candidate.tunedBaseDbAtFc = quantizeBaseDb(obj.tunedBaseDbAtFc);
    }
    if (obj.tunedBaseBandDb !== undefined && obj.tunedBaseBandDb !== null) {
      if (typeof obj.tunedBaseBandDb !== 'object') {
        throw new Error(`${itemLabel}.tunedBaseBandDb tidak sah.`);
      }
      const band = obj.tunedBaseBandDb as Record<string, unknown>;
      if (
        typeof band.low !== 'number' ||
        !Number.isFinite(band.low) ||
        typeof band.center !== 'number' ||
        !Number.isFinite(band.center) ||
        typeof band.high !== 'number' ||
        !Number.isFinite(band.high)
      ) {
        throw new Error(`${itemLabel}.tunedBaseBandDb mengandungi nilai bukan nombor sah.`);
      }
      candidate.tunedBaseBandDb = {
        low: quantizeBaseDb(band.low),
        center: quantizeBaseDb(band.center),
        high: quantizeBaseDb(band.high),
      };
    }
    if (typeof obj.reSeatVerified === 'boolean') {
      candidate.reSeatVerified = obj.reSeatVerified;
    }
    return candidate;
  });
}

export function validateConfirmedPEQSnapshot(raw: unknown, label: string): ConfirmedPEQSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${label} tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.mode !== 'string' || !VALID_CONSOLIDATION_MODES.has(obj.mode as ConsolidationMode)) {
    throw new Error(`Mod konsolidasi pada ${label} tidak sah.`);
  }
  if (!Array.isArray(obj.filters) || obj.filters.length > MAX_PEQ_BANDS) {
    throw new Error(`Senarai penapis pada ${label} tidak sah atau melebihi ${MAX_PEQ_BANDS} band.`);
  }
  const filters = obj.filters.map((f, idx) => validatePEQFilter(f, `${label}.filters[${idx}]`));
  if (typeof obj.preampDb !== 'number' || !Number.isFinite(obj.preampDb)) {
    throw new Error(`preampDb pada ${label} tidak sah.`);
  }
  if (typeof obj.sampleRate !== 'number' || !Number.isFinite(obj.sampleRate) || obj.sampleRate <= 0) {
    throw new Error(`sampleRate pada ${label} tidak sah.`);
  }
  if (typeof obj.solverVersion !== 'string' || obj.solverVersion.trim().length === 0) {
    throw new Error(`solverVersion pada ${label} hilang.`);
  }
  if (
    typeof obj.bandCount !== 'number' ||
    !Number.isFinite(obj.bandCount) ||
    obj.bandCount < 0 ||
    obj.bandCount > MAX_PEQ_BANDS
  ) {
    throw new Error(`bandCount pada ${label} tidak sah.`);
  }
  if (typeof obj.headroomWarning !== 'boolean') {
    throw new Error(`headroomWarning pada ${label} tidak sah.`);
  }
  if (
    typeof obj.rmseDb !== 'number' ||
    !Number.isFinite(obj.rmseDb) ||
    obj.rmseDb < 0 ||
    typeof obj.maxErrorDb !== 'number' ||
    !Number.isFinite(obj.maxErrorDb) ||
    obj.maxErrorDb < 0
  ) {
    throw new Error(`Statistik ralat pada ${label} tidak sah.`);
  }

  return {
    mode: obj.mode as ConsolidationMode,
    filters,
    preampDb: obj.preampDb,
    sampleRate: obj.sampleRate,
    solverVersion: obj.solverVersion,
    bandCount: Math.round(obj.bandCount),
    headroomWarning: obj.headroomWarning,
    rmseDb: obj.rmseDb,
    maxErrorDb: obj.maxErrorDb,
  };
}
