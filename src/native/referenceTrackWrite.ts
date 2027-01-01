/**
 * Reference-track persistence ordering.
 *
 * The Android store writes the imported song in ~1.5 MB chunks. Writing straight
 * to `active_track.<ext>` truncates the previous copy immediately, so a failure
 * midway (quota, kill, unplugged storage) destroys a track that still worked and
 * leaves the metadata pointing at a missing or half-written file.
 *
 * Write the new file under a unique path, commit the metadata, then delete the
 * previous copy. Any failure removes only the partial file, and the old track
 * stays readable.
 */
export interface ReferenceTrackFs {
  writeUtf8(path: string, data: string): Promise<void>;
  readUtf8(path: string): Promise<string | null>;
  /** Append already-Base64 data to an existing file. */
  append(path: string, data: string): Promise<void>;
  /** Write the first chunk, creating the file. */
  writeChunk(path: string, data: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  now(): number;
}

export function referenceTrackDir(): string {
  return 'reference_track';
}

export function referenceMetaPath(): string {
  return `${referenceTrackDir()}/meta.json`;
}

/** Absolute data path for a specific import attempt; unique per save. */
export function incomingTrackPath(ext: string, unique: number): string {
  return `${referenceTrackDir()}/incoming_${unique}.${ext}`;
}

export interface PersistReferenceTrackDeps {
  fs: ReferenceTrackFs;
  metaPath: string;
  targetPath: string;
  metaJson: (filePath: string) => string;
  /** Path recorded in the metadata before this save, if any. */
  previousPath: string | null;
  /** Yields the Base64 payload of each chunk, in order. */
  chunks: () => AsyncGenerator<string>;
}

/**
 * Returns true when the new track and its metadata are durable. On failure the
 * partial file is removed and the previous track is left untouched.
 */
export async function persistReferenceTrackFile(
  deps: PersistReferenceTrackDeps,
): Promise<boolean> {
  const { fs, metaPath, targetPath, previousPath } = deps;
  let wroteAny = false;
  try {
    let first = true;
    for await (const chunk of deps.chunks()) {
      if (first) {
        await fs.writeChunk(targetPath, chunk);
        wroteAny = true;
        first = false;
      } else {
        await fs.append(targetPath, chunk);
      }
    }
    if (!wroteAny) return false;

    await fs.writeUtf8(metaPath, deps.metaJson(targetPath));

    // Only now is the new track authoritative; the old copy is safe to drop.
    if (previousPath && previousPath !== targetPath) {
      await fs.deleteFile(previousPath).catch(() => {});
    }
    return true;
  } catch {
    if (wroteAny) {
      await fs.deleteFile(targetPath).catch(() => {});
    }
    return false;
  }
}
