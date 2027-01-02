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

import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { SmartLoopWindows } from '../audio/index.ts';
import { isNativePlatform } from './platform.ts';
import {
  incomingTrackPath,
  persistReferenceTrackFile,
  type ReferenceTrackFs,
} from './referenceTrackWrite.ts';

const REF_DIR = 'reference_track';
const REF_META_PATH = `${REF_DIR}/meta.json`;
const MAX_PERSIST_BYTES = 80 * 1024 * 1024; // 80 MB safety cap for local reference track storage
// Exact multiple of 3 bytes (~1.5 MB) so each chunk encodes cleanly to Base64 without huge RAM spikes
const WRITE_CHUNK_BYTES = 3 * 512 * 1024;

export interface PersistedReferenceTrackMeta {
  name: string;
  mimeType: string;
  filePath: string;
  sizeBytes: number;
  savedAt: number;
  loopWindows: SmartLoopWindows | null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Invalid Data URL while encoding reference track chunk.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed reading audio file chunk.'));
    reader.readAsDataURL(blob);
  });
}

function sanitizeExt(filename: string): string {
  const match = filename.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1]! : 'bin';
}

const capacitorFs: ReferenceTrackFs = {
  async writeUtf8(path, data) {
    await Filesystem.writeFile({
      path,
      data,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  },
  async readUtf8(path) {
    const res = await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 });
    return typeof res.data === 'string' ? res.data : null;
  },
  async writeChunk(path, data) {
    await Filesystem.writeFile({ path, data, directory: Directory.Data, recursive: true });
  },
  async append(path, data) {
    await Filesystem.appendFile({ path, data, directory: Directory.Data });
  },
  async deleteFile(path) {
    await Filesystem.deleteFile({ path, directory: Directory.Data });
  },
  now: () => Date.now(),
};

// All mutations share meta.json. Keep reads of previous metadata inside the
// queue so a later import, loop edit or reset cannot race an earlier write.
let mutationTail = Promise.resolve();
let canUpdateLoops = true;
function mutateTrack<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(operation);
  mutationTail = result.then(() => undefined, () => undefined);
  return result;
}

/**
 * Persists an imported reference audio File into `Directory.Data/reference_track/`.
 * Writes in bounded 1.5 MB chunks so large FLAC/WAV tracks never trigger WebView OOM spikes.
 * Returns `true` if saved cleanly, or `false` on web/PWA or if file exceeds safety limit.
 */
export async function persistReferenceTrack(
  file: File,
  loopWindows: SmartLoopWindows | null = null,
): Promise<boolean> {
  if (!isNativePlatform()) return false;
  return mutateTrack(async () => {
    // A failed or oversized replacement can have the same name as the old
    // file. Never attach the new track's loop edits to that fallback copy.
    canUpdateLoops = false;
    const saved = await writeTrack(file, loopWindows);
    canUpdateLoops = saved;
    return saved;
  });
}

async function writeTrack(file: File, loopWindows: SmartLoopWindows | null): Promise<boolean> {
  if (file.size <= 0 || file.size > MAX_PERSIST_BYTES) return false;

  const ext = sanitizeExt(file.name);
  const prevMeta = await readReferenceTrackMeta();
  // Never overwrite the previous copy in place: a mid-write failure would destroy
  // a track that still works while the metadata keeps pointing at it.
  const stamp = Date.now();
  const candidate = incomingTrackPath(ext, stamp);
  const filePath = candidate === prevMeta?.filePath ? incomingTrackPath(ext, stamp + 1) : candidate;

  async function* readChunks(): AsyncGenerator<string> {
    for (let offset = 0; offset < file.size; offset += WRITE_CHUNK_BYTES) {
      const end = Math.min(file.size, offset + WRITE_CHUNK_BYTES);
      yield await blobToBase64(file.slice(offset, end));
    }
  }

  return persistReferenceTrackFile({
    fs: capacitorFs,
    metaPath: REF_META_PATH,
    targetPath: filePath,
    previousPath: prevMeta?.filePath ?? null,
    chunks: readChunks,
    metaJson: (committedPath) =>
      JSON.stringify({
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        filePath: committedPath,
        sizeBytes: file.size,
        savedAt: Date.now(),
        loopWindows,
      } satisfies PersistedReferenceTrackMeta),
  });
}

/**
 * Updates only the saved Smart Loop windows for the currently persisted reference track.
 */
export async function updatePersistedReferenceLoopWindows(
  trackName: string,
  loopWindows: SmartLoopWindows | null,
): Promise<void> {
  if (!isNativePlatform()) return;
  return mutateTrack(async () => {
    if (!canUpdateLoops) return;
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
  }).catch(() => { /* Loop metadata is best effort. */ });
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
 * Uses zero-Base64 streaming via `Filesystem.getUri()` + `Capacitor.convertFileSrc()` first,
 * falling back to `Filesystem.readFile()` only if local URI fetch is unavailable.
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

    let blob: Blob | null = null;
    try {
      const uriResult = await Filesystem.getUri({
        path: meta.filePath,
        directory: Directory.Data,
      });
      if (uriResult?.uri) {
        const convertedUrl = Capacitor.convertFileSrc(uriResult.uri);
        const response = await fetch(convertedUrl);
        if (response.ok) {
          blob = await response.blob();
        }
      }
    } catch {
      blob = null;
    }

    if (!blob || blob.size === 0) {
      const audioRes = await Filesystem.readFile({
        path: meta.filePath,
        directory: Directory.Data,
      });
      if (typeof audioRes.data !== 'string' || audioRes.data.length === 0) {
        return null;
      }
      const dataUrl = `data:${meta.mimeType};base64,${audioRes.data}`;
      blob = await fetch(dataUrl).then((r) => r.blob());
    }

    if (!blob) return null;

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
  return mutateTrack(async () => {
    canUpdateLoops = false;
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
  });
}
