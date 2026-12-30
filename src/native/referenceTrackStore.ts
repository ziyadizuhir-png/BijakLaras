/**
 * Persistent Reference Music Track & Smart Loop Window store for Capacitor Android.
 *
 * Saves the user's imported reference track (MP3/FLAC/WAV/OGG/M4A up to 80 MB) and its
 * analyzed/adjusted Smart Loop windows into private `Directory.Data/reference_track/` so
 * every tuning session on Android resumes with the exact same reference song and loop segments
 * without needing to re-import on every app launch.
 *
 * Completely dormant on Web/PWA (`isNativePlatform() === false`).
 */

import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { SmartLoopWindows } from '../audio/index.ts';
import { isNativePlatform } from './platform.ts';

const REF_DIR = 'reference_track';
const REF_META_PATH = `${REF_DIR}/meta.json`;
const MAX_PERSIST_BYTES = 80 * 1024 * 1024; // 80 MB safety cap for WebView Base64 bridge

export interface PersistedReferenceTrackMeta {
  name: string;
  mimeType: string;
  filePath: string;
  sizeBytes: number;
  savedAt: number;
  loopWindows: SmartLoopWindows | null;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Invalid Data URL while encoding reference track.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed reading audio file.'));
    reader.readAsDataURL(file);
  });
}

function sanitizeExt(filename: string): string {
  const match = filename.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1]! : 'bin';
}

/**
 * Persists an imported reference audio File into `Directory.Data/reference_track/`.
 * Returns `true` if saved cleanly, or `false` on web/PWA or if file exceeds safety limit.
 */
export async function persistReferenceTrack(
  file: File,
  loopWindows: SmartLoopWindows | null = null,
): Promise<boolean> {
  if (!isNativePlatform()) return false;
  if (file.size <= 0 || file.size > MAX_PERSIST_BYTES) return false;

  try {
    // Clean up any previous track file with a different extension
    const prevMeta = await readReferenceTrackMeta();
    const ext = sanitizeExt(file.name);
    const filePath = `${REF_DIR}/active_track.${ext}`;

    const base64 = await fileToBase64(file);
    await Filesystem.writeFile({
      path: filePath,
      data: base64,
      directory: Directory.Data,
      recursive: true,
    });

    if (prevMeta && prevMeta.filePath !== filePath) {
      await Filesystem.deleteFile({
        path: prevMeta.filePath,
        directory: Directory.Data,
      }).catch(() => {});
    }

    const meta: PersistedReferenceTrackMeta = {
      name: file.name,
      mimeType: file.type || 'audio/mpeg',
      filePath,
      sizeBytes: file.size,
      savedAt: Date.now(),
      loopWindows,
    };

    await Filesystem.writeFile({
      path: REF_META_PATH,
      data: JSON.stringify(meta),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Updates only the saved Smart Loop windows for the currently persisted reference track.
 */
export async function updatePersistedReferenceLoopWindows(
  trackName: string,
  loopWindows: SmartLoopWindows | null,
): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    const meta = await readReferenceTrackMeta();
    if (!meta || meta.name !== trackName) return;
    const updated: PersistedReferenceTrackMeta = {
      ...meta,
      loopWindows,
    };
    await Filesystem.writeFile({
      path: REF_META_PATH,
      data: JSON.stringify(updated),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  } catch {
    // Non-fatal
  }
}

async function readReferenceTrackMeta(): Promise<PersistedReferenceTrackMeta | null> {
  try {
    const res = await Filesystem.readFile({
      path: REF_META_PATH,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    if (typeof res.data !== 'string') return null;
    const parsed = JSON.parse(res.data) as Partial<PersistedReferenceTrackMeta>;
    if (
      typeof parsed.name !== 'string' ||
      typeof parsed.filePath !== 'string' ||
      !parsed.name ||
      !parsed.filePath
    ) {
      return null;
    }
    return {
      name: parsed.name,
      mimeType: typeof parsed.mimeType === 'string' && parsed.mimeType ? parsed.mimeType : 'audio/mpeg',
      filePath: parsed.filePath,
      sizeBytes: typeof parsed.sizeBytes === 'number' ? parsed.sizeBytes : 0,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      loopWindows: parsed.loopWindows ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Loads the persisted reference audio track (and saved Smart Loop windows) from native storage.
 * Returns `null` on Web/PWA or if no track has been imported yet.
 */
export async function loadPersistedReferenceTrack(): Promise<{
  file: File;
  loopWindows: SmartLoopWindows | null;
} | null> {
  if (!isNativePlatform()) return null;
  try {
    const meta = await readReferenceTrackMeta();
    if (!meta) return null;

    const audioRes = await Filesystem.readFile({
      path: meta.filePath,
      directory: Directory.Data,
    });
    if (typeof audioRes.data !== 'string' || audioRes.data.length === 0) {
      return null;
    }

    // Native C++ base64 decode via fetch(data:...) avoids JS memory spikes on large FLAC files
    const dataUrl = `data:${meta.mimeType};base64,${audioRes.data}`;
    const blob = await fetch(dataUrl).then((r) => r.blob());
    const file = new File([blob], meta.name, {
      type: meta.mimeType,
      lastModified: meta.savedAt,
    });
    return { file, loopWindows: meta.loopWindows };
  } catch {
    return null;
  }
}

/**
 * Clears any persisted reference track when the user resets all app data.
 */
export async function clearPersistedReferenceTrack(): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    const meta = await readReferenceTrackMeta();
    if (meta) {
      await Filesystem.deleteFile({
        path: meta.filePath,
        directory: Directory.Data,
      }).catch(() => {});
    }
    await Filesystem.deleteFile({
      path: REF_META_PATH,
      directory: Directory.Data,
    }).catch(() => {});
  } catch {
    // Ignore errors
  }
}
