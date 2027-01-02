/**
 * Drains the debounced-write queue used for IEM drafts and listening trims.
 *
 * The queue is emptied *before* the IndexedDB write is awaited so that a new
 * edit arriving during the write is never lost. The catch is that a failed
 * commit must put the drained items back — otherwise a storage error (private
 * mode, quota, eviction) silently discards the user's last edit and no later
 * flush can retry it.
 *
 * Restoration never overwrites a newer pending edit: a ref is only refilled
 * when it is still empty.
 */
export type DrainRef<T> = { current: T | null };

export async function drainPendingWrites<T extends readonly unknown[]>(
  pending: { [K in keyof T]: DrainRef<T[K]> },
  commit: (items: { [K in keyof T]: T[K] | null }) => Promise<void>,
): Promise<void> {
  const drained = (pending as readonly DrainRef<unknown>[]).map((ref) => ref.current);
  for (const ref of pending as readonly DrainRef<unknown>[]) ref.current = null;

  const restore = () => {
    (pending as readonly DrainRef<unknown>[]).forEach((ref, index) => {
      if (ref.current === null) ref.current = drained[index] ?? null;
    });
  };

  try {
    await commit(drained as { [K in keyof T]: T[K] | null });
  } catch (error) {
    restore();
    throw error;
  }
}
