import { afterEach, expect, it, vi } from 'vitest';
import { MediaSessionBridge } from '../mediaSession.ts';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
}));

afterEach(() => vi.unstubAllGlobals());

function setup(currentPosition?: () => number) {
  const anchor = {
    currentTime: 0, paused: true, ended: false, loop: false, src: '', preload: '',
    addEventListener: vi.fn(), removeEventListener: vi.fn(), removeAttribute: vi.fn(),
    load: vi.fn(), play: vi.fn(async () => {}), pause: vi.fn(),
  };
  const audio = vi.fn(function () { return anchor; });
  vi.stubGlobal('Audio', audio);
  const handlers = new Map<string, MediaSessionActionHandler | null>();
  vi.stubGlobal('navigator', { mediaSession: {
    setActionHandler: (action: string, handler: MediaSessionActionHandler | null) => handlers.set(action, handler),
    setPositionState: vi.fn(),
  } });
  const seekTo = vi.fn();
  const bridge = new MediaSessionBridge({ play: vi.fn(), pause: vi.fn(), seekTo, currentPosition });
  bridge.setPosition({ duration: 120, position: 35 });
  bridge.playing();
  expect(audio).toHaveBeenCalledTimes(1); // actual browser anchor path exercised
  expect(anchor.loop).toBe(true);
  const seek = (action: 'seekbackward' | 'seekforward', seekOffset?: number) => {
    handlers.get(action)!({ action, seekOffset });
  };
  return { anchor, seekTo, seek, bridge };
}

it('uses live engine position instead of the existing drifting silent anchor for both seek directions', () => {
  let live = 60;
  const currentPosition = vi.fn(() => live);
  const { anchor, seekTo, seek, bridge } = setup(currentPosition);
  anchor.currentTime = 17;
  seek('seekbackward', 8);
  expect(seekTo).toHaveBeenLastCalledWith(52);
  seek('seekforward', 7);
  expect(seekTo).toHaveBeenLastCalledWith(67);

  live = 2;
  seek('seekbackward', 10);
  expect(seekTo).toHaveBeenLastCalledWith(0);
  live = 117;
  seek('seekforward', 10);
  expect(seekTo).toHaveBeenLastCalledWith(120);
  live = 0;
  seek('seekforward');
  expect(seekTo).toHaveBeenLastCalledWith(10); // zero is a valid live position
  expect(currentPosition).toHaveBeenCalledTimes(5);
  bridge.dispose();
});

it('falls back to the existing anchor if no live position handler is available', () => {
  const { anchor, seekTo, seek, bridge } = setup();
  anchor.currentTime = 70;
  seek('seekbackward');
  expect(seekTo).toHaveBeenLastCalledWith(60);
  seek('seekforward');
  expect(seekTo).toHaveBeenLastCalledWith(80);
  bridge.dispose();
});
