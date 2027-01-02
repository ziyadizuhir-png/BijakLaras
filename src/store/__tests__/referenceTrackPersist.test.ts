import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BijakLarasAudioEngine } from '../../audio/audioEngine.ts';
import { getDefaultDatabase } from '../../db/index.ts';
import { DEFAULT_LAYER_A } from '../../dsp/index.ts';
import { I18nProvider } from '../../i18n/index.tsx';
import * as native from '../../native/index.ts';
import { AppStoreProvider, useAppStore } from '../appStore.tsx';

/**
 * Patch 9.6 regression. `loadAudioFile` starts `persistReferenceTrack(file, null)` and only
 * attached a rejection handler on the branch that had a decoded audio buffer. The early
 * returns — the stale-sequence guard and the no-buffer branch — left that promise with no
 * handler, so a failing native write escaped as an unhandled rejection with no user-facing
 * signal at all. The fix attaches `.catch` immediately, so every exit path reports the
 * storage failure. This test drives the no-buffer path — the one missing the handler — and
 * asserts the failure reaches the UI state.
 */
async function mountStore() {
  const doc = { nodeType: 9, addEventListener() {} };
  const container = {
    nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {},
  };
  vi.stubGlobal('window', {
    document: doc, HTMLIFrameElement: class {}, addEventListener() {},
    removeEventListener() {}, setTimeout, clearTimeout,
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const db = getDefaultDatabase();
  await db.iems.clear();
  await db.iems.put({
    id: 'reject-iem', name: 'Rejection fixture', notes: '', rigType: 'OTHER',
    rawFR: {
      rigType: 'OTHER', ppo: 48, normalizedAtHz: 1000,
      freqs: Array.from({ length: 49 }, (_, i) => 1000 * 2 ** (i / 48)), spl: Array(49).fill(0),
      minMeasuredHz: 1000, maxMeasuredHz: 2000, extrapolatedLow: false, extrapolatedHigh: false,
    },
    layer0Filters: [], draftLayerA: DEFAULT_LAYER_A, draftLayerB: [],
    tunedAtLayerA: null, listeningTrimDb: -12, targetId: null, targetChecksum: null,
    createdAt: 0, updatedAt: 0,
  });
  let store!: ReturnType<typeof useAppStore>;
  function Probe() { store = useAppStore(); return null; }
  const root = createRoot(container as unknown as HTMLElement);
  cleanup = async () => { await act(() => root.unmount()); };
  await act(() => root.render(createElement(I18nProvider, {
    children: createElement(AppStoreProvider, { children: createElement(Probe) }),
  })));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(store.state.activeIem.id).toBe('reject-iem');
  });
  return { store: () => store };
}

let cleanup: (() => PromiseLike<void>) | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

it.each([false, true])('reports a reference-track write failure (decoded buffer: %s)', async (hasBuffer) => {
  const { store } = await mountStore();
  const s = store();
  // WebAudio is unavailable in this environment, so drive the store path directly:
  // a successful load plus no decoded buffer selects the no-buffer branch.
  vi.spyOn(BijakLarasAudioEngine.prototype, 'loadAudioFile').mockResolvedValue({
    name: 'track.wav', durationSec: 12, sampleRate: 48000, channels: 2,
  } as never);
  vi.spyOn(BijakLarasAudioEngine.prototype, 'getAudioBuffer').mockReturnValue(hasBuffer ? {
    numberOfChannels: 1, sampleRate: 8000,
    getChannelData: () => new Float32Array(8000),
  } as unknown as AudioBuffer : null);
  const prepare = vi.spyOn(BijakLarasAudioEngine.prototype, 'prepareSpectra').mockImplementation(() => {});
  const updateWindows = vi.spyOn(native, 'updatePersistedReferenceLoopWindows');
  vi.spyOn(BijakLarasAudioEngine.prototype, 'getStatus').mockReturnValue({
    sampleRate: 48000, contextState: 'running', isPlaying: false,
  } as never);
  const persist = vi.spyOn(native, 'persistReferenceTrack')
    .mockRejectedValueOnce(new Error('Disk full'));

  const file = new File([new Uint8Array([0, 1, 2, 3])], 'track.wav', { type: 'audio/wav' });
  await act(async () => { await s.loadAudioFile(file); });
  await act(async () => {});

  expect(persist).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledTimes(hasBuffer ? 1 : 0);
  expect(updateWindows).not.toHaveBeenCalled();
  // Before the fix this stayed null: the rejection was never handled on this branch.
  // Read through store() each time: the probe capture is replaced on every render.
  await vi.waitFor(() => {
    expect(store().state.errorMessage).toContain('Disk full');
  });
});

it('ignores delayed analysis metadata after importing a second file with the same name', async () => {
  const { store } = await mountStore();
  const engine = BijakLarasAudioEngine.prototype;
  vi.spyOn(engine, 'loadAudioFile').mockResolvedValue({
    name: 'same.wav', durationSec: 12, sampleRate: 48000, channels: 2,
  } as never);
  vi.spyOn(engine, 'getAudioBuffer').mockReturnValue({
    numberOfChannels: 1, sampleRate: 8000, getChannelData: () => new Float32Array(8000),
  } as unknown as AudioBuffer);
  vi.spyOn(engine, 'prepareSpectra').mockImplementation(() => {});
  const update = vi.spyOn(native, 'updatePersistedReferenceLoopWindows').mockResolvedValue();
  let finish!: (ok: boolean) => void;
  const pending = new Promise<boolean>(resolve => { finish = resolve; });
  vi.spyOn(native, 'persistReferenceTrack').mockReturnValueOnce(pending).mockResolvedValueOnce(true);
  await act(async () => store().loadAudioFile(new File(['one'], 'same.wav')));
  await act(async () => store().loadAudioFile(new File(['two'], 'same.wav')));
  expect(update).toHaveBeenCalledOnce();
  await act(async () => { finish(true); });
  expect(update).toHaveBeenCalledOnce();
});
