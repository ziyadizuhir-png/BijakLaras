/**
 * Local-first IndexedDB database schema powered by Dexie.js.
 * Do NOT store FR curves, listeningTrimDb, or session history in localStorage.
 */

import Dexie, { type EntityTable } from 'dexie';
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
