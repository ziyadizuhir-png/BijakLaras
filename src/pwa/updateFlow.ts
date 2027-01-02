/**
 * Gate for activating a new service worker.
 *
 * Activation triggers `skipWaiting()` and a reload, which tears down the page
 * without giving IndexedDB another chance to settle. A rejected flush therefore
 * must *not* proceed: the user would lose the draft or trim they just edited and
 * the storage banner would scroll away with the reload before they read it.
 */
export interface ServiceWorkerUpdateDeps {
  /** Persists every queued draft/trim write; rejects if anything could not be stored. */
  flush: () => Promise<void>;
  /** Activates the waiting worker and reloads the page. */
  skipWaiting: () => Promise<void>;
  /** Surfaces the blocked update to the user. */
  notifyBlocked: () => void;
}

export type ServiceWorkerUpdateOutcome = 'activated' | 'blocked';

export async function runServiceWorkerUpdate(
  deps: ServiceWorkerUpdateDeps,
): Promise<ServiceWorkerUpdateOutcome> {
  try {
    await deps.flush();
  } catch {
    deps.notifyBlocked();
    return 'blocked';
  }
  await deps.skipWaiting();
  return 'activated';
}
