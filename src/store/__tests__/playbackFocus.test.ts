import { describe, expect, it, vi } from 'vitest';
import { releaseFocusWhenIdle } from '../playbackFocus.ts';

describe('releaseFocusWhenIdle', () => {
  it('releases focus when nothing is audible any more', () => {
    const abandon = vi.fn();
    expect(releaseFocusWhenIdle({ musicPlaying: false, abandon })).toBe(true);
    expect(abandon).toHaveBeenCalledTimes(1);
  });

  it('keeps focus while music is still playing', () => {
    const abandon = vi.fn();
    expect(releaseFocusWhenIdle({ musicPlaying: true, abandon })).toBe(false);
    expect(abandon).not.toHaveBeenCalled();
  });
});
