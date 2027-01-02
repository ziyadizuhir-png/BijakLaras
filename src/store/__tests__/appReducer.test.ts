import { expect, it } from 'vitest';
import { initialState } from '../appState.ts';
import { reducer } from '../appReducer.ts';

it('changes listening trim without touching tuning layers, reference or export constraints', () => {
  const result = reducer(initialState, { type: 'SET_MASTER_VOLUME_NORM', norm01: 0.5 });

  expect(result.masterVolumeNorm).toBe(0.5);
  expect(result.activeIem.listeningTrimDb).not.toBe(initialState.activeIem.listeningTrimDb);
  expect(result.layer0Filters).toBe(initialState.layer0Filters);
  expect(result.layerA).toBe(initialState.layerA);
  expect(result.layerB).toBe(initialState.layerB);
  expect(result.targetRegistry).toBe(initialState.targetRegistry);
  expect(result.exportConstraints).toBe(initialState.exportConstraints);
  expect(result.tunedAtLayerA).toBe(initialState.tunedAtLayerA);
});

it('restores the original sweep routing even after the lock is engaged twice', () => {
  const before = { ...initialState, activeSheet: 'peakDip' as const, preview10Band: false, layerBBypassed: true };
  const locked = reducer(before, { type: 'ENGAGE_SWEEP_LOCK' });
  const twice = reducer(locked, { type: 'ENGAGE_SWEEP_LOCK' });
  const restored = reducer(twice, { type: 'RELEASE_SWEEP_LOCK' });

  expect(locked.preview10Band).toBe(true);
  expect(locked.layerBBypassed).toBe(false);
  expect(twice.sweepLockRestore).toBe(locked.sweepLockRestore);
  expect(restored.preview10Band).toBe(before.preview10Band);
  expect(restored.layerBBypassed).toBe(before.layerBBypassed);
  expect(restored.sweepLockRestore).toBeNull();
});

it('does not clear a newer error when a stale write completes', () => {
  const state = reducer(initialState, { type: 'SET_ERROR', message: 'new error' });
  expect(reducer(state, { type: 'CLEAR_ERROR_IF_MATCH', message: 'old error' })).toBe(state);
  expect(reducer(state, { type: 'CLEAR_ERROR_IF_MATCH', message: 'new error' }).errorMessage).toBeNull();
});
