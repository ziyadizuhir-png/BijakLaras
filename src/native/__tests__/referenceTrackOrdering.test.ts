import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearPersistedReferenceTrack, persistReferenceTrack,
  updatePersistedReferenceLoopWindows } from '../referenceTrackStore.ts';

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('../platform.ts', () => ({ isNativePlatform: () => true }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'data' }, Encoding: { UTF8: 'utf8' },
  Filesystem: {
    readFile: async ({ path }: { path: string }) => ({ data: disk.get(path) }),
    writeFile: async ({ path, data }: { path: string; data: string }) => {
      if (data === 'FAIL') throw new Error('Full');
      disk.set(path, data);
    },
    deleteFile: async ({ path }: { path: string }) => { disk.delete(path); },
  },
}));

const file = (text: string) => new File([text], 'same.wav');
const meta = () => JSON.parse(disk.get('reference_track/meta.json')!);
let release: () => void;
let entered: Promise<void>;
beforeEach(() => {
  disk.clear();
  let signal!: () => void;
  entered = new Promise<void>(resolve => { signal = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('FileReader', class {
    result = '';
    onload!: () => void;
    async readAsDataURL(blob: Blob) {
      const data = await blob.text();
      if (data === 'SLOW') { signal(); await gate; }
      this.result = 'data:audio/wav;base64,' + data;
      this.onload();
    }
  });
});
afterEach(() => { release(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('keeps the latest same-name import even if the old read stalls', async () => {
  const slow = persistReferenceTrack(file('SLOW'));
  await entered;
  const latest = persistReferenceTrack(file('NEW'));
  await new Promise(resolve => setTimeout(resolve, 15));
  release();
  await Promise.all([slow, latest]);
  expect(disk.get(meta().filePath)).toBe('NEW');
  expect(disk.size).toBe(2);
});

it('does not resurrect a track after reset during a write', async () => {
  const slow = persistReferenceTrack(file('SLOW'));
  await entered;
  const reset = clearPersistedReferenceTrack();
  await new Promise(resolve => setTimeout(resolve, 15));
  release();
  await Promise.all([slow, reset]);
  expect(disk.size).toBe(0);
});

it('keeps old windows and audio when a same-name replacement fails', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  await persistReferenceTrack(file('OLD'), { id: 'old' } as never);
  const original = meta();
  expect(await persistReferenceTrack(file('FAIL'))).toBe(false);
  await updatePersistedReferenceLoopWindows('same.wav', null);
  expect(meta()).toEqual(original);
  expect(disk.get(original.filePath)).toBe('OLD');
});

it('uses a different destination even if the clock repeats', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  await persistReferenceTrack(file('OLD'));
  const oldPath = meta().filePath;
  await persistReferenceTrack(file('NEW'));
  expect(meta().filePath).not.toBe(oldPath);
  expect(disk.has(oldPath)).toBe(false);
});
