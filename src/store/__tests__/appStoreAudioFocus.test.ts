import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator } from '../../audio/index.ts';
import { I18nProvider } from '../../i18n/index.tsx';
import * as native from '../../native/index.ts';
import { AppStoreProvider, useAppStore } from '../appStore.tsx';

vi.mock('../../native/index.ts', async (importOriginal) => ({
  ...await importOriginal<typeof native>(),
  requestNativeAudioFocus: vi.fn(),
  abandonNativeAudioFocus: vi.fn(async () => {}),
  subscribeNativeAudioGuard: vi.fn(() => () => {}),
}));

let cleanup: (() => PromiseLike<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function heldGrant(requests = 1) {
  let resolve!: (granted: boolean) => void;
  const result = new Promise<boolean>((done) => { resolve = done; });
  for (let i = 0; i < requests; i++) vi.mocked(native.requestNativeAudioFocus).mockReturnValueOnce(result);
  return resolve;
}

async function mountStore() {
  const doc = { nodeType: 9, addEventListener() {} };
  const container = {
    nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {},
  };
  vi.stubGlobal('window', { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout, setInterval, clearInterval });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let store!: ReturnType<typeof useAppStore>;
  function Probe() {
    store = useAppStore();
    return null;
  }
  const root = createRoot(container as unknown as HTMLElement);
  cleanup = async () => { await act(() => root.unmount()); };
  await act(() => root.render(createElement(I18nProvider, {
    children: createElement(AppStoreProvider, { children: createElement(Probe) }),
  })));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(store.state.isHydrated).toBe(true);
  });
  vi.spyOn(BijakLarasAudioEngine.prototype, 'loadAudioFile').mockImplementation(async (file) => ({
    name: file.name, durationSec: 2, sampleRate: 48000, trimDb: 0, peakDb: -6,
  }));
  await act(() => store.loadAudioFile(new File([], 'first.wav')));
  expect(store.state.track?.name).toBe('first.wav');
  return () => store;
}

it.each(['focus loss', 'unplug'] as const)('the first Play tap after %s starts a fresh request', async (reason) => {
  const store = await mountStore();
  const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
  const resolve = heldGrant();
  let pending!: Promise<void>;
  await act(() => { pending = store().togglePlayPause(); });
  expect(native.requestNativeAudioFocus).toHaveBeenCalledTimes(1);
  const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];
  await act(() => {
    if (reason === 'focus loss') guard.onAudioFocusLost?.({ requestId: 1, focusChange: -2, permanent: false });
    else guard.onBecomingNoisy?.();
  });
  await act(async () => { resolve(true); await pending; });
  expect(play).not.toHaveBeenCalled();

  vi.mocked(native.requestNativeAudioFocus).mockResolvedValueOnce(true);
  await act(() => store().togglePlayPause());
  expect(native.requestNativeAudioFocus).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenCalledOnce();
});

it('does not start the replacement track on an earlier Play grant', async () => {
  const store = await mountStore();
  const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
  const resolve = heldGrant();
  let pending!: Promise<void>;
  await act(() => { pending = store().togglePlayPause(); });
  expect(native.requestNativeAudioFocus).toHaveBeenCalledTimes(1);
  await act(() => store().loadAudioFile(new File([], 'replacement.wav')));
  expect(store().state.track?.name).toBe('replacement.wav');
  await act(async () => { resolve(true); await pending; });
  expect(play).not.toHaveBeenCalled();
});

it('does not unlock the tuned path when an overlapping sweep grant completes', async () => {
  const store = await mountStore();
  const start = vi.spyOn(BijakLarasSweepGenerator.prototype, 'start').mockResolvedValue();
  const release = vi.spyOn(BijakLarasAudioEngine.prototype, 'releaseTunedSweepLock');
  // The native bridge shares one in-flight result for overlapping requests.
  const resolve = heldGrant(2);
  let first!: Promise<void>;
  let second!: Promise<void>;
  await act(() => { first = store().startSweep(); second = store().startSweep(); });
  await act(async () => { resolve(true); await Promise.all([first, second]); });
  expect(start).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
});

it('keeps shared audio and storage callbacks stable through unrelated tuning updates', async () => {
  const dispose = vi.spyOn(BijakLarasAudioEngine.prototype, 'dispose');
  const setListener = vi.spyOn(BijakLarasAudioEngine.prototype, 'setExternalPlaybackListener');
  const store = await mountStore();
  const before = store();
  const subscriptionCount = vi.mocked(native.subscribeNativeAudioGuard).mock.calls.length;
  const listenerCount = setListener.mock.calls.length;

  await act(() => {
    store().setLayerAField('bass', 2);
    store().setMasterVolumeNorm(0.5);
  });

  expect(store().state.layerA.bass).toBe(2);
  expect(store().state.masterVolumeNorm).toBe(0.5);
  expect(store().flushPendingWrites).toBe(before.flushPendingWrites);
  expect(store().pauseMusic).toBe(before.pauseMusic);
  expect(store().stopSweep).toBe(before.stopSweep);
  expect(store().captureActivePEQ).toBe(before.captureActivePEQ);
  expect(vi.mocked(native.subscribeNativeAudioGuard)).toHaveBeenCalledTimes(subscriptionCount);
  expect(setListener).toHaveBeenCalledTimes(listenerCount);
  expect(dispose).not.toHaveBeenCalled();
});
