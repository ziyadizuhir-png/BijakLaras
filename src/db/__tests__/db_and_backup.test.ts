import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import type { FRCurve, RigType } from '../../types/index.ts';
import {
  isLegacyJm1Session,
  computeMySound,
  consolidatePEQ,
  createDefaultTargetRegistry,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  getTargetReferenceForRig,
  resolveBaseTarget,
} from '../../dsp/index.ts';
import {
  addConfirmedSession,
  computeTargetChecksum,
  createDatabase,
  deleteIEM,
  deleteSession,
  deserializeFRCurve,
  exportBackupPayload,
  getIEM,
  getSetting,
  listCustomTargets,
  listIEMs,
  listSessions,
  parseAndValidateBackup,
  resetAllData,
  restoreBackup,
  saveConfirmedSessionTx,
  serializeFRCurve,
  serializeStartingTarget,
  setSetting,
  SETTING_KEYS,
  toIEMSessionSnapshot,
  updateIEMListeningTrim,
  upsertCustomTarget,
  upsertIEM,
  type BijakLarasDB,
  type CustomTargetRecord,
  type IEMRecord,
  type SessionRecord,
} from '../index.ts';

function makeFR(offsetDb = 0, rigType: RigType = 'BK-5128'): FRCurve {
  const freqs = createLogGrid();
  const spl = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    // 0 dB at 1 kHz, gentle slope controlled by offsetDb
    spl[i] = offsetDb * Math.log2(freqs[i]! / 1000);
  }
  return {
    freqs,
    spl,
    ppo: 48,
    rigType,
    sourceName: 'Test FR',
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

function makeIemRecord(id: string, overrides: Partial<IEMRecord> = {}): IEMRecord {
  const now = 1700000000000;
  return {
    id,
    name: `IEM ${id}`,
    rigType: 'BK-5128',
    notes: 'Silicone M',
    rawFR: serializeFRCurve(makeFR(-0.5, 'BK-5128')),
    layer0Filters: [{ id: 'l0-1', enabled: true, type: 'PK', fc: 200, gain: 1.5, q: 1.2 }],
    draftLayerA: { bass: 2.0, vocal: -0.5, treble: 1.0 },
    draftLayerB: [createLayerBFilter('peak', 7800, 0, { id: 'b1', gain: -3.5, q: 6.0 })],
    tunedAtLayerA: { bass: 2.0, vocal: -0.5, treble: 1.0 },
    listeningTrimDb: -10.5,
    targetId: 'user-provided-bk-5128-ief-preference-2025',
    targetChecksum: 'a1b2c3d4',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSessionRecord(
  sessionId: string,
  iemId: string,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    sessionId,
    iemId,
    rigType: 'BK-5128',
    rawFR: serializeFRCurve(makeFR(0, 'BK-5128')),
    layer0Filters: [],
    layerA: { bass: 2.5, vocal: 0, treble: 0 },
    layerB: [],
    tunedAtLayerA: null,
    listeningTrimDb: -8.0,
    targetId: 'user-provided-bk-5128-ief-preference-2025',
    targetChecksum: 'a1b2c3d4',
    qualityWeight: 1.0,
    blindVerified: true,
    consolidatedBandCount: 1,
    consolidatedPreampDb: -3.0,
    confirmedAt: 1700000001000,
    ...overrides,
  };
}

const openDbs: BijakLarasDB[] = [];
function openFreshDb(label: string): BijakLarasDB {
  const db = createDatabase(`test-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  openDbs.push(db);
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    await db.delete();
  }
});

describe('FR serialization & validation', () => {
  it('round-trips Float64Array FRCurve accurately and rejects NaN / mismatched lengths', () => {
    const orig = makeFR(-0.8, 'IEC-711');
    const serialized = serializeFRCurve(orig);
    expect(Array.isArray(serialized.freqs)).toBe(true);
    expect(serialized.ppo).toBe(48);
    expect(serialized.normalizedAtHz).toBe(1000);

    const restored = deserializeFRCurve(serialized);
    expect(restored.freqs).toBeInstanceOf(Float64Array);
    expect(restored.spl).toBeInstanceOf(Float64Array);
    expect(restored.freqs.length).toBe(orig.freqs.length);
    for (let i = 0; i < orig.spl.length; i++) {
      expect(restored.spl[i]).toBe(orig.spl[i]);
    }

    // Reject NaN
    const badCurve = makeFR();
    badCurve.spl[10] = Number.NaN;
    expect(() => serializeFRCurve(badCurve)).toThrow(/NaN|Infinity/i);

    // Reject mismatched lengths on deserialize
    const mismatched = { ...serialized, spl: serialized.spl.slice(0, 10) };
    expect(() => deserializeFRCurve(mismatched)).toThrow(/tidak sepadan|pendek/i);
  });
});

describe('Dexie repositories, cascading delete, session fallback & listeningTrimDb isolation', () => {
  it('handles full CRUD, transactional cascade delete, and My Sound fallback when deleting latest session', async () => {
    const db = openFreshDb('crud');
    const reg = createDefaultTargetRegistry();
    const baseTarget = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'));

    const iem1 = makeIemRecord('iem-1');
    const iem2 = makeIemRecord('iem-2');
    await upsertIEM(iem1, db);
    await upsertIEM(iem2, db);
    await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, 'iem-1', db);

    expect((await listIEMs(db)).length).toBe(2);
    expect(await getSetting(SETTING_KEYS.ACTIVE_IEM_ID, null, db)).toBe('iem-1');

    // Add 2 sessions for iem-1: older (+1.0 dB bass), newer (+5.0 dB bass)
    const older = makeSessionRecord('s-old', 'iem-1', {
      rawFR: serializeFRCurve(baseTarget),
      layerA: { ...DEFAULT_LAYER_A, bass: 1.0 },
      confirmedAt: 1000,
    });
    const newer = makeSessionRecord('s-new', 'iem-1', {
      rawFR: serializeFRCurve(baseTarget),
      layerA: { ...DEFAULT_LAYER_A, bass: 5.0 },
      confirmedAt: 2000,
    });
    await addConfirmedSession(older, db);
    await addConfirmedSession(newer, db);

    const beforeDelete = computeMySound(
      (await listSessions('BK-5128', db)).map(toIEMSessionSnapshot),
      'BK-5128',
      baseTarget,
    );
    expect(beforeDelete.meanDelta[0]!).toBeGreaterThan(4.0);

    // Delete latest confirmed session -> My Sound must fall back cleanly to older (+1.0 dB bass)
    await deleteSession('s-new', db);
    const afterDelete = computeMySound(
      (await listSessions('BK-5128', db)).map(toIEMSessionSnapshot),
      'BK-5128',
      baseTarget,
    );
    expect(afterDelete.iemCount).toBe(1);
    expect(afterDelete.meanDelta[0]!).toBeCloseTo(1.0, 0.3);

    // Transactional cascade delete of iem-1 removes remaining session and clears activeIemId
    await deleteIEM('iem-1', { deleteSessions: true }, db);
    expect(await getIEM('iem-1', db)).toBeUndefined();
    expect((await listSessions('BK-5128', db)).length).toBe(0);
    expect(await getSetting(SETTING_KEYS.ACTIVE_IEM_ID, null, db)).toBeNull();
  });

  it('persists listeningTrimDb per IEM while keeping computeMySound and consolidatePEQ 100% invariant', async () => {
    const db = openFreshDb('trim-isolation');
    const reg = createDefaultTargetRegistry();
    const baseTarget = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'));

    const iem = makeIemRecord('iem-trim', { listeningTrimDb: -2.0 });
    await upsertIEM(iem, db);
    const sessA = makeSessionRecord('s-a', 'iem-trim', {
      rawFR: serializeFRCurve(baseTarget),
      listeningTrimDb: -2.0,
      confirmedAt: 100,
    });
    await addConfirmedSession(sessA, db);

    const mySoundBefore = computeMySound(
      (await listSessions('BK-5128', db)).map(toIEMSessionSnapshot),
      'BK-5128',
      baseTarget,
    );
    const peqBefore = consolidatePEQ({
      layer0Filters: iem.layer0Filters,
      layerA: iem.draftLayerA,
      layerBFilters: iem.draftLayerB,
      freqs: baseTarget.freqs,
      mode: 'full',
    });

    // Change listeningTrimDb drastically from -2 dB to -28 dB
    await updateIEMListeningTrim('iem-trim', -28.0, db);
    const reloaded = await getIEM('iem-trim', db);
    expect(reloaded?.listeningTrimDb).toBe(-28.0);

    await addConfirmedSession({ ...sessA, listeningTrimDb: -28.0 }, db);
    const mySoundAfter = computeMySound(
      (await listSessions('BK-5128', db)).map(toIEMSessionSnapshot),
      'BK-5128',
      baseTarget,
    );
    const peqAfter = consolidatePEQ({
      layer0Filters: reloaded!.layer0Filters,
      layerA: reloaded!.draftLayerA,
      layerBFilters: reloaded!.draftLayerB,
      freqs: baseTarget.freqs,
      mode: 'full',
    });

    expect(Array.from(mySoundAfter.mySound)).toEqual(Array.from(mySoundBefore.mySound));
    expect(peqAfter.preampDb).toBe(peqBefore.preampDb);
    expect(peqAfter.filters).toEqual(peqBefore.filters);
  });
});

describe('Versioned JSON Backup & Restore (replace, merge, strict validation)', () => {
  it('round-trips full DB via export -> validate -> replace into a fresh DB', async () => {
    const db1 = openFreshDb('backup-src');
    const iem = makeIemRecord('iem-alpha', { listeningTrimDb: -14.5 });
    const sess = makeSessionRecord('sess-alpha-1', 'iem-alpha', { listeningTrimDb: -14.5 });
    const customFR = makeFR(-0.3, 'OTHER');
    const target: CustomTargetRecord = {
      id: 'custom-other-1',
      name: 'Target Lain Ujian',
      rigType: 'OTHER',
      targetKind: 'raw_df',
      curve: serializeFRCurve(customFR),
      checksum: computeTargetChecksum(customFR, 'raw_df'),
      importedAt: 1700000005000,
    };

    await upsertIEM(iem, db1);
    await addConfirmedSession(sess, db1);
    await upsertCustomTarget(target, db1);
    await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, 'iem-alpha', db1);

    const payload = await exportBackupPayload(db1);
    const json = JSON.stringify(payload);
    const parsed = parseAndValidateBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.summary).toMatchObject({
      iemCount: 1,
      sessionCount: 1,
      targetCount: 1,
    });

    const db2 = openFreshDb('backup-dest');
    const restoredCounts = await restoreBackup(db2, parsed.backup, 'replace');
    expect(restoredCounts).toEqual({ iemCount: 1, sessionCount: 1, targetCount: 1 });

    const restoredIem = await getIEM('iem-alpha', db2);
    expect(restoredIem).toEqual(iem);
    expect(await listSessions(undefined, db2)).toEqual([sess]);
    expect(await listCustomTargets(db2)).toEqual([target]);
    expect(await getSetting(SETTING_KEYS.ACTIVE_IEM_ID, null, db2)).toBe('iem-alpha');

    await resetAllData(db2);
    expect((await listIEMs(db2)).length).toBe(0);
    expect((await listSessions(undefined, db2)).length).toBe(0);
  });

  it('accepts scaled Peak & Dip gains in confirmed sessions while keeping draft bounds', async () => {
    const db = openFreshDb('scaled-gains');
    const payload = await exportBackupPayload(db);
    const session = makeSessionRecord('scaled', 'iem-scaled', {
      layerB: [
        { id: 'b1', type: 'PK', kind: 'peak', fc: 6000, gain: -0.5, q: 6, enabled: true },
        { id: 'b2', type: 'PK', kind: 'dip', fc: 9000, gain: 0, q: 3, enabled: false },
      ],
    });
    const data = { ...payload.data, sessions: [session] };
    const parsed = parseAndValidateBackup(JSON.stringify({ ...payload, data }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await restoreBackup(db, parsed.backup, 'replace');
    const restored = (await exportBackupPayload(db)).data.sessions[0]!;
    expect(restored.layerB.map((f) => [f.gain, f.enabled])).toEqual([
      [-0.5, true],
      [0, false],
    ]);
  });

  it('still rejects invalid Peak & Dip gains in confirmed sessions', async () => {
    const db = openFreshDb('bad-gains');
    const payload = await exportBackupPayload(db);
    for (const bad of [
      { kind: 'peak' as const, gain: 2, enabled: true },
      { kind: 'peak' as const, gain: -0.55, enabled: true },
      { kind: 'dip' as const, gain: -0.5, enabled: true },
      { kind: 'peak' as const, gain: 0, enabled: true },
    ]) {
      const data = {
        ...payload.data,
        sessions: [
          makeSessionRecord('bad', 'iem-bad', {
            layerB: [{ id: 'x', type: 'PK', fc: 6000, q: 6, ...bad }],
          }),
        ],
      };
      expect(parseAndValidateBackup(JSON.stringify({ ...payload, data })).ok).toBe(false);
    }
  });

  it('falls back to the default My Sound rig when the stored preference is invalid', async () => {
    const db = openFreshDb('bad-rig');
    await setSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-9999' as unknown as RigType, db);
    expect(await getSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-5128' as RigType, db)).toBe('BK-5128');
    await setSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, undefined as unknown as RigType, db);
    expect(await getSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-5128' as RigType, db)).toBe('BK-5128');
    // A valid selection must still be honoured.
    await setSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'IEC-711' as RigType, db);
    expect(await getSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-5128' as RigType, db)).toBe('IEC-711');
  });

  it('does not unmute a local IEM when merging a backup from before a trim-only change', async () => {
    const db = openFreshDb('trim-merge');
    const iem = makeIemRecord('mute', { listeningTrimDb: -2 });
    await upsertIEM(iem, db);
    const beforeMute = await exportBackupPayload(db);
    await updateIEMListeningTrim(iem.id, -40, db);
    expect((await getIEM(iem.id, db))?.updatedAt).toBe(iem.updatedAt);
    await restoreBackup(db, beforeMute, 'merge');
    expect((await getIEM(iem.id, db))?.listeningTrimDb).toBe(-40);
    // A genuinely newer backup must still win, including its trim.
    const newer = {
      ...beforeMute,
      data: { ...beforeMute.data, iems: [{ ...beforeMute.data.iems[0]!, updatedAt: iem.updatedAt + 1000, listeningTrimDb: -8 }] },
    };
    await restoreBackup(db, newer, 'merge');
    expect((await getIEM(iem.id, db))?.listeningTrimDb).toBe(-8);
    await restoreBackup(db, beforeMute, 'replace');
    expect((await getIEM(iem.id, db))?.listeningTrimDb).toBe(-2);
  });

  it('preserves the legacy JM-1 marker so a 3-slider session stays excluded from IEF My Sound', async () => {
    const db = openFreshDb('legacy-jm1');
    const payload = await exportBackupPayload(db);
    const session = makeSessionRecord('sess-legacy', 'iem-legacy', {
      startingMode: 'jm1',
      layerA: { bass: 2.5, vocal: 0, treble: 0 },
    });
    const data = { ...payload.data, sessions: [session] };
    const parsed = parseAndValidateBackup(JSON.stringify({ ...payload, data }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await restoreBackup(db, parsed.backup, 'replace');
    const restored = (await listSessions(undefined, db))[0]!;
    // Rewriting this to 'ief2025' silently admitted legacy JM-1 curves into the
    // IEF 2025 average, which is exactly what the exclusion exists to prevent.
    expect(isLegacyJm1Session(toIEMSessionSnapshot(restored))).toBe(true);
    // A genuine IEF 2025 session must still be included.
    const modern = makeSessionRecord('sess-modern', 'iem-legacy', { startingMode: 'ief2025' });
    const data2 = { ...payload.data, sessions: [modern] };
    const parsed2 = parseAndValidateBackup(JSON.stringify({ ...payload, data: data2 }));
    expect(parsed2.ok).toBe(true);
    if (!parsed2.ok) return;
    await restoreBackup(db, parsed2.backup, 'replace');
    expect(isLegacyJm1Session(toIEMSessionSnapshot((await listSessions(undefined, db))[0]!))).toBe(false);
  });

  it('merges backups without duplicating sessionIds and preserves newer IEM updatedAt', async () => {
    const db = openFreshDb('backup-merge');

    // Local DB has newer iem-1 (updatedAt: 5000) and existing session s-1
    await upsertIEM(makeIemRecord('iem-1', { name: 'Local Newer', updatedAt: 5000 }), db);
    await addConfirmedSession(makeSessionRecord('s-1', 'iem-1', { confirmedAt: 2000 }), db);

    // Backup contains older iem-1 (updatedAt: 1000), brand new iem-2, duplicate s-1, and new s-2
    const srcDb = openFreshDb('backup-merge-src');
    await upsertIEM(makeIemRecord('iem-1', { name: 'Backup Older', updatedAt: 1000 }), srcDb);
    await upsertIEM(makeIemRecord('iem-2', { name: 'Backup New', updatedAt: 3000 }), srcDb);
    await addConfirmedSession(makeSessionRecord('s-1', 'iem-1', { confirmedAt: 1000 }), srcDb);
    await addConfirmedSession(makeSessionRecord('s-2', 'iem-2', { confirmedAt: 4000 }), srcDb);

    const backup = await exportBackupPayload(srcDb);
    const merged = await restoreBackup(db, backup, 'merge');

    expect(merged).toEqual({ iemCount: 2, sessionCount: 2, targetCount: 0 });
    expect((await getIEM('iem-1', db))?.name).toBe('Local Newer');
    expect((await getIEM('iem-2', db))?.name).toBe('Backup New');
    expect((await listSessions(undefined, db)).map((s) => s.sessionId).sort()).toEqual(['s-1', 's-2']);
  });

  it('rejects malformed JSON, wrong app, unsupported schemaVersion, NaN curves, and >10 Layer B filters', async () => {
    expect(parseAndValidateBackup('{not json').ok).toBe(false);

    const db = openFreshDb('backup-invalid');
    await upsertIEM(makeIemRecord('iem-1'), db);
    const valid = await exportBackupPayload(db);

    // Wrong app
    expect(parseAndValidateBackup(JSON.stringify({ ...valid, app: 'other-app' })).ok).toBe(false);

    // Unsupported schemaVersion
    expect(parseAndValidateBackup(JSON.stringify({ ...valid, schemaVersion: 99 })).ok).toBe(false);

    // Corrupt curve containing null/NaN (JSON serializes NaN as null)
    const corruptCurve = structuredClone(valid);
    corruptCurve.data.iems[0]!.rawFR.spl[5] = Number.NaN;
    const resNaN = parseAndValidateBackup(JSON.stringify(corruptCurve));
    expect(resNaN.ok).toBe(false);

    // > 10 Layer B filters rejected
    const tooManyLayerB = structuredClone(valid);
    tooManyLayerB.data.iems[0]!.draftLayerB = Array.from({ length: 11 }, (_, idx) => ({
      id: `b-${idx}`,
      enabled: true,
      type: 'PK' as const,
      kind: 'peak' as const,
      fc: 5000 + idx * 500,
      gain: -3.0,
      q: 6.0,
    }));
    const resCap = parseAndValidateBackup(JSON.stringify(tooManyLayerB));
    expect(resCap.ok).toBe(false);
    if (!resCap.ok) {
      expect(resCap.error).toMatch(/10/);
    }
  });

  it('round trips independent starting curves and rejects corrupt or cross-rig seeds', async () => {
    const db = openFreshDb('starting-target');
    const base = makeFR();
    const startingTarget = serializeStartingTarget('BK-5128', 44100, base, makeFR(-1), base.spl);
    base.spl.fill(42);
    expect(startingTarget.baseDb[0]).toBe(0);
    const meta = { startingMode: 'mySound' as const, startingTarget };
    await upsertIEM(makeIemRecord('a', meta), db);
    await addConfirmedSession(makeSessionRecord('s', 'a', meta), db);
    const backup = await exportBackupPayload(db);
    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    if (!parsed.ok) throw new Error(parsed.error);
    const dst = openFreshDb('starting-restored');
    await restoreBackup(dst, parsed.backup, 'replace');
    const iem = await getIEM('a', dst);
    const session = (await listSessions(undefined, dst))[0]!;
    expect(iem?.startingTarget).toEqual(startingTarget);
    expect(toIEMSessionSnapshot(session).startingTarget).toEqual(startingTarget);
    expect(session.startingTarget).not.toBe(iem?.startingTarget);
    for (const bad of [{ rigType: 'IEC-711' }, { sampleRate: 0 }, { targetDb: [] },
      { resonanceDb: [null, ...startingTarget.resonanceDb.slice(1)] },
      { freqs: startingTarget.freqs.slice().reverse() }]) {
      const broken = structuredClone(backup);
      Object.assign(broken.data.sessions[0]!.startingTarget!, bad);
      expect(parseAndValidateBackup(JSON.stringify(broken)).ok).toBe(false);
    }
  });

  it('remains backward-compatible with Phase 4 backups missing startingMode/startingMySoundCount and preserves Phase 5 metadata', async () => {
    const dbSrc = openFreshDb('backup-compat-src');
    const legacyIem = makeIemRecord('iem-legacy');
    const phase5Iem = makeIemRecord('iem-p5', {
      startingMode: 'mySound',
      startingMySoundCount: 3,
    });
    const legacySess = makeSessionRecord('sess-legacy', 'iem-legacy');
    const phase5Sess = makeSessionRecord('sess-p5', 'iem-p5', {
      startingMode: 'mySound',
      startingMySoundCount: 3,
    });

    await upsertIEM(legacyIem, dbSrc);
    await upsertIEM(phase5Iem, dbSrc);
    await addConfirmedSession(legacySess, dbSrc);
    await addConfirmedSession(phase5Sess, dbSrc);

    const exported = await exportBackupPayload(dbSrc);
    // Explicitly strip optional Phase 5 fields from legacy entries to simulate Phase 4 JSON
    const rawObj = structuredClone(exported);
    const legIemRaw = rawObj.data.iems.find((i) => i.id === 'iem-legacy') as unknown as Record<
      string,
      unknown
    >;
    delete legIemRaw.startingMode;
    delete legIemRaw.startingMySoundCount;
    const legSessRaw = rawObj.data.sessions.find(
      (s) => s.sessionId === 'sess-legacy',
    ) as unknown as Record<string, unknown>;
    delete legSessRaw.startingMode;
    delete legSessRaw.startingMySoundCount;

    const parsed = parseAndValidateBackup(JSON.stringify(rawObj));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const dbDest = openFreshDb('backup-compat-dest');
    await restoreBackup(dbDest, parsed.backup, 'replace');

    const restoredLegacy = await getIEM('iem-legacy', dbDest);
    const restoredP5 = await getIEM('iem-p5', dbDest);
    expect(restoredLegacy?.startingMode).toBeUndefined();
    expect(restoredP5?.startingMode).toBe('mySound');
    expect(restoredP5?.startingMySoundCount).toBe(3);

    const restoredSessions = await listSessions(undefined, dbDest);
    const p5Sess = restoredSessions.find((s) => s.sessionId === 'sess-p5');
    expect(p5Sess?.startingMode).toBe('mySound');
    expect(p5Sess?.startingMySoundCount).toBe(3);
  });

  it('rejects reversed/non-ascending FR curves and invalid Layer B filters (HSC, 90 kHz, +50 dB, Q 100)', async () => {
    const db = openFreshDb('backup-strict-invalid');
    await upsertIEM(makeIemRecord('iem-valid'), db);
    const valid = await exportBackupPayload(db);

    // 1. Reversed FR frequency array rejected directly & via backup validator
    const reversedFR = structuredClone(valid.data.iems[0]!.rawFR);
    reversedFR.freqs.reverse();
    expect(() => deserializeFRCurve(reversedFR)).toThrow(/menaik secara ketat/i);

    const reversedBackup = structuredClone(valid);
    reversedBackup.data.iems[0]!.rawFR.freqs.reverse();
    const resReversed = parseAndValidateBackup(JSON.stringify(reversedBackup));
    expect(resReversed.ok).toBe(false);

    // 2. Invalid Layer B filter type (HSC), frequency (90 kHz), gain (+50 dB), and Q (100)
    const invalidCases = [
      { type: 'HSC', kind: 'peak', fc: 8000, gain: -3.0, q: 6.0 },
      { type: 'PK', kind: 'peak', fc: 90000, gain: -3.0, q: 6.0 },
      { type: 'PK', kind: 'dip', fc: 8000, gain: 50.0, q: 3.0 },
      { type: 'PK', kind: 'peak', fc: 8000, gain: -3.0, q: 100 },
    ];

    for (const badFilter of invalidCases) {
      const badBackup = JSON.parse(JSON.stringify(valid)) as {
        data: { iems: Array<{ draftLayerB: Array<Record<string, unknown>> }> };
      };
      badBackup.data.iems[0]!.draftLayerB = [
        {
          id: 'bad-layerb',
          enabled: true,
          ...badFilter,
        },
      ];
      const res = parseAndValidateBackup(JSON.stringify(badBackup));
      expect(res.ok).toBe(false);
    }
  });

  it('surfaces IndexedDB write failures as rejected errors instead of succeeding silently', async () => {
    const db = openFreshDb('write-failure');
    await db.open();
    // Force a real write failure on sessions table transaction
    const originalPut = db.sessions.put.bind(db.sessions);
    db.sessions.put = () => Promise.reject(new Error('QuotaExceededError: Storan penuh')) as ReturnType<typeof originalPut>;

    const sess = makeSessionRecord('sess-fail', 'iem-fail');
    await expect(saveConfirmedSessionTx(sess, undefined, db)).rejects.toThrow(/QuotaExceededError/i);

    // Restore and confirm session was NOT written silently
    db.sessions.put = originalPut;
    expect(await listSessions(undefined, db)).toHaveLength(0);
  });

  it('safely migrates a Dexie v1 database through v2 -> v3 without losing sessions, preserving v1_4slider history and upgrading drafts', async () => {
    const dbName = `test-migration-v1-v3-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    // Create a genuine v1 Dexie database with legacy 4-slider JM-1 records lacking peqSnapshot and per-filter tunedAtLayerA
    const legacyDb = new Dexie(dbName);
    legacyDb.version(1).stores({
      iems: 'id, rigType, name, updatedAt',
      sessions: 'sessionId, iemId, rigType, confirmedAt, [iemId+confirmedAt]',
      customTargets: 'id, rigType, importedAt',
      settings: 'key',
    });
    const legacyIem = {
      ...makeIemRecord('iem-v1'),
      startingMode: 'jm1',
      draftLayerA: { bass: 1.5, tilt: 0.5, vocal: 0, air: 1.0 },
      tunedAtLayerA: { bass: 1.5, tilt: 0, vocal: 0, air: 0 },
      draftLayerB: [
        { id: 'b-v1', enabled: true, type: 'PK', kind: 'peak', fc: 8000, gain: -3.5, q: 6.0 },
      ],
    };
    const legacySess = {
      ...makeSessionRecord('sess-v1', 'iem-v1'),
      startingMode: 'jm1',
      layerA: { bass: 2.0, tilt: 0, vocal: 0, air: 1.0 },
      layerB: [
        { id: 'b-v1', enabled: true, type: 'PK', kind: 'peak', fc: 8000, gain: -3.5, q: 6.0 },
      ],
      tunedAtLayerA: { bass: 2.0, tilt: 0, vocal: 0, air: 1.0 },
    };
    await legacyDb.table('iems').put(legacyIem);
    await legacyDb.table('sessions').put(legacySess);
    legacyDb.close();

    // Re-open using BijakLarasDB (v3) to trigger real Dexie v1 -> v2 -> v3 upgrade
    const upgraded = createDatabase(dbName);
    openDbs.push(upgraded);
    await upgraded.open();

    const migratedIem = await getIEM('iem-v1', upgraded);
    expect(migratedIem).toBeDefined();
    expect(migratedIem?.startingMode).toBe('ief2025');
    // Active draft upgraded to clean 3-slider Hibrid C (no NaN)
    expect(migratedIem?.draftLayerA).toEqual({ bass: 1.5, vocal: 0, treble: 1.0 });
    expect(migratedIem?.draftLayerB[0]?.tunedAtLayerA).toEqual({
      bass: 1.5,
      vocal: 0,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: 0,
      legacyAir: 0,
    });

    const migratedSessions = await listSessions(undefined, upgraded);
    expect(migratedSessions).toHaveLength(1);
    const s = migratedSessions[0]!;
    expect(s.sessionId).toBe('sess-v1');
    // A migrated session keeps 'jm1': the marker is what excludes it from IEF 2025
    // My Sound. Only the active IEM draft is re-labelled to 'ief2025'.
    expect(s.startingMode).toBe('jm1');
    expect(s.layerA).toEqual({
      bass: 2.0,
      vocal: 0,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: 0,
      legacyAir: 1.0,
    });
    expect(s.layerB[0]?.tunedAtLayerA).toEqual({
      bass: 2.0,
      vocal: 0,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: 0,
      legacyAir: 1.0,
    });
    expect(s.peqSnapshot).toBeDefined();
    expect(s.peqSnapshot?.sampleRate).toBe(48000);
    expect(s.peqSnapshot?.solverVersion).toContain('cd-rbj-v1');
    expect(s.peqSnapshot?.filters.length).toBeGreaterThan(0);
    expect(s.peqSnapshot?.filters.length).toBeLessThanOrEqual(10);
  });

  it('preserves minMeasuredHz/maxMeasuredHz through FR parse -> serialize -> backup JSON -> deserialize and accepts legacy backups without them', async () => {
    const db = openFreshDb('fr-coverage-backup');
    const rows: string[] = [];
    for (let i = 0; i < 45; i++) {
      const t = i / 44;
      const f = 21.5 * Math.pow(19500 / 21.5, t);
      const spl = 80 - Math.log2(f / 1000);
      rows.push(`${f} ${spl.toFixed(3)}`);
    }
    const { parseFRText } = await import('../../dsp/index.ts');
    const parsedFR = parseFRText(rows.join('\n'), { rigType: 'BK-5128', sourceName: 'Partial IEM' });
    expect(parsedFR.minMeasuredHz).toBeCloseTo(21.5, 6);
    expect(parsedFR.maxMeasuredHz).toBeCloseTo(19500, 6);
    expect(parsedFR.extrapolatedLow).toBe(true);
    expect(parsedFR.extrapolatedHigh).toBe(true);

    const iem = makeIemRecord('iem-partial', { rawFR: serializeFRCurve(parsedFR) });
    await upsertIEM(iem, db);

    const payload = await exportBackupPayload(db);
    const parsedBackup = parseAndValidateBackup(JSON.stringify(payload));
    expect(parsedBackup.ok).toBe(true);
    if (!parsedBackup.ok) return;

    const restoredFR = deserializeFRCurve(parsedBackup.backup.data.iems[0]!.rawFR);
    expect(restoredFR.minMeasuredHz).toBeCloseTo(21.5, 6);
    expect(restoredFR.maxMeasuredHz).toBeCloseTo(19500, 6);
    expect(restoredFR.extrapolatedLow).toBe(true);
    expect(restoredFR.extrapolatedHigh).toBe(true);

    // Legacy backup without minMeasuredHz / maxMeasuredHz MUST still import cleanly
    const legacyPayload = structuredClone(payload);
    delete legacyPayload.data.iems[0]!.rawFR.minMeasuredHz;
    delete legacyPayload.data.iems[0]!.rawFR.maxMeasuredHz;

    const legacyParsed = parseAndValidateBackup(JSON.stringify(legacyPayload));
    expect(legacyParsed.ok).toBe(true);
    if (!legacyParsed.ok) return;

    const dbLegacy = openFreshDb('fr-coverage-legacy');
    const counts = await restoreBackup(dbLegacy, legacyParsed.backup, 'replace');
    expect(counts.iemCount).toBe(1);
    const reloadedLegacy = await getIEM('iem-partial', dbLegacy);
    expect(reloadedLegacy?.rawFR.minMeasuredHz).toBeUndefined();
    expect(reloadedLegacy?.rawFR.maxMeasuredHz).toBeUndefined();
  });

  it('quantizes IEEE-754 artifacts and -0 on layerA, draftLayerA, and tunedAtLayerA across DB writes and JSON backup (plus accepts legacy v1 JSON backups)', async () => {
    const db = openFreshDb('layera-quantize');
    const noisyA = {
      bass: 0.1 + 0.2, // 0.30000000000000004
      vocal: -0.0000000001, // rounds to -0 -> must become 0
      treble: 2.3499999999999996, // 2.3
    };
    const noisySnap = {
      bass: -0,
      vocal: 1.4499999999999997,
      treble: -0.30000000000000004,
    };

    const iem = makeIemRecord('iem-q', {
      draftLayerA: noisyA,
      draftLayerB: [
        createLayerBFilter('peak', 8000, 0, {
          id: 'b-q',
          gain: -3.5,
          q: 6.0,
          tunedAtLayerA: noisySnap,
        }),
      ],
      tunedAtLayerA: noisySnap,
    });
    await upsertIEM(iem, db);

    const session = makeSessionRecord('sess-q', 'iem-q', {
      layerA: noisyA,
      layerB: [
        createLayerBFilter('peak', 8000, 0, {
          id: 'b-q',
          gain: -3.5,
          q: 6.0,
          tunedAtLayerA: noisySnap,
        }),
      ],
      tunedAtLayerA: noisySnap,
    });
    await addConfirmedSession(session, db);

    const savedIem = await getIEM('iem-q', db);
    expect(savedIem?.draftLayerA).toEqual({ bass: 0.3, vocal: 0, treble: 2.3 });
    expect(Object.is(savedIem?.draftLayerA.vocal, -0)).toBe(false);
    expect(savedIem?.tunedAtLayerA).toEqual({ bass: 0, vocal: 1.4, treble: -0.3 });
    expect(Object.is(savedIem?.tunedAtLayerA?.bass, -0)).toBe(false);
    expect(savedIem?.draftLayerB[0]?.tunedAtLayerA).toEqual({ bass: 0, vocal: 1.4, treble: -0.3 });

    const payload = await exportBackupPayload(db);
    const json = JSON.stringify(payload);
    expect(json).not.toContain('0.30000000000000004');
    expect(json).not.toContain('-0.30000000000000004');

    // Also verify backup import cleans noisy JSON AND cleanly imports legacy v1 4-slider + startingMode:'jm1' backups
    const dirtyLegacyJson = JSON.stringify({
      ...payload,
      data: {
        ...payload.data,
        iems: [
          {
            ...payload.data.iems[0]!,
            startingMode: 'jm1',
            draftLayerA: { bass: 2.0, tilt: -1.0, vocal: 0.5, air: 2.0 },
          },
        ],
        sessions: [
          {
            ...payload.data.sessions[0]!,
            startingMode: 'jm1',
            layerA: { bass: 2.0, tilt: -1.0, vocal: 0.5, air: 1.5 },
            tunedAtLayerA: noisySnap,
          },
        ],
      },
    });
    const parsed = parseAndValidateBackup(dirtyLegacyJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.data.iems[0]!.startingMode).toBe('ief2025');
    // Active IEM draft upgraded cleanly to Hibrid C 3-slider (no v1_4slider leak into UI)
    expect(parsed.backup.data.iems[0]!.draftLayerA).toEqual({
      bass: 2.0,
      vocal: 0.5,
      treble: 0,
    });
    expect(parsed.backup.data.sessions[0]!.startingMode).toBe('jm1');
    // Confirmed session preserves v1_4slider for bit-exact historical My Sound curves
    expect(parsed.backup.data.sessions[0]!.layerA).toEqual({
      bass: 2.0,
      vocal: 0.5,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: -1.0,
      legacyAir: 1.5,
    });
    expect(parsed.backup.data.sessions[0]!.tunedAtLayerA).toEqual({ bass: 0, vocal: 1.4, treble: -0.3 });
  });

  it('round-trips quantized tunedBaseDbAtFc in backups and cleanly imports legacy backups lacking tunedBaseDbAtFc', async () => {
    const db = openFreshDb('tuned-base-db-backup');
    const fWithBase = createLayerBFilter('peak', 6628, 0, {
      id: 'b-freq-stale',
      gain: -3.5,
      q: 6.0,
      tunedAtLayerA: { ...DEFAULT_LAYER_A },
      tunedBaseDbAtFc: -0.04, // rounds to 0 without -0
    });
    const fWithDecimal = createLayerBFilter('dip', 9200, 1, {
      id: 'b-freq-dec',
      gain: 2.0,
      q: 3.0,
      tunedAtLayerA: { ...DEFAULT_LAYER_A },
      tunedBaseDbAtFc: 1.1 + 0.2, // 1.3000000000000003 -> 1.3
    });

    await upsertIEM(
      makeIemRecord('iem-base-db', {
        draftLayerB: [fWithBase, fWithDecimal],
      }),
      db,
    );

    const payload = await exportBackupPayload(db);
    const parsed = parseAndValidateBackup(JSON.stringify(payload));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const restoredFilters = parsed.backup.data.iems[0]!.draftLayerB;
    expect(restoredFilters[0]!.tunedBaseDbAtFc).toBe(0);
    expect(Object.is(restoredFilters[0]!.tunedBaseDbAtFc, -0)).toBe(false);
    expect(restoredFilters[1]!.tunedBaseDbAtFc).toBe(1.3);

    // Legacy backup omitting tunedBaseDbAtFc must still import cleanly
    const legacyPayload = structuredClone(payload);
    delete legacyPayload.data.iems[0]!.draftLayerB[0]!.tunedBaseDbAtFc;
    delete legacyPayload.data.iems[0]!.draftLayerB[1]!.tunedBaseDbAtFc;

    const legacyParsed = parseAndValidateBackup(JSON.stringify(legacyPayload));
    expect(legacyParsed.ok).toBe(true);
    if (!legacyParsed.ok) return;
    expect(legacyParsed.backup.data.iems[0]!.draftLayerB[0]!.tunedBaseDbAtFc).toBeUndefined();
  });
});

it('rolls back a confirmation with reset when the IEM disappeared before the transaction', async () => {
  const db = openFreshDb('missing-reset-iem');
  const sess = makeSessionRecord('sess-orphan', 'missing');
  await expect(saveConfirmedSessionTx(sess, {
    resetIemId: 'missing', resetDraftLayerA: DEFAULT_LAYER_A,
  }, db)).rejects.toThrow('IEM record is no longer available');
  expect(await db.sessions.count()).toBe(0);
  expect(await db.iems.count()).toBe(0);
});
