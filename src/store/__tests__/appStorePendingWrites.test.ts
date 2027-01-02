import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getDefaultDatabase } from '../../db/index.ts';
import { DEFAULT_LAYER_A } from '../../dsp/index.ts';
import { I18nProvider } from '../../i18n/index.tsx';
import { runServiceWorkerUpdate } from '../../pwa/updateFlow.ts';
import { AppStoreProvider, useAppStore } from '../appStore.tsx';

async function mountStore() {
  // The probe renders no DOM nodes; React only needs a host for its event listeners.
  const doc = { nodeType: 9, addEventListener() {} };
  const container = {
    nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {},
  };
  vi.stubGlobal('window', { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const db = getDefaultDatabase();
  const id = 'barrier-iem';
  await db.iems.clear();
  await db.iems.put({
    id, name: 'Barrier fixture', notes: '', rigType: 'OTHER',
    rawFR: {
      rigType: 'OTHER', ppo: 48, normalizedAtHz: 1000,
      freqs: Array.from({ length: 49 }, (_, i) => 1000 * 2 ** (i / 48)), spl: Array(49).fill(0),
      minMeasuredHz: 1000, maxMeasuredHz: 2000, extrapolatedLow: false, extrapolatedHigh: false,
    },
    layer0Filters: [], draftLayerA: DEFAULT_LAYER_A, draftLayerB: [], tunedAtLayerA: null,
    listeningTrimDb: -12, targetId: null, targetChecksum: null, createdAt: 0, updatedAt: 0,
  });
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
    expect(store.state.storageWarning).toBeNull();
    expect(store.state.activeIem.id).toBe(id);
  });
  return { db, id, store: () => store };
}

