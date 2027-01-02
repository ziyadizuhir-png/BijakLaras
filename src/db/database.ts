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

    // Safe non-destructive v3 upgrade (IEF Preference 2025 + Hibrid C 3-slider):
    //  - Normalizes legacy `startingMode: 'jm1'` -> `'ief2025'`
    //  - Preserves confirmed historical v1 4-slider sessions via `schema: 'v1_4slider'`
    //    so My Sound & exports remain acoustically faithful
    //  - Upgrades active IEM drafts safely to `{ bass, vocal, treble }` so UI sliders never hit NaN
    this.version(3)
      .stores({
        iems: 'id, rigType, name, updatedAt',
        sessions: 'sessionId, iemId, rigType, confirmedAt, [iemId+confirmedAt]',
        customTargets: 'id, rigType, importedAt',
        settings: 'key',
      })
      .upgrade(async (tx) => {
        const upgradeLegacyLayerAForHistory = (raw: unknown) => {
          if (!raw || typeof raw !== 'object') return { bass: 0, vocal: 0, treble: 0 };
          const obj = raw as Record<string, unknown>;
          if ('tilt' in obj && 'air' in obj && !('treble' in obj)) {
            return {
              bass: typeof obj.bass === 'number' && Number.isFinite(obj.bass) ? obj.bass : 0,
              vocal: typeof obj.vocal === 'number' && Number.isFinite(obj.vocal) ? obj.vocal : 0,
              treble: 0,
              schema: 'v1_4slider' as const,
              legacyTilt: typeof obj.tilt === 'number' && Number.isFinite(obj.tilt) ? obj.tilt : 0,
              legacyAir: typeof obj.air === 'number' && Number.isFinite(obj.air) ? obj.air : 0,
            };
          }
          return raw;
        };

        const upgradeDraftLayerA = (raw: unknown) => {
          if (!raw || typeof raw !== 'object') return { bass: 0, vocal: 0, treble: 0 };
          const obj = raw as Record<string, unknown>;
          if ('treble' in obj && typeof obj.treble === 'number' && Number.isFinite(obj.treble)) {
            return raw;
          }
          const bass = typeof obj.bass === 'number' && Number.isFinite(obj.bass) ? obj.bass : 0;
          const vocal = typeof obj.vocal === 'number' && Number.isFinite(obj.vocal) ? obj.vocal : 0;
          const air = typeof obj.air === 'number' && Number.isFinite(obj.air) ? obj.air : 0;
          const tilt = typeof obj.tilt === 'number' && Number.isFinite(obj.tilt) ? obj.tilt : 0;
          const approxTreble = Math.max(-5.0, Math.min(6.0, Math.round((tilt + air * 0.5) * 10) / 10));
          return {
            bass: Math.max(-6.0, Math.min(5.0, Math.round(bass * 10) / 10)),
            vocal: Math.max(-3.5, Math.min(3.5, Math.round(vocal * 10) / 10)),
            treble: Object.is(approxTreble, -0) ? 0 : approxTreble,
          };
        };

        await tx
          .table<IEMRecord, string>('iems')
          .toCollection()
          .modify((iem) => {
            if ((iem.startingMode as string | undefined) === 'jm1') {
              iem.startingMode = 'ief2025';
            }
            iem.draftLayerA = upgradeDraftLayerA(iem.draftLayerA) as IEMRecord['draftLayerA'];
            if (iem.tunedAtLayerA) {
              iem.tunedAtLayerA = upgradeLegacyLayerAForHistory(
                iem.tunedAtLayerA,
              ) as IEMRecord['tunedAtLayerA'];
            }
            if (Array.isArray(iem.draftLayerB)) {
              iem.draftLayerB = iem.draftLayerB.map((f) =>
                f.tunedAtLayerA
                  ? {
                      ...f,
                      tunedAtLayerA: upgradeLegacyLayerAForHistory(
                        f.tunedAtLayerA,
                      ) as typeof f.tunedAtLayerA,
                    }
                  : f,
              );
            }
          });

        await tx
          .table<SessionRecord, string>('sessions')
          .toCollection()
          .modify((sess) => {
            // Keep `startingMode: 'jm1'`. It is the only provenance signal that
            // keeps legacy 4-slider sessions out of the IEF 2025 My Sound average;
            // the v1_4slider layerA schema marks the curve shape, not the exclusion.
            sess.layerA = upgradeLegacyLayerAForHistory(sess.layerA) as SessionRecord['layerA'];
            if (sess.tunedAtLayerA) {
              sess.tunedAtLayerA = upgradeLegacyLayerAForHistory(
                sess.tunedAtLayerA,
              ) as SessionRecord['tunedAtLayerA'];
            }
            if (Array.isArray(sess.layerB)) {
              sess.layerB = sess.layerB.map((f) =>
                f.tunedAtLayerA
                  ? {
                      ...f,
                      tunedAtLayerA: upgradeLegacyLayerAForHistory(
                        f.tunedAtLayerA,
                      ) as typeof f.tunedAtLayerA,
                    }
                  : f,
              );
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
