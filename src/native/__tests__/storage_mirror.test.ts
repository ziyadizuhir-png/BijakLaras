import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  listIEMs,
  listSessions,
  resetAllData,
  saveConfirmedSessionTx,
  serializeFRCurve,
  upsertIEM,
  type BijakLarasDB,
  type IEMRecord,
  type SessionRecord,
} from '../../db/index.ts';
import { createLogGrid, DEFAULT_LAYER_A, PEQ_CONSOLIDATOR_VERSION } from '../../dsp/index.ts';
import {
  clearNativeDatabaseMirror,
  isNativePlatform,
  mirrorDatabaseToNativeStorage,
  recoverDatabaseFromNativeMirrorIfEmpty,
  type MirrorFileSystemAdapter,
} from '../index.ts';

function createMemoryFsAdapter(): {
  adapter: MirrorFileSystemAdapter;
  files: Map<string, string>;
} {
  const files = new Map<string, string>();
  const adapter: MirrorFileSystemAdapter = {
    async writeUtf8(path, data) {
      files.set(path, data);
    },
    async readUtf8(path) {
      return files.get(path) ?? null;
    },
    async deleteFile(path) {
      files.delete(path);
    },
  };
  return { adapter, files };
}

function makeSampleRecords(): { iem: IEMRecord; session: SessionRecord } {
  const freqs = createLogGrid();
  const spl = new Float64Array(freqs.length);
  const rawFR = serializeFRCurve({
    freqs,
    spl,
    ppo: 48,
    rigType: 'BK-5128',
    sourceName: 'Test IEM',
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  });

  const now = Date.now();
  const iem: IEMRecord = {
    id: 'iem-mirror-1',
    name: 'Moondrop Blessing 3',
    rigType: 'BK-5128',
    notes: 'Mirror test',
    rawFR,
    layer0Filters: [],
    draftLayerA: { ...DEFAULT_LAYER_A, bass: 2.0 },
    draftLayerB: [],
    tunedAtLayerA: null,
    listeningTrimDb: -4.0,
    targetId: 'ief-2025-5128',
    targetChecksum: 'chk-1',
    startingMode: 'ief2025',
    startingMySoundCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  const session: SessionRecord = {
    sessionId: 'sess-mirror-1',
    iemId: iem.id,
    rigType: 'BK-5128',
    rawFR,
    layer0Filters: [],
    layerA: { bass: 2.0, vocal: -0.5, treble: 0.5 },
    layerB: [],
    tunedAtLayerA: null,
    listeningTrimDb: -4.0,
    targetId: 'ief-2025-5128',
    targetChecksum: 'chk-1',
    startingMode: 'ief2025',
    startingMySoundCount: 0,
    qualityWeight: 1.0,
    blindVerified: true,
    consolidatedBandCount: 3,
    consolidatedPreampDb: -2.5,
    peqSnapshot: {
      mode: 'tasteOnly',
      filters: [],
      preampDb: -2.5,
      sampleRate: 48000,
      solverVersion: PEQ_CONSOLIDATOR_VERSION,
      bandCount: 3,
      headroomWarning: false,
      rmseDb: 0.05,
      maxErrorDb: 0.1,
    },
    confirmedAt: now,
  };

  return { iem, session };
}

describe('Phase 1 Capacitor Storage Mirror & Web/PWA Safety', () => {
  const openDbs: BijakLarasDB[] = [];

  afterEach(async () => {
    for (const db of openDbs) {
      db.close();
      await db.delete();
    }
    openDbs.length = 0;
  });

  it('stays completely dormant on Web/PWA (isNativePlatform === false)', async () => {
    expect(isNativePlatform()).toBe(false);
    const db = createDatabase(`test-web-dormant-${Date.now()}`);
    openDbs.push(db);
    const { adapter, files } = createMemoryFsAdapter();

    const wrote = await mirrorDatabaseToNativeStorage(db, adapter);
    const recovered = await recoverDatabaseFromNativeMirrorIfEmpty(db, adapter);

    expect(wrote).toBe(false);
    expect(recovered).toBeNull();
    expect(files.size).toBe(0);
  });

  it('recovers full IEM & session data automatically after simulated Android WebView IndexedDB eviction', async () => {
    const db = createDatabase(`test-mirror-evict-${Date.now()}`);
    openDbs.push(db);
    const { adapter, files } = createMemoryFsAdapter();
    const { iem, session } = makeSampleRecords();

    await upsertIEM(iem, db);
    await saveConfirmedSessionTx(session, undefined, db);

    // Mirror to native Directory.Data
    const ok = await mirrorDatabaseToNativeStorage(db, adapter, true);
    expect(ok).toBe(true);
    expect(files.size).toBe(1);

    // Simulate OS WebView IndexedDB eviction
    await resetAllData(db);
    expect((await listIEMs(db)).length).toBe(0);
    expect((await listSessions(undefined, db)).length).toBe(0);

    // Startup hydration automatically recovers from Directory.Data mirror
    const summary = await recoverDatabaseFromNativeMirrorIfEmpty(db, adapter, true);
    expect(summary).not.toBeNull();
    expect(summary?.iemCount).toBe(1);
    expect(summary?.sessionCount).toBe(1);

    const restoredIems = await listIEMs(db);
    const restoredSessions = await listSessions(undefined, db);
    expect(restoredIems).toHaveLength(1);
    expect(restoredIems[0]!.name).toBe('Moondrop Blessing 3');
    expect(restoredSessions).toHaveLength(1);
    expect(restoredSessions[0]!.layerA.bass).toBe(2.0);
  });

  it('does not overwrite non-empty IndexedDB and respects explicit clearNativeDatabaseMirror on reset', async () => {
    const db = createDatabase(`test-mirror-clear-${Date.now()}`);
    openDbs.push(db);
    const { adapter } = createMemoryFsAdapter();
    const { iem } = makeSampleRecords();

    await upsertIEM(iem, db);
    await mirrorDatabaseToNativeStorage(db, adapter, true);

    // Non-empty DB should never be overwritten by mirror
    const noopSummary = await recoverDatabaseFromNativeMirrorIfEmpty(db, adapter, true);
    expect(noopSummary).toBeNull();

    // Explicit Reset All Data clears mirror so wiped data never returns
    await resetAllData(db);
    await clearNativeDatabaseMirror(adapter, true);
    const afterClear = await recoverDatabaseFromNativeMirrorIfEmpty(db, adapter, true);
    expect(afterClear).toBeNull();
    expect((await listIEMs(db)).length).toBe(0);
  });
});
