/**
 * JSON- and IndexedDB-safe serialization & validation schemas for Bijak Laras.
 * Pure TypeScript — zero DOM/Web Audio dependencies.
 */

import type {
  FilterType,
  FRCurve,
  LayerAState,
  LayerBFilter,
  LayerBKind,
  PEQFilter,
  RigType,
  TargetKind,
} from '../types/index.ts';
import { MAX_LAYER_B_FILTERS } from '../dsp/layerB.ts';

export interface SerializedFRCurve {
  freqs: number[];
  spl: number[];
  ppo: 48;
  rigType?: RigType;
  sourceName?: string;
  normalizedAtHz: 1000;
  extrapolatedLow: boolean;
  extrapolatedHigh: boolean;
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
  startingMode?: 'jm1' | 'mySound';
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
  startingMode?: 'jm1' | 'mySound';
  startingMySoundCount?: number;
  qualityWeight: number;
  blindVerified: boolean;
  consolidatedBandCount: number;
  consolidatedPreampDb: number;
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
 * Rejects NaN/Infinity or invalid grid metadata with clear Bahasa Melayu errors.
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
  for (let i = 0; i < n; i++) {
    const f = curve.freqs[i];
    const s = curve.spl[i];
    if (f === undefined || s === undefined || !Number.isFinite(f) || !Number.isFinite(s) || f <= 0) {
      throw new Error('Lengkung FR mengandungi nilai tidak sah (NaN/Infinity) dan tidak boleh disimpan.');
    }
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
  if (curve.rigType !== undefined) {
    out.rigType = curve.rigType;
  }
  if (curve.sourceName !== undefined) {
    out.sourceName = curve.sourceName;
  }
  return out;
}

/**
 * Restores a SerializedFRCurve back into a Float64Array-backed FRCurve with strict validation.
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
  for (let i = 0; i < n; i++) {
    const f = raw.freqs[i];
    const s = raw.spl[i];
    if (typeof f !== 'number' || typeof s !== 'number' || !Number.isFinite(f) || !Number.isFinite(s) || f <= 0) {
      throw new Error('Lengkung FR tersimpan mengandungi nilai NaN atau Infinity.');
    }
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
  if (raw.rigType !== undefined) {
    out.rigType = raw.rigType;
  }
  if (typeof raw.sourceName === 'string') {
    out.sourceName = raw.sourceName;
  }
  return out;
}

export function validateLayerAState(raw: unknown, label: string): LayerAState {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${label} tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  const fields: Array<keyof LayerAState> = ['bass', 'tilt', 'vocal', 'air'];
  for (const key of fields) {
    const val = obj[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`${label}.${key} mengandungi nilai bukan nombor sah.`);
    }
  }
  return {
    bass: obj.bass as number,
    tilt: obj.tilt as number,
    vocal: obj.vocal as number,
    air: obj.air as number,
  };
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

export function validateLayerBFilters(raw: unknown, label: string): LayerBFilter[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Senarai ${label} mestilah tatasusunan.`);
  }
  if (raw.length > MAX_LAYER_B_FILTERS) {
    throw new Error(
      `${label} melebihi had maksimum ${MAX_LAYER_B_FILTERS} penapis Peak & Dip (ditemui ${raw.length}).`,
    );
  }
  return raw.map((item, idx) => {
    const base = validatePEQFilter(item, `${label}[${idx}]`);
    const kind = (item as Record<string, unknown>).kind;
    if (typeof kind !== 'string' || !VALID_LAYER_B_KINDS.has(kind as LayerBKind)) {
      throw new Error(`Jenis Peak/Dip pada ${label}[${idx}] tidak sah.`);
    }
    return {
      ...base,
      kind: kind as LayerBKind,
    };
  });
}
