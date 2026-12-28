/**
 * Local-first IndexedDB database schema powered by Dexie.js.
 * Do NOT store FR curves, listeningTrimDb, or session history in localStorage.
 */

import Dexie, { type EntityTable } from 'dexie';
import {
  consolidatePEQ,
  createLogGrid,
  DEFAULT_SAMPLE_RATE,
  PEQ_CONSOLIDATOR_VERSION,
} from '../dsp/index.ts';
import type {
  AppSettingRecord,
  CustomTargetRecord,
  IEMRecord,
  SessionRecord,
} from './serialization.ts';

export const DEFAULT_DB_NAME = 'bijak-laras-db';

export class BijakLarasDB extends Dexie {
  public iems!: EntityTable<IEMRecord, 'id'>;
  public sessions!: EntityTable<SessionRecord, 'sessionId'>;
  public customTargets!: EntityTable<CustomTargetRecord, 'id'>;
  public settings!: EntityTable<AppSettingRecord, 'key'>;

  constructor(name: string = DEFAULT_DB_NAME) {
    super(name);
    this.version(1).stores({
      iems: 'id, rigType, name, updatedAt',
      sessions: 'sessionId, iemId, rigType, confirmedAt, [iemId+confirmedAt]',
      customTargets: 'id, rigType, importedAt',
      settings: 'key',
    });

    // Safe non-destructive v2 upgrade:
    //  - Preserves all existing v1 IEMs, sessions, targets, and settings
    //  - Backfills per-filter `tunedAtLayerA` on Layer B filters when legacy top-level snapshot exists
    //  - Backfills immutable `peqSnapshot` on existing confirmed sessions so exports remain reproducible
    this.version(2)
      .stores({
        iems: 'id, rigType, name, updatedAt',
        sessions: 'sessionId, iemId, rigType, confirmedAt, [iemId+confirmedAt]',
        customTargets: 'id, rigType, importedAt',
        settings: 'key',
      })
      .upgrade(async (tx) => {
        const defaultFreqs = createLogGrid();

        await tx
          .table<IEMRecord, string>('iems')
          .toCollection()
          .modify((iem) => {
            if (iem.tunedAtLayerA && Array.isArray(iem.draftLayerB)) {
              iem.draftLayerB = iem.draftLayerB.map((f) =>
                f.tunedAtLayerA ? f : { ...f, tunedAtLayerA: { ...iem.tunedAtLayerA! } },
              );
            }
          });

        await tx
          .table<SessionRecord, string>('sessions')
          .toCollection()
          .modify((sess) => {
            if (sess.tunedAtLayerA && Array.isArray(sess.layerB)) {
              sess.layerB = sess.layerB.map((f) =>
                f.tunedAtLayerA ? f : { ...f, tunedAtLayerA: { ...sess.tunedAtLayerA! } },
              );
            }

            if (!sess.peqSnapshot) {
              const mode =
                Array.isArray(sess.layerB) && sess.layerB.some((f) => f.enabled)
                  ? 'full'
                  : 'tasteOnly';
              const freqs =
                Array.isArray(sess.rawFR?.freqs) && sess.rawFR.freqs.length >= 20
                  ? Float64Array.from(sess.rawFR.freqs)
                  : defaultFreqs;
              const consolidated = consolidatePEQ({
                layer0Filters: Array.isArray(sess.layer0Filters) ? sess.layer0Filters : [],
                layerA: sess.layerA,
                layerBFilters: Array.isArray(sess.layerB) ? sess.layerB : [],
                freqs,
                mode,
                sampleRate: DEFAULT_SAMPLE_RATE,
              });
              sess.peqSnapshot = {
                mode: consolidated.mode,
                filters: consolidated.filters.map((f) => ({ ...f })),
                preampDb: consolidated.preampDb,
                sampleRate: DEFAULT_SAMPLE_RATE,
                solverVersion: `${PEQ_CONSOLIDATOR_VERSION}-migrated`,
                bandCount: consolidated.bandCount,
                headroomWarning: consolidated.headroomWarning,
                rmseDb: consolidated.rmseDb,
                maxErrorDb: consolidated.maxErrorDb,
              };
            }
          });
      });
  }
}

let defaultDbInstance: BijakLarasDB | null = null;

/**
 * Creates a fresh isolated Dexie database instance (ideal for Vitest + fake-indexeddb).
 */
export function createDatabase(name: string = DEFAULT_DB_NAME): BijakLarasDB {
  return new BijakLarasDB(name);
}

/**
 * Returns the app-wide singleton Dexie database instance.
 */
export function getDefaultDatabase(): BijakLarasDB {
  if (!defaultDbInstance) {
    defaultDbInstance = new BijakLarasDB(DEFAULT_DB_NAME);
  }
  return defaultDbInstance;
}
