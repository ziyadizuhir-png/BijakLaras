/**
 * Versioned local JSON Backup & Restore engine for Bijak Laras (Schema v1).
 * Validates every curve, filter, rigType, Layer B cap, and numeric field strictly
 * before executing an atomic single-transaction Dexie restore ('replace' | 'merge').
 */

import { getDefaultDatabase, type BijakLarasDB } from './database.ts';
import {
  deserializeFRCurve,
  isValidRigType,
  isValidTargetKind,
  sanitizeListeningTrimDb,
  serializeFRCurve,
  validateConfirmedPEQSnapshot,
  validateLayerAState,
  validateLayerBFilters,
  validatePEQFilter,
  type AppSettingRecord,
  type CustomTargetRecord,
  type IEMRecord,
  type SerializedFRCurve,
  type SessionRecord,
} from './serialization.ts';
import { SETTING_KEYS } from './repositories.ts';
import { computeTargetChecksum } from './targetHash.ts';
import { quantizeLayerA } from '../dsp/layerA.ts';
import { quantizeBaseDb } from '../dsp/layerB.ts';
import { downloadTextFile } from '../utils/fileExport.ts';
import { APP_VERSION } from '../version.ts';

export const BACKUP_APP_ID = 'bijak-laras' as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

export interface BijakLarasBackup {
  app: 'bijak-laras';
  appVersion?: string;
  schemaVersion: 1;
  exportedAt: number;
  data: {
    iems: IEMRecord[];
    sessions: SessionRecord[];
    customTargets: CustomTargetRecord[];
    settings: AppSettingRecord[];
  };
}

export interface BackupSummary {
  iemCount: number;
  sessionCount: number;
  targetCount: number;
  exportedAt: number;
}

export type BackupParseResult =
  | { ok: true; backup: BijakLarasBackup; summary: BackupSummary }
  | { ok: false; error: string };

export type RestoreMode = 'replace' | 'merge';

