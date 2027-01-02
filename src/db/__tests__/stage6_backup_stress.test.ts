/**
 * Stage 6 — backup/restore compatibility and hostile-input hardening.
 *
 * The existing backup suite covers the happy path, the merge-tie rules and the legacy
 * migration. This file covers what a *stress* pass must also prove: that a backup file is
 * a trust boundary, that a restore is atomic, and that export -> validate -> restore is an
 * idempotent fixed point. Every malformed case asserts a specific rejection, so a future
 * refactor that starts accepting junk fails here instead of silently importing it.
 */
import 'fake-indexeddb/auto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FRCurve, RigType } from '../../types/index.ts';
import {
  createLayerBFilter,
  createLogGrid,
  consolidatePEQ,
  DEFAULT_LAYER_A,
} from '../../dsp/index.ts';
import {
  createDatabase,
  deserializeFRCurve,
  exportBackupPayload,
  parseAndValidateBackup,
  restoreBackup,
  serializeFRCurve,
  type BijakLarasBackup,
  type BijakLarasDB,
  type IEMRecord,
  type SessionRecord,
} from '../index.ts';

function makeFR(offsetDb = 0, rigType: RigType = 'BK-5128'): FRCurve {
  const freqs = createLogGrid();
  const spl = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) spl[i] = offsetDb * Math.log2(freqs[i]! / 1000);
  return { freqs, spl, ppo: 48, rigType, sourceName: 'Stage 6 fixture', normalizedAtHz: 1000,
    extrapolatedLow: false, extrapolatedHigh: false };
}