let cleanup: (() => PromiseLike<void>) | undefined;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  { kind: 'draft', newer: false }, { kind: 'trim', newer: false },
  { kind: 'draft', newer: true }, { kind: 'trim', newer: true },
])('blocks PWA activation on a debounced $kind failure (newer edit: $newer)', async ({ kind, newer }) => {
  const { db, id, store } = await mountStore();
  const entered = deferred<void>();
  const write = deferred<never>();
  const update = vi.spyOn(db.iems, 'update').mockImplementationOnce(() => {
    entered.resolve();
    return Dexie.Promise.resolve(write.promise);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(window, { setTimeout, clearTimeout });
  await act(() => {
    if (kind === 'draft') store().setLayerAField('bass', 2);
    else store().setMasterVolumeNorm(0.5);
  });
  await act(() => vi.advanceTimersByTimeAsync(350));
  await entered.promise;
  if (newer) {
    await act(() => {
      if (kind === 'draft') store().setLayerAField('bass', 3);
      else store().setMasterVolumeNorm(0.7);
    });
  }
  const skipWaiting = vi.fn(async () => {});
  const notifyBlocked = vi.fn();
  const attempt = runServiceWorkerUpdate({ flush: store().flushPendingWrites, skipWaiting, notifyBlocked });
  // Give an incorrectly resolved flush a chance to activate before rejecting I/O.
  await act(async () => {});
  const activatedWhileHeld = skipWaiting.mock.calls.length;
  await act(async () => write.reject(new Error('IndexedDB write failed')));
  expect(await attempt).toBe('blocked');
  expect(activatedWhileHeld).toBe(0);
  expect(skipWaiting).not.toHaveBeenCalled();
  expect(notifyBlocked).toHaveBeenCalledOnce();
  expect(store().state.errorMessage).toContain('IndexedDB write failed');

  await act(async () => {
    expect(await runServiceWorkerUpdate({ flush: store().flushPendingWrites, skipWaiting, notifyBlocked })).toBe('activated');
  });
  expect(update).toHaveBeenCalledTimes(2);
  const persisted = await db.iems.get(id);
  if (kind === 'draft') expect(persisted?.draftLayerA.bass).toBe(newer ? 3 : 2);
  else expect(persisted?.listeningTrimDb).toBe(store().state.activeIem.listeningTrimDb);
  expect(skipWaiting).toHaveBeenCalledOnce();
});

it.each(['draft', 'trim'] as const)('automatically retries the latest %s after a transient failure', async (kind) => {
  const { db, id, store } = await mountStore();
  const update = vi.spyOn(db.iems, 'update').mockImplementationOnce(() =>
    Dexie.Promise.reject(new Error('Temporary storage failure')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(window, { setTimeout, clearTimeout });
  await act(() => {
    if (kind === 'draft') store().setLayerAField('bass', 2);
    else store().setMasterVolumeNorm(0.5);
  });
  await act(async () => {
    await expect(store().flushPendingWrites()).rejects.toThrow('Temporary storage failure');
  });
  expect(store().state.errorMessage).toContain('Temporary storage failure');
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await vi.waitFor(async () => {
    await act(async () => {
      const record = await db.iems.get(id);
      if (kind === 'draft') expect(record?.draftLayerA.bass).toBe(2);
      else expect(record?.listeningTrimDb).toBe(store().state.activeIem.listeningTrimDb);
    });
    expect(store().state.errorMessage).toBeNull();
  });
  expect(update).toHaveBeenCalledTimes(2);
});

it('bounds automatic retries and retains edits for an explicit flush after recovery', async () => {
  const { db, id, store } = await mountStore();
  const originalUpdate = db.iems.update.bind(db.iems);
  const update = vi.spyOn(db.iems, 'update').mockImplementation(() =>
    Dexie.Promise.reject(new Error('Storage unavailable')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(window, { setTimeout, clearTimeout });
  await act(() => store().setLayerAField('bass', 3));
  await act(async () => {
    await expect(store().flushPendingWrites()).rejects.toThrow('Storage unavailable');
  });
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(update).toHaveBeenCalledTimes(3);
  expect(store().state.errorMessage).toContain('Storage unavailable');
  expect((await db.iems.get(id))?.draftLayerA.bass).toBe(0);
  update.mockImplementation(originalUpdate);
  await act(async () => store().flushPendingWrites());
  expect((await db.iems.get(id))?.draftLayerA.bass).toBe(3);
  expect(store().state.errorMessage).toBeNull();
});

it.each(['draft', 'trim'] as const)('does not acknowledge a missing IEM as a saved %s', async (kind) => {
  const { db, id, store } = await mountStore();
  const record = (await db.iems.get(id))!;
  await act(() => {
    if (kind === 'draft') store().setLayerAField('bass', 2);
    else store().setMasterVolumeNorm(0.5);
  });
  await db.iems.delete(id);
  const skipWaiting = vi.fn(async () => {});
  await act(async () => {
    expect(await runServiceWorkerUpdate({ flush: store().flushPendingWrites, skipWaiting, notifyBlocked: vi.fn() })).toBe('blocked');
  });
  expect(skipWaiting).not.toHaveBeenCalled();
  expect(await db.iems.get(id)).toBeUndefined();
  // Simulate storage recovery; never recreate a deleted profile from a partial patch.
  await db.iems.put(record);
  await act(async () => store().flushPendingWrites());
  const recovered = await db.iems.get(id);
  if (kind === 'draft') expect(recovered?.draftLayerA.bass).toBe(2);
  else expect(recovered?.listeningTrimDb).toBe(store().state.activeIem.listeningTrimDb);
});

it('retries only the failed part of a batch without replaying the saved trim', async () => {
  const { db, id, store } = await mountStore();
  const update = vi.spyOn(db.iems, 'update').mockImplementationOnce(() =>
    Dexie.Promise.reject(new Error('Draft unavailable')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(window, { setTimeout, clearTimeout });
  const before = (await db.iems.get(id))!;
  await act(() => {
    store().setLayerAField('bass', 2);
    store().setMasterVolumeNorm(0.5);
  });
  await act(async () => {
    await expect(store().flushPendingWrites()).rejects.toThrow('Draft unavailable');
  });
  expect(update).toHaveBeenCalledTimes(2);
  const partial = await db.iems.get(id);
  expect(partial?.draftLayerA).toEqual(before.draftLayerA);
  expect(partial?.listeningTrimDb).toBe(store().state.activeIem.listeningTrimDb);
  // A newer draft replaces the failed snapshot and the successful trim is not replayed.
  await act(() => store().setLayerAField('bass', 4));
  await act(async () => store().flushPendingWrites());
  expect(update).toHaveBeenCalledTimes(3);
  expect((await db.iems.get(id))?.draftLayerA.bass).toBe(4);
  expect((await db.iems.get(id))?.listeningTrimDb).toBe(partial?.listeningTrimDb);
});
