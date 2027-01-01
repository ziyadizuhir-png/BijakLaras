// STAGE 6 PROBE (temporary): backup/restore compatibility + duplicate-key behaviour.
import { describe, expect, it, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { exportBackupPayload, parseAndValidateBackup, restoreBackup } from '../db/backup.ts';
import { getDefaultDatabase } from '../db/database.ts';

function minimalIem(id: string, updatedAt: number) {
  const freqs = Array.from({ length: 64 }, (_, i) => 20 * Math.pow(1000, i / 63));
  const spl = freqs.map(() => 90);
  return {
    id, name: `IEM ${id}`, rigType: 'IEC-711' as const,
    rawFR: { freqs, spl },
    createdAt: 1000, updatedAt,
    draftLayerA: { bass: 0, vocal: 0, treble: 0 }, draftLayerB: [],
    tunedAtLayerA: null, listeningTrimDb: 0,
  };
}

describe('PROBE: backup integrity', () => {
  beforeEach(async () => {
    const db = getDefaultDatabase();
    await db.delete();
    await db.open();
  });

  it('export -> import round-trips identical counts/values', async () => {
    const db = getDefaultDatabase();
    await db.iems.put(minimalIem('a', 10) as never);
    await db.iems.put(minimalIem('b', 20) as never);
    const payload = await exportBackupPayload(db);
    const text = JSON.stringify(payload);
    const parsed = parseAndValidateBackup(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.summary.iemCount).toBe(2);
    const fresh = getDefaultDatabase();
    await fresh.delete(); await fresh.open();
    await restoreBackup(fresh, parsed.backup, 'replace');
    expect(await fresh.iems.count()).toBe(2);
  });

  // Informational: can a hand-edited backup carry duplicate keys?
  it('reports duplicate-key behaviour in replace mode', async () => {
    const db = getDefaultDatabase();
    const payload = await exportBackupPayload(db);
    const dup = JSON.parse(JSON.stringify(payload));
    dup.data.iems = [minimalIem('same', 10), minimalIem('same', 99)];
    const parsed = parseAndValidateBackup(JSON.stringify(dup));
    console.log('DUP REPLACE parse ok =', parsed.ok);
    if (parsed.ok) {
      const fresh = getDefaultDatabase();
      await fresh.delete(); await fresh.open();
      await restoreBackup(fresh, parsed.backup, 'replace');
      const rows = await fresh.iems.toArray();
      console.log('DUP REPLACE rows =', rows.length, 'updatedAt =', rows.map((r) => r.updatedAt));
    }
  });

  it('reports duplicate-key behaviour in merge mode', async () => {
    const db = getDefaultDatabase();
    const payload = await exportBackupPayload(db);
    const dup = JSON.parse(JSON.stringify(payload));
    dup.data.iems = [minimalIem('same', 99), minimalIem('same', 10)];
    const parsed = parseAndValidateBackup(JSON.stringify(dup));
    console.log('DUP MERGE parse ok =', parsed.ok);
    if (parsed.ok) {
      const fresh = getDefaultDatabase();
      await fresh.delete(); await fresh.open();
      await restoreBackup(fresh, parsed.backup, 'merge');
      const rows = await fresh.iems.toArray();
      console.log('DUP MERGE rows =', rows.length, 'updatedAt =', rows.map((r) => r.updatedAt));
    }
  });
});