export async function exportBackupPayload(
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<BijakLarasBackup> {
  const [rawIems, rawSessions, customTargets, settings] = await db.transaction(
    'r',
    db.iems,
    db.sessions,
    db.customTargets,
    db.settings,
    async () => {
      return Promise.all([
        db.iems.toArray(),
        db.sessions.toArray(),
        db.customTargets.toArray(),
        db.settings.toArray(),
      ]);
    },
  );

  const iems: IEMRecord[] = rawIems.map((rec) => ({
    ...rec,
    draftLayerA: quantizeLayerA(rec.draftLayerA),
    draftLayerB: rec.draftLayerB.map((f) => ({
      ...f,
      ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
      ...(f.tunedBaseDbAtFc !== undefined && Number.isFinite(f.tunedBaseDbAtFc)
        ? { tunedBaseDbAtFc: quantizeBaseDb(f.tunedBaseDbAtFc) }
        : {}),
    })),
    tunedAtLayerA: rec.tunedAtLayerA ? quantizeLayerA(rec.tunedAtLayerA) : null,
  }));

  const sessions: SessionRecord[] = rawSessions.map((rec) => ({
    ...rec,
    layerA: quantizeLayerA(rec.layerA),
    layerB: rec.layerB.map((f) => ({
      ...f,
      ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
      ...(f.tunedBaseDbAtFc !== undefined && Number.isFinite(f.tunedBaseDbAtFc)
        ? { tunedBaseDbAtFc: quantizeBaseDb(f.tunedBaseDbAtFc) }
        : {}),
    })),
    tunedAtLayerA: rec.tunedAtLayerA ? quantizeLayerA(rec.tunedAtLayerA) : null,
  }));

  return {
    app: BACKUP_APP_ID,
    appVersion: APP_VERSION,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: Date.now(),
    data: {
      iems,
      sessions,
      customTargets,
      settings,
    },
  };
}

export function downloadBackupJson(backup: BijakLarasBackup) {
  const d = new Date(backup.exportedAt);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const filename = `bijak-laras-backup-${yyyy}-${mm}-${dd}.json`;

  const json = JSON.stringify(backup, null, 2);

  return downloadTextFile(filename, json);
}

function validateSerializedFR(raw: unknown, label: string): SerializedFRCurve {
  const deserialized = deserializeFRCurve(raw as SerializedFRCurve);
  try {
    return serializeFRCurve(deserialized);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lengkung FR tidak sah.';
    throw new Error(`${label}: ${msg}`, { cause: err });
  }
}

function restoreStartingTarget(raw: unknown, record: IEMRecord | SessionRecord): void {
  if (raw === undefined) return;
  const seed = raw as Partial<NonNullable<IEMRecord['startingTarget']>>;
  if (!seed || seed.rigType !== record.rigType || !record.startingMode ||
      !Number.isFinite(seed.sampleRate) || !(seed.sampleRate! > 0)) {
    throw new Error('Metadata sasaran permulaan tidak sah.');
  }
  const { freqs, baseDb, targetDb, resonanceDb } = seed;
  if (!Array.isArray(freqs) || freqs.length < 20 ||
      !freqs.every((f, i) => Number.isFinite(f) && f > (i ? freqs[i-1] : 0)) ||
      !Array.isArray(baseDb) || !Array.isArray(targetDb) || !Array.isArray(resonanceDb) ||
      ![baseDb, targetDb, resonanceDb].every(a => a.length === freqs.length && a.every(Number.isFinite))) {
    throw new Error('Lengkung sasaran permulaan tidak sah.');
  }
  record.startingTarget = {
    rigType: record.rigType, sampleRate: seed.sampleRate!, freqs, baseDb, targetDb, resonanceDb,
  };
}

function validateIEMRecord(raw: unknown, idx: number): IEMRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Rekod IEM[${idx}] tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
    throw new Error(`ID IEM[${idx}] hilang.`);
  }
  if (typeof obj.name !== 'string') {
    throw new Error(`Nama IEM[${idx}] tidak sah.`);
  }
  if (!isValidRigType(obj.rigType)) {
    throw new Error(`Jenis rig IEM[${idx}] tidak sah: "${String(obj.rigType)}".`);
  }
  if (!Array.isArray(obj.layer0Filters)) {
    throw new Error(`layer0Filters IEM[${idx}] mestilah tatasusunan.`);
  }
  const layer0Filters = obj.layer0Filters.map((f, j) =>
    validatePEQFilter(f, `IEM[${idx}].layer0[${j}]`),
  );
  const parsedDraftA = validateLayerAState(obj.draftLayerA, `IEM[${idx}].draftLayerA`);
  const draftLayerA =
    parsedDraftA.schema === 'v1_4slider'
      ? quantizeLayerA({
          bass: parsedDraftA.bass,
          vocal: parsedDraftA.vocal,
          treble: (parsedDraftA.legacyTilt ?? 0) + (parsedDraftA.legacyAir ?? 0) * 0.5,
        })
      : parsedDraftA;
  const draftLayerB = validateLayerBFilters(obj.draftLayerB, `IEM[${idx}].draftLayerB`);
  const tunedAtLayerA =
    obj.tunedAtLayerA === null || obj.tunedAtLayerA === undefined
      ? null
      : validateLayerAState(obj.tunedAtLayerA, `IEM[${idx}].tunedAtLayerA`);

  if (typeof obj.listeningTrimDb !== 'number' || !Number.isFinite(obj.listeningTrimDb)) {
    throw new Error(`listeningTrimDb IEM[${idx}] bukan nombor yang sah.`);
  }
  if (
    typeof obj.createdAt !== 'number' ||
    !Number.isFinite(obj.createdAt) ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt)
  ) {
    throw new Error(`Cap masa IEM[${idx}] tidak sah.`);
  }

  const record: IEMRecord = {
    id: obj.id,
    name: obj.name,
    rigType: obj.rigType,
    notes: typeof obj.notes === 'string' ? obj.notes : '',
    rawFR: validateSerializedFR(obj.rawFR, `IEM[${idx}].rawFR`),
    layer0Filters,
    draftLayerA,
    draftLayerB,
    tunedAtLayerA,
    listeningTrimDb: sanitizeListeningTrimDb(obj.listeningTrimDb),
    targetId: typeof obj.targetId === 'string' ? obj.targetId : null,
    targetChecksum: typeof obj.targetChecksum === 'string' ? obj.targetChecksum : null,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
  if (obj.startingMode === 'ief2025' || obj.startingMode === 'jm1') {
    record.startingMode = 'ief2025';
  } else if (obj.startingMode === 'mySound' || obj.startingMode === 'my_sound') {
    record.startingMode = 'mySound';
  }
  restoreStartingTarget(obj.startingTarget, record);
  if (
    typeof obj.startingMySoundCount === 'number' &&
    Number.isFinite(obj.startingMySoundCount) &&
    obj.startingMySoundCount >= 0
  ) {
    record.startingMySoundCount = Math.round(obj.startingMySoundCount);
  }
  return record;
}

