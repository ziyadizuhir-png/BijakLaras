import { describe, expect, it, vi } from 'vitest';
import { runServiceWorkerUpdate } from '../updateFlow.ts';

describe('runServiceWorkerUpdate', () => {
  it('activates the new worker after a successful flush', async () => {
    const order: string[] = [];
    const outcome = await runServiceWorkerUpdate({
      flush: async () => {
        order.push('flush');
      },
      skipWaiting: async () => {
        order.push('reload');
      },
      notifyBlocked: () => order.push('blocked'),
    });
    expect(outcome).toBe('activated');
    expect(order).toEqual(['flush', 'reload']);
  });

  it('refuses to reload when the flush fails, so unsaved edits survive', async () => {
    const skipWaiting = vi.fn(async () => {});
    const notifyBlocked = vi.fn();
    const outcome = await runServiceWorkerUpdate({
      flush: async () => {
        throw new Error('QuotaExceededError');
      },
      skipWaiting,
      notifyBlocked,
    });
    expect(outcome).toBe('blocked');
    expect(skipWaiting).not.toHaveBeenCalled();
    expect(notifyBlocked).toHaveBeenCalledTimes(1);
  });
});
