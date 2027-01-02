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
  let engineInstance!: BijakLarasAudioEngine;
  const captureEngine = (instance: BijakLarasAudioEngine) => { engineInstance = instance; };
  vi.spyOn(BijakLarasAudioEngine.prototype, 'loadAudioFile').mockImplementation(async function (this: BijakLarasAudioEngine, file) {
    captureEngine(this);
    return { name: file.name, durationSec: 2, sampleRate: 48000, trimDb: 0, peakDb: -6 };
  });
  await act(() => store.loadAudioFile(new File([], 'first.wav')));
  expect(store.state.track?.name).toBe('first.wav');
  return Object.assign(() => store, { engine: () => engineInstance });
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

it('cancels a pending externalPlayRequest when the user taps togglePlayPause', async () => {
  const store = await mountStore();
  const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
  const resolve = heldGrant(2);
  await act(() => { store.engine().externalPlayRequest?.(); });
  expect(native.requestNativeAudioFocus).toHaveBeenCalledTimes(1);
  // Second tap must cancel the pending external Play request, not queue another Play.
  await act(() => store().togglePlayPause());
  expect(native.requestNativeAudioFocus).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(true); await Promise.resolve(); await Promise.resolve(); });
  expect(play).not.toHaveBeenCalled();
  expect(native.abandonNativeAudioFocus).toHaveBeenCalled();
});

it.each(['pause', 'denial', 'permanentLoss', 'transientLoss', 'unplug'] as const)(
  'prevents unintended playback after delayed grant or %s',
  async (reason) => {
    const store = await mountStore();
    const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
    const resolve = heldGrant();
    let pending!: Promise<void>;
    await act(() => { pending = store().togglePlayPause(); });
    const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];

    await act(async () => {
      if (reason === 'pause') {
        store().pauseMusic();
        resolve(true);
      } else if (reason === 'denial') {
        resolve(false);
      } else if (reason === 'permanentLoss') {
        guard.onAudioFocusLost?.({ requestId: 1, focusChange: -1, permanent: true });
        resolve(true);
      } else if (reason === 'transientLoss') {
        guard.onAudioFocusLost?.({ requestId: 1, focusChange: -2, permanent: false });
        resolve(true);
      } else {
        guard.onBecomingNoisy?.();
        resolve(true);
      }
      await pending;
    });

    expect(play).not.toHaveBeenCalled();
    if (reason === 'denial') {
      expect(store().state.toastMessage).toMatch(/Audio (tidak tersedia|unavailable)/i);
    }
  },
);

it('shows toast and does not start sweep or engage lock on focus denial', async () => {
  const store = await mountStore();
  const start = vi.spyOn(BijakLarasSweepGenerator.prototype, 'start').mockResolvedValue();
  const lock = vi.spyOn(BijakLarasAudioEngine.prototype, 'engageTunedSweepLock');
  vi.mocked(native.requestNativeAudioFocus).mockResolvedValueOnce(false);
  await act(() => store().startSweep());
  expect(start).not.toHaveBeenCalled();
  expect(lock).not.toHaveBeenCalled();
  expect(store().state.toastMessage).toMatch(/Audio (tidak tersedia|unavailable)/i);
});

it.each(['stopSweep', 'focusLoss', 'unplug'] as const)(
  'ignores delayed sweep grant after %s',
  async (reason) => {
    const store = await mountStore();
    const start = vi.spyOn(BijakLarasSweepGenerator.prototype, 'start').mockResolvedValue();
    const lock = vi.spyOn(BijakLarasAudioEngine.prototype, 'engageTunedSweepLock');
    const resolve = heldGrant();
    let pending!: Promise<void>;
    await act(() => { pending = store().startSweep(); });
    const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];
    await act(async () => {
      if (reason === 'stopSweep') store().stopSweep();
      else if (reason === 'focusLoss') guard.onAudioFocusLost?.({ requestId: 1, focusChange: -2, permanent: false });
      else guard.onBecomingNoisy?.();
      resolve(true);
      await pending;
    });
    expect(start).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();
  },
);

it('stops active playback once on duplicate/reordered interruptions with no auto-resume and single explicit recovery', async () => {
  const store = await mountStore();
  const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
  const pause = vi.spyOn(BijakLarasAudioEngine.prototype, 'pause');
  vi.mocked(native.requestNativeAudioFocus).mockResolvedValue(true);
  await act(() => store().togglePlayPause());
  expect(play).toHaveBeenCalledTimes(1);

  const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];
  pause.mockClear();
  await act(async () => {
    guard.onAudioFocusLost?.({ requestId: 1, focusChange: -1, permanent: true });
    guard.onAudioFocusLost?.({ requestId: 1, focusChange: -1, permanent: true });
    guard.onBecomingNoisy?.();
  });
  expect(store().state.isPlaying).toBe(false);
  expect(play).toHaveBeenCalledTimes(1);

  await act(() => store().togglePlayPause());
  expect(play).toHaveBeenCalledTimes(2);
});

it('stops active sweep on duplicate interruptions with no auto-resume and single explicit recovery', async () => {
  const store = await mountStore();
  const start = vi.spyOn(BijakLarasSweepGenerator.prototype, 'start').mockResolvedValue();
  const stop = vi.spyOn(BijakLarasSweepGenerator.prototype, 'stop');
  vi.mocked(native.requestNativeAudioFocus).mockResolvedValue(true);
  await act(() => store().startSweep());
  expect(start).toHaveBeenCalledTimes(1);

  const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];
  stop.mockClear();
  await act(async () => {
    guard.onAudioFocusLost?.({ requestId: 1, focusChange: -2, permanent: false });
    guard.onBecomingNoisy?.();
  });
  expect(stop).toHaveBeenCalled();
  expect(start).toHaveBeenCalledTimes(1);

  await act(() => store().startSweep());
  expect(start).toHaveBeenCalledTimes(2);
});
