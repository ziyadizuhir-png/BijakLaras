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

it('shares one native call across 3 overlapping requests', async () => {
  let resolve!: (v: { granted: boolean }) => void;
  mock.requestAudioFocus.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const pending = Promise.all([
    requestNativeAudioFocus(),
    requestNativeAudioFocus(),
    requestNativeAudioFocus(),
  ]);
  expect(mock.requestAudioFocus).toHaveBeenCalledTimes(1);
  resolve({ granted: true });
  expect(await pending).toEqual([true, true, true]);
});

it('ignores a late grant from req 1 when req 2 is already active without abandoning req 2', async () => {
  let resolve1!: (v: { granted: boolean }) => void;
  let resolve2!: (v: { granted: boolean }) => void;
  mock.requestAudioFocus
    .mockReturnValueOnce(new Promise((done) => { resolve1 = done; }))
    .mockReturnValueOnce(new Promise((done) => { resolve2 = done; }));

  const req1 = requestNativeAudioFocus();
  await abandonNativeAudioFocus();
  expect(mock.abandonAudioFocus).toHaveBeenCalledTimes(1);

  const req2 = requestNativeAudioFocus();
  resolve2({ granted: true });
  expect(await req2).toBe(true);

  resolve1({ granted: true });
  expect(await req1).toBe(false);
  // Must NOT call abandonAudioFocus again while req 2 owns active focus.
  expect(mock.abandonAudioFocus).toHaveBeenCalledTimes(1);
  expect(await requestNativeAudioFocus()).toBe(true);
  expect(mock.requestAudioFocus).toHaveBeenCalledTimes(2);
});

it('releases an orphaned native grant when a late granted=true arrives with no newer request', async () => {
  let resolve1!: (v: { granted: boolean }) => void;
  mock.requestAudioFocus.mockReturnValueOnce(new Promise((done) => { resolve1 = done; }));
  mock.abandonAudioFocus.mockResolvedValue(undefined);

  const req1 = requestNativeAudioFocus();
  await abandonNativeAudioFocus();
  expect(mock.abandonAudioFocus).toHaveBeenCalledTimes(1);

  resolve1({ granted: true });
  expect(await req1).toBe(false);
  // Late grant arrived while active === null, so native focus must be abandoned again.
  expect(mock.abandonAudioFocus).toHaveBeenCalledTimes(2);
});

it('clears active on denial and issues a fresh incremented requestId on the next request', async () => {
  mock.requestAudioFocus
    .mockResolvedValueOnce({ granted: false })
    .mockResolvedValueOnce({ granted: true });

  expect(await requestNativeAudioFocus()).toBe(false);
  expect(await requestNativeAudioFocus()).toBe(true);
  expect(mock.requestAudioFocus).toHaveBeenCalledTimes(2);
  const id1 = mock.requestAudioFocus.mock.calls[0]![0].requestId as number;
  const id2 = mock.requestAudioFocus.mock.calls[1]![0].requestId as number;
  expect(id2).toBeGreaterThan(id1);
});

it('handles unplug followed by stale/reordered audioFocusLost without double interruption', async () => {
  const onAudioFocusLost = vi.fn();
  const onBecomingNoisy = vi.fn();
  const dispose = subscribeNativeAudioGuard({ onAudioFocusLost, onBecomingNoisy, onRouteChanged: vi.fn() });
  try {
    const callback = (name: string) => mock.addListener.mock.calls.find(([event]) => event === name)![1];
    mock.requestAudioFocus.mockResolvedValue({ granted: true });
    await requestNativeAudioFocus();
    const id1 = mock.requestAudioFocus.mock.calls[0]![0].requestId as number;
    await abandonNativeAudioFocus();
    await requestNativeAudioFocus();
    const id2 = mock.requestAudioFocus.mock.calls[1]![0].requestId as number;

    callback('audioBecomingNoisy')({ reason: 'unplug' });
    callback('audioFocusLost')({ requestId: id1, focusChange: -1, permanent: true });
    callback('audioFocusLost')({ requestId: id2, focusChange: -2, permanent: false });
    callback('audioFocusLost')({ requestId: id2, focusChange: -2, permanent: false });

    expect(onBecomingNoisy).toHaveBeenCalledTimes(1);
    expect(onAudioFocusLost).toHaveBeenCalledTimes(1);
    expect(onAudioFocusLost).toHaveBeenCalledWith({ requestId: id2, focusChange: -2, permanent: false });
  } finally {
    dispose();
  }
});