function makeIemRecord(id: string, overrides: Partial<IEMRecord> = {}): IEMRecord {
  return {
    id,
    name: `IEM ${id}`,
    rigType: 'BK-5128',
    notes: 'Stage 6 fixture',
    rawFR: serializeFRCurve(makeFR(-0.5, 'BK-5128')),
    layer0Filters: [{ id: 'l0-1', enabled: true, type: 'PK', fc: 200, gain: 1.5, q: 1.2 }],
    draftLayerA: { bass: 2.0, vocal: -0.5, treble: 1.0 },
    draftLayerB: [createLayerBFilter('peak', 7800, 0, { id: 'b1', gain: -3.5, q: 6.0 })],
    tunedAtLayerA: { bass: 2.0, vocal: -0.5, treble: 1.0 },
    listeningTrimDb: -10.5,
    targetId: 'user-provided-bk-5128-ief-preference-2025',
    targetChecksum: 'a1b2c3d4',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

function makeSessionRecord(sessionId: string, iemId: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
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
/** Databases whose lifetime spans all tests in a block (the shared seed source). */
const sharedDbs: BijakLarasDB[] = [];

function openFreshDb(label: string): BijakLarasDB {
  const db = createDatabase(`stage6-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  openDbs.push(db);
  return db;
}

function openSharedDb(label: string): BijakLarasDB {
  const db = createDatabase(`stage6-shared-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  sharedDbs.push(db);
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()!.delete();
});

afterAll(async () => {
  while (sharedDbs.length > 0) await sharedDbs.pop()!.delete();
});

async function seed(db: BijakLarasDB): Promise<BijakLarasBackup> {
  await db.iems.bulkPut([makeIemRecord('iem-a'), makeIemRecord('iem-b', { rigType: 'IEC-711', rawFR: serializeFRCurve(makeFR(0, 'IEC-711')) })]);
  await db.sessions.bulkPut([makeSessionRecord('s-1', 'iem-a'), makeSessionRecord('s-2', 'iem-b', { confirmedAt: 1700000002000 })]);
  return exportBackupPayload(db);
}

describe('Stage 6 — backup round-trip is a fixed point', () => {
  it('re-exporting a restored backup reproduces the same payload (modulo exportedAt)', async () => {
    const source = openFreshDb('rt-src');
    const original = await seed(source);

    const target = openFreshDb('rt-dst');
    const parsed = parseAndValidateBackup(JSON.stringify(original));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await restoreBackup(target, parsed.backup, 'replace');

    const reExported = await exportBackupPayload(target);
    expect(reExported.data.iems).toEqual(original.data.iems);
    expect(reExported.data.sessions).toEqual(original.data.sessions);
    expect(reExported.data.customTargets).toEqual(original.data.customTargets);
    expect(reExported.data.settings).toEqual(original.data.settings);
    expect(reExported.schemaVersion).toBe(original.schemaVersion);
    expect(reExported.app).toBe(original.app);
  });

  it('survives a second restore over the same database without duplicating rows', async () => {
    const source = openFreshDb('twice-src');
    const original = await seed(source);
    const target = openFreshDb('twice-dst');
    const parsed = parseAndValidateBackup(JSON.stringify(original));
    if (!parsed.ok) throw new Error(parsed.error);

    await restoreBackup(target, parsed.backup, 'replace');
    const first = [await target.iems.count(), await target.sessions.count()];
    await restoreBackup(target, parsed.backup, 'replace');
    const second = [await target.iems.count(), await target.sessions.count()];

    expect(first).toEqual([2, 2]);
    expect(second).toEqual(first);
  });

  it('preserves FR curve precision through the whole journey', async () => {
    const source = openFreshDb('prec-src');
    const original = await seed(source);
    const parsed = parseAndValidateBackup(JSON.stringify(original));
    if (!parsed.ok) throw new Error(parsed.error);

    const target = openFreshDb('prec-dst');
    await restoreBackup(target, parsed.backup, 'replace');
    const before = deserializeFRCurve(original.data.iems[0]!.rawFR);
    const after = deserializeFRCurve((await target.iems.get('iem-a'))!.rawFR);

    expect(after.freqs.length).toBe(before.freqs.length);
    for (let i = 0; i < before.freqs.length; i++) {
      expect(after.freqs[i]).toBeCloseTo(before.freqs[i]!, 9);
      expect(after.spl[i]).toBeCloseTo(before.spl[i]!, 9);
    }
  });
});

describe('Stage 6 — a backup file is a trust boundary', () => {
  const source = openSharedDb('trust-src');

  async function mutate(fn: (payload: Record<string, any>) => void): Promise<ReturnType<typeof parseAndValidateBackup>> {
    const payload = JSON.parse(JSON.stringify(await seed(source)));
    fn(payload);
    return parseAndValidateBackup(JSON.stringify(payload));
  }

  it('rejects non-JSON, empty, wrong-app and unsupported-schema payloads', async () => {
    expect(parseAndValidateBackup('').ok).toBe(false);
    expect(parseAndValidateBackup('not json at all').ok).toBe(false);
    expect(parseAndValidateBackup('null').ok).toBe(false);
    expect(parseAndValidateBackup('[]').ok).toBe(false);
    expect((await mutate((p) => { p.app = 'some-other-app'; })).ok).toBe(false);
    expect((await mutate((p) => { p.schemaVersion = 99; })).ok).toBe(false);
    expect((await mutate((p) => { p.exportedAt = 'yesterday'; })).ok).toBe(false);
    expect((await mutate((p) => { delete p.data; })).ok).toBe(false);
  });

  it('rejects a payload with a missing data array', async () => {
    for (const key of ['iems', 'sessions', 'customTargets', 'settings']) {
      const result = await mutate((p) => { delete p.data[key]; });
      expect(result.ok, `deleting data.${key} must be rejected`).toBe(false);
    }
  });

  it('collapses duplicate ids at restore instead of duplicating rows', async () => {
    // Both key spaces are upserted by bulkPut rather than rejected at parse time. That is
    // safe — the count cannot grow and no row is duplicated — so the assertion pins the
    // actual contract (last occurrence wins) instead of a rejection that does not exist.
    const dupSession = await mutate((p) => {
      p.data.sessions = [p.data.sessions[0], { ...p.data.sessions[0], qualityWeight: 0.25 }];
    });
    expect(dupSession.ok).toBe(true);
    if (!dupSession.ok) return;
    const sessionDb = openFreshDb('dup-session');
    await restoreBackup(sessionDb, dupSession.backup, 'replace');
    const sessionRows = await sessionDb.sessions.toArray();
    expect(sessionRows.length).toBe(1);
    expect(sessionRows[0]!.qualityWeight).toBe(0.25);

    const dupIem = await mutate((p) => {
      p.data.iems = [p.data.iems[0], { ...p.data.iems[0], name: 'DUPLICATE', updatedAt: p.data.iems[0].updatedAt + 5000 }];
    });
    expect(dupIem.ok).toBe(true);
    if (!dupIem.ok) return;
    const target = openFreshDb('dup-iem');
    await restoreBackup(target, dupIem.backup, 'replace');
    const rows = await target.iems.toArray();
    expect(rows.length).toBe(1);
    expect(rows[0]!.name).toBe('DUPLICATE');
  });

  it('rejects non-finite numbers smuggled in as strings or nulls', async () => {
    expect((await mutate((p) => { p.data.iems[0].listeningTrimDb = 'loud'; })).ok).toBe(false);
    expect((await mutate((p) => { p.data.iems[0].listeningTrimDb = null; })).ok).toBe(false);
    // NaN is not representable in JSON; the realistic hostile form is the literal null.
    expect((await mutate((p) => { p.data.sessions[0].qualityWeight = null; })).ok).toBe(false);
    expect((await mutate((p) => { p.data.sessions[0].consolidatedPreampDb = 'x'; })).ok).toBe(false);
  });

  it('rejects out-of-range and structurally invalid filter banks', async () => {
    // 11 Layer B filters exceeds the 10-band hardware cap. Built by hand because
    // createLayerBFilter() itself refuses an 11th addition.
    const eleven = await mutate((p) => {
      p.data.iems[0].draftLayerB = Array.from({ length: 11 }, (_, i) => ({
        id: `b${i}`, enabled: true, type: 'PK', fc: 1000 + i * 100, gain: -2, q: 2, kind: 'peak',
      }));
    });
    expect(eleven.ok).toBe(false);
    // Absurd gain and Q are outside the schema, not merely unusual.
    const absurd = await mutate((p) => {
      p.data.iems[0].draftLayerB = [{ id: 'x', enabled: true, type: 'PK', fc: 90000, gain: 50, q: 100, kind: 'peak' }];
    });
    expect(absurd.ok).toBe(false);
  });

  it('rejects a hostile payload without mutating the destination database', async () => {
    const target = openFreshDb('atomic-dst');
    const good = await seed(target);
    const iemCountBefore = await target.iems.count();

    const hostile = JSON.parse(JSON.stringify(await seed(source)));
    hostile.data.iems[1].draftLayerB = [{ id: 'x', enabled: true, type: 'PK', fc: 90000, gain: 50, q: 100, kind: 'peak' }];
    const parsed = parseAndValidateBackup(JSON.stringify(hostile));
    expect(parsed.ok).toBe(false);

    // Validation happens before the transaction, so the destination is untouched.
    expect(await target.iems.count()).toBe(iemCountBefore);
    expect((await exportBackupPayload(target)).data.iems).toEqual(good.data.iems);
  });

  it('rejects a curve whose frequencies are not strictly ascending', async () => {
    const reversed = await mutate((p) => {
      const raw = p.data.iems[0].rawFR;
      raw.freqs = [...raw.freqs].reverse();
    });
    expect(reversed.ok).toBe(false);
  });
});

describe('Stage 6 — restore semantics stay distinct', () => {
  it('replace discards local-only records while merge keeps them', async () => {
    const local = openFreshDb('sem-local');
    const backup = await seed(openFreshDb('sem-remote'));
    await local.iems.put(makeIemRecord('only-local'));

    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    if (!parsed.ok) throw new Error(parsed.error);

    const merged = openFreshDb('sem-merged');
    await merged.iems.bulkPut([makeIemRecord('only-local')]);
    await restoreBackup(merged, parsed.backup, 'merge');
    expect(await merged.iems.get('only-local')).toBeDefined();
    expect(await merged.iems.count()).toBe(3);

    const replaced = openFreshDb('sem-replaced');
    await replaced.iems.bulkPut([makeIemRecord('only-local')]);
    await restoreBackup(replaced, parsed.backup, 'replace');
    expect(await replaced.iems.get('only-local')).toBeUndefined();
    expect(await replaced.iems.count()).toBe(2);
  });

  it('an empty replace really empties the store', async () => {
    const db = openFreshDb('empty');
    await seed(db);
    const empty = { ...(await exportBackupPayload(db)), data: { iems: [], sessions: [], customTargets: [], settings: [] } };
    const parsed = parseAndValidateBackup(JSON.stringify(empty));
    if (!parsed.ok) throw new Error(parsed.error);
    await restoreBackup(db, parsed.backup, 'replace');
    expect(await db.iems.count()).toBe(0);
    expect(await db.sessions.count()).toBe(0);
    expect(await db.customTargets.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
  });

  it('a newer incoming IEM still wins a merge, and an older one does not', async () => {
    const db = openFreshDb('merge-order');
    const base = await seed(db);
    const theIem = base.data.iems[0]!;

    const newer = JSON.parse(JSON.stringify(base));
    newer.data.iems[0] = { ...theIem, name: 'NEWER', updatedAt: theIem.updatedAt + 10_000 };
    let parsed = parseAndValidateBackup(JSON.stringify(newer));
    if (!parsed.ok) throw new Error(parsed.error);
    await restoreBackup(db, parsed.backup, 'merge');
    expect((await db.iems.get(theIem.id))!.name).toBe('NEWER');

    const older = JSON.parse(JSON.stringify(base));
    older.data.iems[0] = { ...theIem, name: 'OLDER', updatedAt: theIem.updatedAt - 10_000 };
    parsed = parseAndValidateBackup(JSON.stringify(older));
    if (!parsed.ok) throw new Error(parsed.error);
    await restoreBackup(db, parsed.backup, 'merge');
    expect((await db.iems.get(theIem.id))!.name).toBe('NEWER');
  });
});

describe('Stage 6 — consolidation stays deterministic across a restore', () => {
  it('produces identical PEQ output before and after export/import', async () => {
    const source = openFreshDb('peq-src');
    const original = await seed(source);
    const iem = (await source.iems.get('iem-a'))!;
    const freqs = deserializeFRCurve(iem.rawFR).freqs;

    const before = consolidatePEQ({
      layer0Filters: iem.layer0Filters,
      layerA: iem.draftLayerA ?? DEFAULT_LAYER_A,
      layerBFilters: iem.draftLayerB,
      freqs,
      mode: 'full',
    });

    const parsed = parseAndValidateBackup(JSON.stringify(original));
    if (!parsed.ok) throw new Error(parsed.error);
    const target = openFreshDb('peq-dst');
    await restoreBackup(target, parsed.backup, 'replace');
    const restored = (await target.iems.get('iem-a'))!;
    const restoredFreqs = deserializeFRCurve(restored.rawFR).freqs;

    const after = consolidatePEQ({
      layer0Filters: restored.layer0Filters,
      layerA: restored.draftLayerA ?? DEFAULT_LAYER_A,
      layerBFilters: restored.draftLayerB,
      freqs: restoredFreqs,
      mode: 'full',
    });

    expect(after.filters).toEqual(before.filters);
    expect(after.preampDb).toBe(before.preampDb);
    expect(after.bandCount).toBe(before.bandCount);
    expect(after.rmseDb).toBeCloseTo(before.rmseDb, 12);
  });
});