function validateSessionRecord(raw: unknown, idx: number): SessionRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Rekod sesi[${idx}] tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sessionId !== 'string' || obj.sessionId.trim().length === 0) {
    throw new Error(`sessionId sesi[${idx}] hilang.`);
  }
  if (typeof obj.iemId !== 'string' || obj.iemId.trim().length === 0) {
    throw new Error(`iemId sesi[${idx}] hilang.`);
  }
  if (!isValidRigType(obj.rigType)) {
    throw new Error(`Jenis rig sesi[${idx}] tidak sah.`);
  }
  if (!Array.isArray(obj.layer0Filters)) {
    throw new Error(`layer0Filters sesi[${idx}] mestilah tatasusunan.`);
  }
  const layer0Filters = obj.layer0Filters.map((f, j) =>
    validatePEQFilter(f, `sesi[${idx}].layer0[${j}]`),
  );
  const layerA = validateLayerAState(obj.layerA, `sesi[${idx}].layerA`);
  const layerB = validateLayerBFilters(obj.layerB, `sesi[${idx}].layerB`, 'session');
  const tunedAtLayerA =
    obj.tunedAtLayerA === null || obj.tunedAtLayerA === undefined
      ? null
      : validateLayerAState(obj.tunedAtLayerA, `sesi[${idx}].tunedAtLayerA`);

  if (typeof obj.listeningTrimDb !== 'number' || !Number.isFinite(obj.listeningTrimDb)) {
    throw new Error(`listeningTrimDb sesi[${idx}] tidak sah.`);
  }
  if (
    typeof obj.qualityWeight !== 'number' ||
    !Number.isFinite(obj.qualityWeight) ||
    obj.qualityWeight < 0
  ) {
    throw new Error(`qualityWeight sesi[${idx}] tidak sah.`);
  }
  if (typeof obj.blindVerified !== 'boolean') {
    throw new Error(`blindVerified sesi[${idx}] tidak sah.`);
  }
  if (
    typeof obj.consolidatedBandCount !== 'number' ||
    !Number.isFinite(obj.consolidatedBandCount) ||
    obj.consolidatedBandCount < 0 ||
    obj.consolidatedBandCount > 10
  ) {
    throw new Error(`consolidatedBandCount sesi[${idx}] tidak sah (mesti 0–10).`);
  }
  if (
    typeof obj.consolidatedPreampDb !== 'number' ||
    !Number.isFinite(obj.consolidatedPreampDb)
  ) {
    throw new Error(`consolidatedPreampDb sesi[${idx}] tidak sah.`);
  }
  if (typeof obj.confirmedAt !== 'number' || !Number.isFinite(obj.confirmedAt)) {
    throw new Error(`confirmedAt sesi[${idx}] tidak sah.`);
  }

  const record: SessionRecord = {
    sessionId: obj.sessionId,
    iemId: obj.iemId,
    rigType: obj.rigType,
    rawFR: validateSerializedFR(obj.rawFR, `sesi[${idx}].rawFR`),
    layer0Filters,
    layerA,
    layerB,
    tunedAtLayerA,
    listeningTrimDb: sanitizeListeningTrimDb(obj.listeningTrimDb),
    targetId: typeof obj.targetId === 'string' ? obj.targetId : null,
    targetChecksum: typeof obj.targetChecksum === 'string' ? obj.targetChecksum : null,
    qualityWeight: obj.qualityWeight,
    blindVerified: obj.blindVerified,
    consolidatedBandCount: Math.round(obj.consolidatedBandCount),
    consolidatedPreampDb: obj.consolidatedPreampDb,
    confirmedAt: obj.confirmedAt,
  };
  // Unlike the active IEM draft, a historical session keeps `'jm1'`: it is the
  // provenance marker that `isLegacyJm1Session()` uses to exclude 4-slider curves
  // from the IEF 2025 My Sound average. Rewriting it here re-admitted them.
  if (obj.startingMode === 'ief2025' || obj.startingMode === 'jm1') {
    record.startingMode = obj.startingMode;
  } else if (obj.startingMode === 'mySound' || obj.startingMode === 'my_sound') {
    record.startingMode = 'mySound';
  }
  restoreStartingTarget(obj.startingTarget, record);
  if (
    typeof obj.startingMySoundCount === 'number' &&
    Number.isFinite(obj.startingMySoundCount) &&
    obj.startingMySoundCount >= 0
  ) {
    record.startingMySoundCount = Math.round(obj.startingMySoundCount);
  }
  if (obj.peqSnapshot !== undefined && obj.peqSnapshot !== null) {
    record.peqSnapshot = validateConfirmedPEQSnapshot(obj.peqSnapshot, `sesi[${idx}].peqSnapshot`);
  }
  return record;
}

