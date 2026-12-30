/**
 * Silent Auto-Recovery Storage Mirror for Capacitor Android (`Directory.Data`).
 *
 * WHY THIS EXISTS:
 * Android WebView IndexedDB can be evicted under extreme device storage pressure
 * (see Capacitor storage docs & real Android production reports).
 * Keeping Dexie/IndexedDB as the fast primary store preserves 100% Web/PWA & v1–v3
 * migration compatibility, while silently mirroring a validated JSON snapshot into
 * private app-internal `Directory.Data` makes user data immune to WebView eviction.
 *
 * Completely dormant on Web/PWA (`isNativePlatform() === false`).
 */

import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import {
  exportBackupPayload,
  getDefaultDatabase,
  parseAndValidateBackup,
  restoreBackup,
  type BijakLarasDB,
} from '../db/index.ts';
import { isNativePlatform } from './platform.ts';

export const NATIVE_MIRROR_PATH = 'bijak_laras_mirror.json';

export interface MirrorFileSystemAdapter {
  writeUtf8(path: string, data: string): Promise<void>;
  readUtf8(path: string): Promise<string | null>;
  deleteFile(path: string): Promise<void>;
}

const capacitorFsAdapter: MirrorFileSystemAdapter = {
  async writeUtf8(path: string, data: string): Promise<void> {
    await Filesystem.writeFile({
      path,
      data,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  },
  async readUtf8(path: string): Promise<string | null> {
    try {
      const res = await Filesystem.readFile({
        path,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      return typeof res.data === 'string' ? res.data : null;
    } catch {
      return null;
    }
  },
  async deleteFile(path: string): Promise<void> {
    try {
      await Filesystem.deleteFile({
        path,
        directory: Directory.Data,
      });
    } catch {
      // Ignore missing mirror file
    }
  },
};

/**
 * Exports the current Dexie database to a validated JSON snapshot in `Directory.Data`.
 * Never throws to callers so UI saves are never blocked if filesystem is busy.
 */
export async function mirrorDatabaseToNativeStorage(
  db: BijakLarasDB = getDefaultDatabase(),
  adapter: MirrorFileSystemAdapter = capacitorFsAdapter,
  forceRun: boolean = false,
): Promise<boolean> {
  if (!forceRun && !isNativePlatform()) return false;
  try {
    const payload = await exportBackupPayload(db);
    await adapter.writeUtf8(NATIVE_MIRROR_PATH, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks if IndexedDB is completely empty (possible WebView eviction) and, if a valid
 * mirror exists in `Directory.Data`, restores it atomically before UI hydration completes.
 * Returns the restored summary if recovery occurred, or `null` otherwise.
 */
export async function recoverDatabaseFromNativeMirrorIfEmpty(
  db: BijakLarasDB = getDefaultDatabase(),
  adapter: MirrorFileSystemAdapter = capacitorFsAdapter,
  forceRun: boolean = false,
): Promise<{ iemCount: number; sessionCount: number; targetCount: number } | null> {
  if (!forceRun && !isNativePlatform()) return null;
  try {
    const [iemCount, sessionCount, targetCount] = await Promise.all([
      db.iems.count(),
      db.sessions.count(),
      db.customTargets.count(),
    ]);
    if (iemCount > 0 || sessionCount > 0 || targetCount > 0) {
      return null;
    }

    const rawJson = await adapter.readUtf8(NATIVE_MIRROR_PATH);
    if (!rawJson) return null;

    const parsed = parseAndValidateBackup(rawJson);
    if (!parsed.ok) return null;

    if (
      parsed.summary.iemCount === 0 &&
      parsed.summary.sessionCount === 0 &&
      parsed.summary.targetCount === 0
    ) {
      return null;
    }

    return await restoreBackup(db, parsed.backup, 'replace');
  } catch {
    return null;
  }
}

/**
 * Removes the native mirror file when the user explicitly executes "Reset All Data".
 */
export async function clearNativeDatabaseMirror(
  adapter: MirrorFileSystemAdapter = capacitorFsAdapter,
  forceRun: boolean = false,
): Promise<void> {
  if (!forceRun && !isNativePlatform()) return;
  try {
    await adapter.deleteFile(NATIVE_MIRROR_PATH);
  } catch {
    // Ignore errors
  }
}
