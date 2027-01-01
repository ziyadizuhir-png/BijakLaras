import { describe, expect, it, vi } from 'vitest';
import { drainPendingWrites } from '../pendingWrites.ts';

const refOf = <T,>(value: T | null): { current: T | null } => ({ current: value });

describe('drainPendingWrites', () => {
  it('commits drained items and leaves the queue empty', async () => {
    const draft = refOf<string>('draft');
    const trim = refOf<number>(null);
    const commit = vi.fn(async () => {});
    await drainPendingWrites([draft, trim], commit);
    expect(commit).toHaveBeenCalledWith(['draft', null]);
    expect(draft.current).toBeNull();
    expect(trim.current).toBeNull();
  });

  it('restores the queue when the commit fails so a later flush can retry', async () => {
    const draft = refOf<string>('draft');
    const trim = refOf<number>(-24);
    await expect(
      drainPendingWrites([draft, trim], async () => {
        throw new Error('QuotaExceededError');
      }),
    ).rejects.toThrow('QuotaExceededError');
    expect(draft.current).toBe('draft');
    expect(trim.current).toBe(-24);
  });

  it('keeps a newer edit that arrived while the failed write was in flight', async () => {
    const draft = refOf<string>('old');
    await expect(
      drainPendingWrites([draft], async () => {
        draft.current = 'new';
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(draft.current).toBe('new');
  });

  it('does not treat an empty queue as a failure', async () => {
    const draft = refOf<string>(null);
    const commit = vi.fn(async () => {});
    await drainPendingWrites([draft], commit);
    expect(commit).toHaveBeenCalledWith([null]);
  });
});