function validateCustomTargetRecord(raw: unknown, idx: number): CustomTargetRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Rekod target[${idx}] tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
    throw new Error(`ID target[${idx}] hilang.`);
  }
  if (typeof obj.name !== 'string' || obj.name.trim().length === 0) {
    throw new Error(`Nama target[${idx}] hilang.`);
  }
  if (!isValidRigType(obj.rigType)) {
    throw new Error(`Jenis rig target[${idx}] tidak sah.`);
  }
  if (!isValidTargetKind(obj.targetKind)) {
    throw new Error(`targetKind target[${idx}] tidak sah.`);
  }
  if (typeof obj.importedAt !== 'number' || !Number.isFinite(obj.importedAt)) {
    throw new Error(`importedAt target[${idx}] tidak sah.`);
  }
  const curve = validateSerializedFR(obj.curve, `target[${idx}].curve`);
  const deserialized = deserializeFRCurve(curve);
  const checksum =
    typeof obj.checksum === 'string' && obj.checksum.length > 0
      ? obj.checksum
      : computeTargetChecksum(deserialized, obj.targetKind);

  return {
    id: obj.id,
    name: obj.name,
    rigType: obj.rigType,
    targetKind: obj.targetKind,
    curve,
    checksum,
    importedAt: obj.importedAt,
  };
}

function validateSettingRecord(raw: unknown, idx: number): AppSettingRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Tetapan[${idx}] tidak sah.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.key !== 'string' || obj.key.trim().length === 0) {
    throw new Error(`Kunci tetapan[${idx}] hilang.`);
  }
  return {
    key: obj.key,
    value: obj.value,
  };
}

/**
 * Strictly parses and validates a Bijak Laras JSON backup string, returning a
 * preview summary or a clear Bahasa Melayu validation error.
 */
