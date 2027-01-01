import { describe, expect, it } from 'vitest';
import { resolvePlayTap } from '../playTap.ts';

describe('resolvePlayTap', () => {
  it('pauses when sound is actually playing', () => {
    expect(resolvePlayTap({ isPlaying: true, playPending: false })).toBe('pause');
  });

  it('starts playback from idle', () => {
    expect(resolvePlayTap({ isPlaying: false, playPending: false })).toBe('play');
  });

  it('cancels a tap that is still waiting for focus instead of starting a second source', () => {
    expect(resolvePlayTap({ isPlaying: false, playPending: true })).toBe('cancelPendingPlay');
  });

  it('treats a pending tap as pause even while the engine already reports playing', () => {
    expect(resolvePlayTap({ isPlaying: true, playPending: true })).toBe('pause');
  });
});
