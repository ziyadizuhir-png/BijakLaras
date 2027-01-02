/**
 * Typed async CRUD repositories over BijakLarasDB (Dexie.js).
 * All multi-table updates run inside atomic Dexie transactions.
 */

import type { IEMSessionSnapshot, LayerBFilter, RigType, TargetReference } from '../types/index.ts';
import { quantizeLayerA } from '../dsp/layerA.ts';
import { quantizeBaseDb } from '../dsp/layerB.ts';
import { getDefaultDatabase, type BijakLarasDB } from './database.ts';
import {
  deserializeFRCurve,
  isValidRigType,
  sanitizeListeningTrimDb,
  type CustomTargetRecord,
  type IEMRecord,
  type SessionRecord,
} from './serialization.ts';

function quantizeLayerBList(filters: readonly LayerBFilter[]): LayerBFilter[] {
  return filters.map((f) => ({
    ...f,
    ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
    ...(f.tunedBaseDbAtFc !== undefined && Number.isFinite(f.tunedBaseDbAtFc)
      ? { tunedBaseDbAtFc: quantizeBaseDb(f.tunedBaseDbAtFc) }
      : {}),
  }));
}

export const SETTING_KEYS = {
  ACTIVE_IEM_ID: 'activeIemId',
  TRACK_NORMALIZE_ENABLED: 'trackNormalizeEnabled',
  SWEEP_OFFSET_DB: 'sweepOffsetDb',
  ACTIVE_MY_SOUND_RIG: 'activeMySoundRig',
  LAST_ACTIVE_TARGET_IDS: 'lastActiveTargetIds',
} as const;

export type IEMDraftPatch = Partial<
  Pick<
    IEMRecord,
    | 'name'
    | 'notes'
    | 'rigType'
    | 'rawFR'
    | 'layer0Filters'
    | 'draftLayerA'
    | 'draftLayerB'
    | 'tunedAtLayerA'
    | 'targetId'
    | 'targetChecksum'
    | 'startingTarget'
    | 'startingMode'
    | 'startingMySoundCount'
  >
>;

// ---- IEMs ----

export async function listIEMs(db: BijakLarasDB = getDefaultDatabase()): Promise<IEMRecord[]> {
  return db.iems.orderBy('updatedAt').reverse().toArray();
}