export function parseAndValidateBackup(jsonText: string): BackupParseResult {
  if (!jsonText || jsonText.trim().length === 0) {
    return { ok: false, error: 'Fail backup JSON kosong.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Format JSON tidak sah atau rosak.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Struktur fail backup tidak sah.' };
  }

  const root = parsed as Record<string, unknown>;
  if (root.app !== BACKUP_APP_ID) {
    return {
      ok: false,
      error: `Fail ini bukan backup Bijak Laras yang sah (app="${String(root.app ?? '')}").`,
    };
  }
  if (root.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Versi skema backup (${String(root.schemaVersion)}) tidak disokong (hanya versi ${BACKUP_SCHEMA_VERSION}).`,
    };
  }
  if (typeof root.exportedAt !== 'number' || !Number.isFinite(root.exportedAt)) {
    return { ok: false, error: 'Cap masa eksport backup tidak sah.' };
  }

  const data = root.data;
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'Medan data backup hilang.' };
  }
  const dataObj = data as Record<string, unknown>;
  if (
    !Array.isArray(dataObj.iems) ||
    !Array.isArray(dataObj.sessions) ||
    !Array.isArray(dataObj.customTargets) ||
    !Array.isArray(dataObj.settings)
  ) {
    return {
      ok: false,
      error: 'Struktur tatasusunan backup tidak lengkap (iems/sessions/customTargets/settings).',
    };
  }

  try {
    const iems = dataObj.iems.map((item, idx) => validateIEMRecord(item, idx));
    const sessions = dataObj.sessions.map((item, idx) => validateSessionRecord(item, idx));
    const customTargets = dataObj.customTargets.map((item, idx) =>
      validateCustomTargetRecord(item, idx),
    );
    const settings = dataObj.settings.map((item, idx) => validateSettingRecord(item, idx));

    const backup: BijakLarasBackup = {
      app: BACKUP_APP_ID,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: root.exportedAt,
      data: {
        iems,
        sessions,
        customTargets,
        settings,
      },
    };

    return {
      ok: true,
      backup,
      summary: {
        iemCount: iems.length,
        sessionCount: sessions.length,
        targetCount: customTargets.length,
        exportedAt: root.exportedAt,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Fail backup mengandungi data tidak sah.';
    return { ok: false, error: msg };
  }
}

/**
 * Restores a validated backup inside a single atomic Dexie `rw` transaction across all 4 tables.
 */
export async function restoreBackup(
  db: BijakLarasDB,
  backup: BijakLarasBackup,
  mode: RestoreMode,
): Promise<{ iemCount: number; sessionCount: number; targetCount: number }> {
  await db.transaction('rw', db.iems, db.sessions, db.customTargets, db.settings, async () => {
    if (mode === 'replace') {
      await db.iems.clear();
      await db.sessions.clear();
      await db.customTargets.clear();
      await db.settings.clear();

      if (backup.data.iems.length > 0) await db.iems.bulkPut(backup.data.iems);
      if (backup.data.sessions.length > 0) await db.sessions.bulkPut(backup.data.sessions);
      if (backup.data.customTargets.length > 0) {
        await db.customTargets.bulkPut(backup.data.customTargets);
      }
      if (backup.data.settings.length > 0) await db.settings.bulkPut(backup.data.settings);
      return;
    }

    // mode === 'merge': preserve newer records & never duplicate sessionId
    for (const incoming of backup.data.iems) {
      const existing = await db.iems.get(incoming.id);
      if (!existing || incoming.updatedAt > existing.updatedAt) {
        await db.iems.put(incoming);
      } else if (incoming.updatedAt === existing.updatedAt) {
        // Trim-only writes intentionally leave updatedAt unchanged, so a tied
        // backup must not undo a local mute. Merge semantics are otherwise kept.
        await db.iems.put({ ...incoming, listeningTrimDb: existing.listeningTrimDb });
      }
    }

    for (const incoming of backup.data.sessions) {
      const existing = await db.sessions.get(incoming.sessionId);
      if (!existing || incoming.confirmedAt >= existing.confirmedAt) {
        await db.sessions.put(incoming);
      }
    }

    for (const incoming of backup.data.customTargets) {
      const existing = await db.customTargets.get(incoming.id);
      if (!existing || incoming.importedAt >= existing.importedAt) {
        await db.customTargets.put(incoming);
      }
    }

    for (const incoming of backup.data.settings) {
      const existing = await db.settings.get(incoming.key);
      if (!existing) {
        await db.settings.put(incoming);
      } else if (incoming.key === SETTING_KEYS.ACTIVE_IEM_ID) {
        const currentId = typeof existing.value === 'string' ? existing.value : null;
        const currentExists = currentId ? Boolean(await db.iems.get(currentId)) : false;
        if (!currentExists && typeof incoming.value === 'string') {
          await db.settings.put(incoming);
        }
      }
    }
  });

  const [iemCount, sessionCount, targetCount] = await Promise.all([
    db.iems.count(),
    db.sessions.count(),
    db.customTargets.count(),
  ]);

  return { iemCount, sessionCount, targetCount };
}
