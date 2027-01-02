import { afterEach, expect, it, vi } from 'vitest';
import { MediaSessionBridge } from '../../audio/mediaSession.ts';
import { abandonNativeAudioFocus, requestNativeAudioFocus, subscribeNativeAudioGuard } from '../audioGuard.ts';

const mock = vi.hoisted(() => ({
  requestAudioFocus: vi.fn(),
  abandonAudioFocus: vi.fn(),
  getAudioRoute: vi.fn(),
  addListener: vi.fn(async (_name: string, _fn: (event: unknown) => void) => ({ remove: vi.fn() })),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => mock,
}));
vi.mock('../platform.ts', () => ({
  isNativePlatform: () => true, getNativePlatformName: () => 'android',
}));

afterEach(async () => {
  await abandonNativeAudioFocus();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('does not start a silent second player on Android, and seeks from live audio time', () => {
  const audio = vi.fn();
  const seekTo = vi.fn();
  const handlers: Record<string, MediaSessionActionHandler> = {};
  vi.stubGlobal('Audio', audio);
  vi.stubGlobal('navigator', { mediaSession: {
    setActionHandler: (name: string, handler: MediaSessionActionHandler) => { handlers[name] = handler; },
  } });
  const session = new MediaSessionBridge({ play: vi.fn(), pause: vi.fn(), seekTo, currentPosition: () => 42 });
  session.setPosition({ duration: 250, position: 0 });
  session.playing();
  handlers.seekforward!({ action: 'seekforward', seekOffset: 10 });
  expect(seekTo).toHaveBeenCalledWith(52);
  expect(audio).not.toHaveBeenCalled();
  session.dispose();
});

it('shares one focus grant until release, even across overlapping play requests', async () => {
  mock.requestAudioFocus.mockResolvedValue({ granted: true });
  expect(await Promise.all([requestNativeAudioFocus(), requestNativeAudioFocus()])).toEqual([true, true]);
  expect(await requestNativeAudioFocus()).toBe(true);
  expect(mock.requestAudioFocus).toHaveBeenCalledTimes(1);
});

it('rejects late grants, denials and plugin errors without caching them', async () => {
  mock.requestAudioFocus.mockResolvedValueOnce({ granted: true })
    .mockResolvedValueOnce({ granted: false }).mockRejectedValueOnce(new Error('bridge unavailable'))
    .mockResolvedValueOnce({ granted: true });
  const pending = requestNativeAudioFocus();
  await abandonNativeAudioFocus();
  expect(await pending).toBe(false);
  expect(await requestNativeAudioFocus()).toBe(false);
  expect(await requestNativeAudioFocus()).toBe(false);
  expect(await requestNativeAudioFocus()).toBe(true);
});

const routeTypes = ['wired', 'usb', 'bluetooth', 'speaker', 'unknown'] as const;

it.each(routeTypes)('keeps a live %s route ahead of a delayed initial response', async (routeType) => {
  const route = { route: routeType, label: routeType, isSpeaker: routeType === 'speaker', isBluetooth: routeType === 'bluetooth' };
  const initial = { route: 'wired', label: 'Old headphones', isSpeaker: false, isBluetooth: false };
  let resolveInitial!: (value: typeof initial) => void;
  const pending = new Promise<typeof initial>((resolve) => { resolveInitial = resolve; });
  mock.getAudioRoute.mockReturnValueOnce(pending);
  const onRouteChanged = vi.fn();
  const onBecomingNoisy = vi.fn();
  const onAudioFocusLost = vi.fn();
  const dispose = subscribeNativeAudioGuard({ onRouteChanged, onBecomingNoisy, onAudioFocusLost });
  try {
    mock.addListener.mock.calls.find(([event]) => event === 'audioRouteChanged')![1](route);
    resolveInitial(initial);
    await pending;
    await Promise.resolve();
    expect(onRouteChanged).toHaveBeenCalledExactlyOnceWith(route);
    expect(onBecomingNoisy).not.toHaveBeenCalled();
    expect(onAudioFocusLost).not.toHaveBeenCalled();
    expect(mock.requestAudioFocus).not.toHaveBeenCalled();
    expect(mock.abandonAudioFocus).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it.each(routeTypes)('publishes the initial %s route when no live callback arrives', async (routeType) => {
  const route = { route: routeType, label: routeType, isSpeaker: routeType === 'speaker', isBluetooth: routeType === 'bluetooth' };
  const pending = Promise.resolve(route);
  mock.getAudioRoute.mockReturnValueOnce(pending);
  const onRouteChanged = vi.fn();
  const dispose = subscribeNativeAudioGuard({ onRouteChanged, onBecomingNoisy: vi.fn(), onAudioFocusLost: vi.fn() });
  try {
    await pending;
    await Promise.resolve();
    expect(onRouteChanged).toHaveBeenCalledExactlyOnceWith(route);
  } finally {
    dispose();
  }
});

it('leaves the current focus grant intact on a route-only callback', async () => {
  mock.getAudioRoute.mockResolvedValue(null);
  mock.requestAudioFocus.mockResolvedValue({ granted: true });
  const onBecomingNoisy = vi.fn();
  const onAudioFocusLost = vi.fn();
  const onRouteChanged = vi.fn();
  const dispose = subscribeNativeAudioGuard({ onBecomingNoisy, onAudioFocusLost, onRouteChanged });
  try {
    expect(await requestNativeAudioFocus()).toBe(true);
    const route = { route: 'speaker', label: 'Speaker', isSpeaker: true, isBluetooth: false };
    mock.addListener.mock.calls.find(([event]) => event === 'audioRouteChanged')![1](route);
    expect(onRouteChanged).toHaveBeenCalledExactlyOnceWith(route);
    expect(onBecomingNoisy).not.toHaveBeenCalled();
    expect(onAudioFocusLost).not.toHaveBeenCalled();
    expect(await requestNativeAudioFocus()).toBe(true);
    expect(mock.requestAudioFocus).toHaveBeenCalledTimes(1);
    expect(mock.abandonAudioFocus).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it.each([true, false])('ignores stale losses while handling current loss once (permanent=%s) and unplug', async (permanent) => {
  const onAudioFocusLost = vi.fn();
  const onBecomingNoisy = vi.fn();
  const dispose = subscribeNativeAudioGuard({ onAudioFocusLost, onBecomingNoisy, onRouteChanged: vi.fn() });
  const callback = (name: string) => mock.addListener.mock.calls.find(([event]) => event === name)![1];
  mock.requestAudioFocus.mockResolvedValue({ granted: true });
  await requestNativeAudioFocus();
  await abandonNativeAudioFocus();
  await requestNativeAudioFocus();
  const [old, current] = mock.requestAudioFocus.mock.calls;
  const loss = callback('audioFocusLost');
  loss(old![0]);
  expect(onAudioFocusLost).not.toHaveBeenCalled();
  const event = { ...current![0], permanent, focusChange: permanent ? -1 : -2 };
  loss(event);
  loss(event);
  expect(onAudioFocusLost).toHaveBeenCalledExactlyOnceWith(event);
  callback('audioBecomingNoisy')({});
  dispose();
  callback('audioBecomingNoisy')({});
  expect(onBecomingNoisy).toHaveBeenCalledTimes(1);
});
