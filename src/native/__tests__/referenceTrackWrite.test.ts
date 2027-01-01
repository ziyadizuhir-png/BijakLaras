import { describe, expect, it } from 'vitest';
import {
  incomingTrackPath,
  persistReferenceTrackFile,
  referenceMetaPath,
  type ReferenceTrackFs,
} from '../referenceTrackWrite.ts';

interface FakeFs extends ReferenceTrackFs {
  files: Map<string, string>;
  writes: string[];
}

function createFakeFs(initial: Record<string, string> = {}): FakeFs {
  const files = new Map<string, string>(Object.entries(initial));
  const writes: string[] = [];
  let tick = 0;
  return {
    files,
    writes,
    now: () => ++tick,
    async writeUtf8(path, data) {
      files.set(path, data);
      writes.push(`w:${path}`);
    },
    async readUtf8(path) {
      return files.get(path) ?? null;
    },
    async writeChunk(path, data) {
      files.set(path, data);
      writes.push(`c:${path}`);
    },
    async append(path, data) {
      if (!files.has(path)) throw new Error(`missing ${path}`);
      files.set(path, `${files.get(path)}${data}`);
      writes.push(`a:${path}`);
    },
    async deleteFile(path) {
      writes.push(`d:${path}`);
      files.delete(path);
    },
  };
}

async function* chunksOf(...parts: string[]): AsyncGenerator<string> {
  for (const part of parts) yield part;
}

const metaJson = (filePath: string) => JSON.stringify({ name: 'track.flac', filePath });

describe('persistReferenceTrackFile', () => {
  it('writes chunks, then metadata, then removes the previous copy', async () => {
    const fs = createFakeFs({ 'reference_track/active_track.mp3': 'old' });
    const ok = await persistReferenceTrackFile({
      fs,
      metaPath: referenceMetaPath(),
      targetPath: incomingTrackPath('flac', fs.now()),
      metaJson,
      previousPath: 'reference_track/active_track.mp3',
      chunks: () => chunksOf('AAA', 'BBB'),
    });
    expect(ok).toBe(true);
    expect(fs.writes).toEqual([
      'c:reference_track/incoming_1.flac',
      'a:reference_track/incoming_1.flac',
      'w:reference_track/meta.json',
      'd:reference_track/active_track.mp3',
    ]);
    expect(fs.files.has('reference_track/active_track.mp3')).toBe(false);
  });

  it('keeps the previous track when the append fails midway', async () => {
    const fs = createFakeFs({ 'reference_track/active_track.mp3': 'old' });
    let calls = 0;
    const failing: ReferenceTrackFs = {
      ...fs,
      async append(path, data) {
        if (++calls === 2) throw new Error('ENOSPC');
        await fs.append(path, data);
      },
    };
    const ok = await persistReferenceTrackFile({
      fs: failing,
      metaPath: referenceMetaPath(),
      targetPath: incomingTrackPath('flac', 7),
      metaJson,
      previousPath: 'reference_track/active_track.mp3',
      chunks: () => chunksOf('AAA', 'BBB', 'CCC'),
    });
    expect(ok).toBe(false);
    expect(fs.files.get('reference_track/active_track.mp3')).toBe('old');
    expect(fs.files.has('reference_track/incoming_7.flac')).toBe(false);
    expect(fs.files.has(referenceMetaPath())).toBe(false);
  });

  it('does not delete the old file before the metadata commit succeeds', async () => {
    const fs = createFakeFs({ 'reference_track/active_track.mp3': 'old' });
    const failing: ReferenceTrackFs = {
      ...fs,
      async writeUtf8() {
        throw new Error('EACCES');
      },
    };
    const ok = await persistReferenceTrackFile({
      fs: failing,
      metaPath: referenceMetaPath(),
      targetPath: referenceTrackPathOverride(),
      metaJson,
      previousPath: 'reference_track/active_track.mp3',
      chunks: () => chunksOf('AAA'),
    });
    expect(ok).toBe(false);
    expect(fs.writes.some((w) => w.startsWith('d:reference_track/active_track'))).toBe(false);
    expect(fs.files.get('reference_track/active_track.mp3')).toBe('old');
  });

  it('reports failure when the file produced no chunks', async () => {
    const fs = createFakeFs();
    const ok = await persistReferenceTrackFile({
      fs,
      metaPath: referenceMetaPath(),
      targetPath: incomingTrackPath('wav', 1),
      metaJson,
      previousPath: null,
      chunks: () => chunksOf(),
    });
    expect(ok).toBe(false);
    expect(fs.files.size).toBe(0);
  });
});

function referenceTrackPathOverride(): string {
  return incomingTrackPath('flac', 99);
}