export async function getIEM(
  id: string,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<IEMRecord | undefined> {
  return db.iems.get(id);
}

export async function upsertIEM(
  record: IEMRecord,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<string> {
  const sanitized: IEMRecord = {
    ...record,
    draftLayerA: quantizeLayerA(record.draftLayerA),
    draftLayerB: quantizeLayerBList(record.draftLayerB),
    tunedAtLayerA: record.tunedAtLayerA ? quantizeLayerA(record.tunedAtLayerA) : null,
    listeningTrimDb: sanitizeListeningTrimDb(record.listeningTrimDb),
  };
  return db.iems.put(sanitized);
}

export async function updateIEMDraft(
  id: string,
  partial: IEMDraftPatch,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  const sanitizedPatch: IEMDraftPatch = {
    ...partial,
    ...(partial.draftLayerA !== undefined
      ? { draftLayerA: quantizeLayerA(partial.draftLayerA) }
      : {}),
    ...(partial.draftLayerB !== undefined
      ? { draftLayerB: quantizeLayerBList(partial.draftLayerB) }
      : {}),
    ...(partial.tunedAtLayerA !== undefined
      ? { tunedAtLayerA: partial.tunedAtLayerA ? quantizeLayerA(partial.tunedAtLayerA) : null }
      : {}),
  };
  const updated = await db.iems.update(id, {
    ...sanitizedPatch,
    updatedAt: Date.now(),
  });
  if (updated !== 1) throw new Error('IEM record is no longer available.');
}

/**
 * Updates ONLY per-IEM engine monitoring trim (`listeningTrimDb`) without touching
 * Layer A/B or stale timestamps.
 */
export async function updateIEMListeningTrim(
  id: string,
  trimDb: number,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  const updated = await db.iems.update(id, {
    listeningTrimDb: sanitizeListeningTrimDb(trimDb),
  });
  if (updated !== 1) throw new Error('IEM record is no longer available.');
}

/**
 * Deletes an IEM transactionally, optionally cascading to its confirmed sessions
 * and clearing `activeIemId` if it was currently selected.
 */
export async function deleteIEM(
  id: string,
  options: { deleteSessions: boolean } = { deleteSessions: true },
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  await db.transaction('rw', db.iems, db.sessions, db.settings, async () => {
    await db.iems.delete(id);
    if (options.deleteSessions) {
      await db.sessions.where('iemId').equals(id).delete();
    }
    const activeSetting = await db.settings.get(SETTING_KEYS.ACTIVE_IEM_ID);
    if (activeSetting && activeSetting.value === id) {
      await db.settings.delete(SETTING_KEYS.ACTIVE_IEM_ID);
    }
  });
}

// ---- Confirmed Sessions ----

export async function listSessions(
  rigType?: RigType,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<SessionRecord[]> {
  if (rigType !== undefined) {
    const items = await db.sessions.where('rigType').equals(rigType).toArray();
    return items.sort((a, b) => b.confirmedAt - a.confirmedAt);
  }
  return db.sessions.orderBy('confirmedAt').reverse().toArray();
}

export async function listSessionsByIEM(
  iemId: string,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<SessionRecord[]> {
  const items = await db.sessions.where('iemId').equals(iemId).toArray();
  return items.sort((a, b) => b.confirmedAt - a.confirmedAt);
}

export async function addConfirmedSession(
  record: SessionRecord,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<string> {
  const sanitized: SessionRecord = {
    ...record,
    layerA: quantizeLayerA(record.layerA),
    layerB: quantizeLayerBList(record.layerB),
    tunedAtLayerA: record.tunedAtLayerA ? quantizeLayerA(record.tunedAtLayerA) : null,
    listeningTrimDb: sanitizeListeningTrimDb(record.listeningTrimDb),
  };
  return db.sessions.put(sanitized);
}

/**
 * Atomically persists a confirmed session (and optionally resets the active IEM's draftLayerA)
 * inside a single Dexie `rw` transaction. Throws on any IndexedDB write failure.
 */
export async function saveConfirmedSessionTx(
  record: SessionRecord,
  options?: { resetIemId?: string; resetDraftLayerA?: IEMRecord['draftLayerA'] },
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<string> {
  const sanitized: SessionRecord = {
    ...record,
    layerA: quantizeLayerA(record.layerA),
    layerB: quantizeLayerBList(record.layerB),
    tunedAtLayerA: record.tunedAtLayerA ? quantizeLayerA(record.tunedAtLayerA) : null,
    listeningTrimDb: sanitizeListeningTrimDb(record.listeningTrimDb),
  };
  return db.transaction('rw', db.sessions, db.iems, async () => {
    const key = await db.sessions.put(sanitized);
    if (options?.resetIemId && options.resetDraftLayerA) {
      const updated = await db.iems.update(options.resetIemId, {
        draftLayerA: quantizeLayerA(options.resetDraftLayerA),
        updatedAt: Date.now(),
      });
      if (updated !== 1) throw new Error('IEM record is no longer available.');
    }
    return key;
  });
}

export async function deleteSession(
  sessionId: string,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  await db.sessions.delete(sessionId);
}

// ---- Custom Targets ----

export async function listCustomTargets(
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<CustomTargetRecord[]> {
  return db.customTargets.orderBy('importedAt').reverse().toArray();
}

export async function upsertCustomTarget(
  record: CustomTargetRecord,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<string> {
  return db.customTargets.put(record);
}

export async function deleteCustomTarget(
  id: string,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  await db.customTargets.delete(id);
}

// ---- Settings ----

export async function getSetting<T>(
  key: string,
  fallback: T,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<T> {
  const row = await db.settings.get(key);
  if (!row || row.value === undefined) {
    return fallback;
  }
  // A corrupt or restored preference must not index the target registry with
  // an unknown rig; fall back to the default instead of rendering undefined.
  if (key === SETTING_KEYS.ACTIVE_MY_SOUND_RIG && !isValidRigType(row.value)) {
    return fallback;
  }
  return row.value as T;
}

export async function setSetting<T>(
  key: string,
  value: T,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  await db.settings.put({ key, value });
}

export async function deleteSetting(
  key: string,
  db: BijakLarasDB = getDefaultDatabase(),
): Promise<void> {
  await db.settings.delete(key);
}

// ---- Utility & Mappers ----

export async function resetAllData(db: BijakLarasDB = getDefaultDatabase()): Promise<void> {
  await db.transaction('rw', db.iems, db.sessions, db.customTargets, db.settings, async () => {
    await db.iems.clear();
    await db.sessions.clear();
    await db.customTargets.clear();
    await db.settings.clear();
  });
}

/**
 * Converts a stored SessionRecord into an IEMSessionSnapshot consumable by `src/dsp/mysound.ts`.
 * `listeningTrimDb` is preserved purely as metadata and ignored by `computeMySound`.
 */
export function toIEMSessionSnapshot(record: SessionRecord): IEMSessionSnapshot {
  const snapshot: IEMSessionSnapshot = {
    startingTarget: record.startingTarget,
    targetChecksum: record.targetChecksum,
    iemId: record.iemId,
    sessionId: record.sessionId,
    rigType: record.rigType,
    rawFR: deserializeFRCurve(record.rawFR),
    layer0Filters: record.layer0Filters.map((f) => ({ ...f })),
    layerA: quantizeLayerA(record.layerA),
    layerB: quantizeLayerBList(record.layerB),
    listeningTrimDb: record.listeningTrimDb,
    ...(record.startingMode ? { startingMode: record.startingMode } : {}),
    qualityWeight: record.qualityWeight,
    blindVerified: record.blindVerified,
    confirmedAt: record.confirmedAt,
  };
  if (record.tunedAtLayerA) {
    snapshot.tunedAtLayerA = quantizeLayerA(record.tunedAtLayerA);
  }
  if (record.peqSnapshot) {
    snapshot.peqSnapshot = {
      ...record.peqSnapshot,
      filters: record.peqSnapshot.filters.map((f) => ({ ...f })),
    };
  }
  return snapshot;
}

/**
 * Converts a stored CustomTargetRecord into a DSP TargetReference.
 */
export function customTargetRecordToReference(record: CustomTargetRecord): TargetReference {
  return {
    id: record.id,
    name: record.name,
    rigType: record.rigType,
    curve: deserializeFRCurve(record.curve),
    isPlaceholder: false,
    source: 'custom_import',
    targetKind: record.targetKind,
  };
}
