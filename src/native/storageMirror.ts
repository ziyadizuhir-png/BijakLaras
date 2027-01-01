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
  type BijakLarasBackup,
  type BijakLarasDB,
  type RestoreMode,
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
    } catch (error) {
      // Capacitor Filesystem: only a missing file is a successful no-op.
      if ((error as { code?: string } | null)?.code !== 'OS-PLUG-FILE-0008') throw error;
    }
  },
};

// Saves are fire-and-forget. Serialise every mutation of the single mirror path,
// including deletion, so a slow write cannot resurrect an older snapshot after
// a reset or an explicit empty restore.
let mirrorTail: Promise<void> = Promise.resolve();
function queueMirrorMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = mirrorTail.then(operation);
  mirrorTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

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
  return queueMirrorMutation(async () => {
    const payload = await exportBackupPayload(db);
    await adapter.writeUtf8(NATIVE_MIRROR_PATH, JSON.stringify(payload));
    return true;
  }).catch(() => false);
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
 * Removes the native mirror file when the user explicitly executes "Reset All Data"
 * or replaces the database with an empty backup.
 * Errors are propagated: a failure here would let stale content return on the next
 * launch, so callers must stop before destroying the primary database.
 */
export async function clearNativeDatabaseMirror(
  adapter: MirrorFileSystemAdapter = capacitorFsAdapter,
  forceRun: boolean = false,
): Promise<void> {
  if (!forceRun && !isNativePlatform()) return;
  await queueMirrorMutation(() => adapter.deleteFile(NATIVE_MIRROR_PATH));
}

/**
 * Restores a user-supplied backup through the mirror-aware path.
 *
 * An intentional *empty* replace looks exactly like WebView eviction at the next
 * launch, so the stale recovery copy is deleted first and the user's data is only
 * replaced once that deletion succeeded.
 */
export async function restoreUserBackup(
  db: BijakLarasDB,
  backup: BijakLarasBackup,
  mode: RestoreMode,
  adapter: MirrorFileSystemAdapter = capacitorFsAdapter,
  forceRun: boolean = false,
): Promise<{ iemCount: number; sessionCount: number; targetCount: number }> {
  const { iems, sessions, customTargets } = backup.data;
  if (mode === 'replace' && iems.length === 0 && sessions.length === 0 && customTargets.length === 0) {
    await clearNativeDatabaseMirror(adapter, forceRun);
  }
  return restoreBackup(db, backup, mode);
}
