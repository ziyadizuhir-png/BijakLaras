import { describe, expect, it, vi } from 'vitest';
import {
  clearConsolidationCache,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  getConsolidationCacheStats,
  layerAToFilters,
} from '../../dsp/index.ts';
import { BijakLarasAudioEngine } from '../audioEngine.ts';
import { buildWorkletSlotCoeffs } from '../rbjEqWorklet.ts';

function createMockAudioBuffer(labelValue: number, durationSec: number): AudioBuffer {
  const samples = new Float32Array(2048).fill(labelValue);
  return {
    duration: durationSec,
    length: samples.length,
    numberOfChannels: 1,
    sampleRate: 48000,
    getChannelData: () => samples,
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeFile(name: string): File {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  return {
    name,
    arrayBuffer: async () => bytes.buffer.slice(0),
  } as unknown as File;
}

describe('Phase 1 Audio Engine Integrity: Decode Cancellation, Atomic Routing & Consolidation Cache', () => {
  it('starts a ranked track in its excerpt and preserves it on cancelled replacement', async () => {
    const engine = new BijakLarasAudioEngine();
    const first = createMockAudioBuffer(.1, 100);
    const decodeAudioData = vi.fn().mockResolvedValueOnce(first)
      .mockResolvedValueOnce(createMockAudioBuffer(.2, 130));
    vi.spyOn(engine, 'ensureContext').mockResolvedValue({
      sampleRate: 48000, currentTime: 0, decodeAudioData,
    } as unknown as AudioContext);
    await engine.loadAudioFile(createFakeFile('a.wav'), { startSec: 12, endSec: 24 });
    expect(engine.getCurrentTimeSec()).toBe(12);
    const cancelled = await engine.loadAudioFile(createFakeFile('b.wav'), undefined, () => false);
    expect(cancelled).toBeNull();
    expect(engine.getAudioBuffer()).toBe(first);
    expect(engine.getCurrentTimeSec()).toBe(12);
  });

  it('discards late-resolving Track A decodeAudioData when Track B finishes first', async () => {
    const engine = new BijakLarasAudioEngine();
    const deferredA = createDeferred<AudioBuffer>();
    const deferredB = createDeferred<AudioBuffer>();

    const trackADecodingStarted = createDeferred<void>();
    let decodeCall = 0;
    const mockCtx = {
      sampleRate: 48000,
      currentTime: 0,
      state: 'running',
      resume: vi.fn(async () => {}),
      decodeAudioData: vi.fn(() => {
        decodeCall++;
        if (decodeCall === 1) {
          trackADecodingStarted.resolve();
          return deferredA.promise;
        }
        return deferredB.promise;
      }),
      close: vi.fn(async () => {}),
    } as unknown as AudioContext;

    vi.spyOn(engine, 'ensureContext').mockResolvedValue(mockCtx);

    const bufA = createMockAudioBuffer(0.25, 180);
    const bufB = createMockAudioBuffer(0.5, 240);

    // Start loading Track A and wait until it is actively inside ctx.decodeAudioData()
    const loadA = engine.loadAudioFile(createFakeFile('track-a.flac'));
    await trackADecodingStarted.promise;

    // Now rapidly switch to Track B while Track A is still decoding
    const loadB = engine.loadAudioFile(createFakeFile('track-b.flac'));

    // Track B finishes decoding first
    deferredB.resolve(bufB);
    const metaB = await loadB;
    expect(metaB).not.toBeNull();
    expect(metaB?.name).toBe('track-b.flac');
    expect(engine.getAudioBuffer()).toBe(bufB);

    // Track A resolves late — MUST be discarded and MUST NOT overwrite Track B's AudioBuffer
    deferredA.resolve(bufA);
    const metaA = await loadA;
    expect(metaA).toBeNull();
    expect(engine.getAudioBuffer()).toBe(bufB);
    expect(engine.getStatus().durationSec).toBe(240);
  });

  it('performs atomic updateRouting in a single graph pass and reuses cached consolidation on mode switches', () => {
    clearConsolidationCache();
    const engine = new BijakLarasAudioEngine();
    const freqs = createLogGrid();
    const eqState = {
      layer0Filters: [{ id: 'l0-1', enabled: true, type: 'PK' as const, fc: 300, gain: -2.5, q: 1.4 }],
      layerA: { ...DEFAULT_LAYER_A, bass: 3.0, tilt: 1.0, air: 1.5 },
      layerBFilters: [createLayerBFilter('peak', 8000, 0, { id: 'p1', gain: -3.5, q: 6.0 })],
      freqs,
    };

    expect(engine.getRoutingApplyCount()).toBe(0);

    // Single atomic update for EQ state + audition + bypass + preview + consolidation mode
    engine.updateRouting({
      eqState,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      consolidationMode: 'full',
    });

    expect(engine.getRoutingApplyCount()).toBe(1);
    const statsAfterFirst = getConsolidationCacheStats();
    expect(statsAfterFirst.misses).toBe(1);

    // Toggling auditionMode / preview10Band / layerBBypassed without changing EQ state
    // MUST NOT re-run the consolidation solver (0 new misses)
    engine.updateRouting({ auditionMode: 'raw', preview10Band: false });
    engine.updateRouting({ auditionMode: 'tuned', preview10Band: true });
    engine.updateRouting({ auditionMode: 'tuned', layerBBypassed: true, preview10Band: false });

    expect(engine.getRoutingApplyCount()).toBe(4);
    expect(getConsolidationCacheStats().misses).toBe(1);
  });

  it('locks static headroom/preamp, forces live Branch A, and defers consolidation during Peak/Dip refinement', () => {
    clearConsolidationCache();
    const engine = new BijakLarasAudioEngine();
    const freqs = createLogGrid();
    const baseEq = {
      layer0Filters: [],
      layerA: { ...DEFAULT_LAYER_A, bass: 2.0 },
      layerBFilters: [createLayerBFilter('dip', 8500, 0, { id: 'd1', gain: 1.5, q: 3.0 })],
      freqs,
    };

    engine.updateRouting({
      eqState: baseEq,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: true,
      consolidationMode: 'full',
    });

    const initialPreamp = engine.getStatus().preampFullDb;
    const initialMatch = engine.getStatus().abMatchDb;
    const computesBeforeLock = engine.getConsolidationComputeCount();
    expect(engine.getStatus().activeBranch).toBe('preview10Band');

    // Lock headroom for live Peak/Dip refinement (reserves -4.0 dB for live +4 dB Isi Dip safety)
    engine.setRefinementHeadroomLock(true);
    const lockedPreamp = initialPreamp - 4.0;
    expect(engine.isRefinementHeadroomLocked()).toBe(true);
    expect(engine.getStatus().refinementHeadroomLocked).toBe(true);
    expect(engine.getStatus().activeBranch).toBe('fullEngine'); // Forced direct Branch A
    expect(engine.getStatus().preview10Band).toBe(false);
    expect(engine.getStatus().preampFullDb).toBe(lockedPreamp);

    // Drag Layer B Dip boost up to +4.0 dB while locked
    const boostedEq = {
      ...baseEq,
      layerBFilters: [createLayerBFilter('dip', 8500, 0, { id: 'd1', gain: 4.0, q: 3.0 })],
    };
    engine.setEqState(boostedEq);

    // Preamp & A/B match stay strictly frozen at reserved headroom and consolidation is deferred while locked
    expect(engine.getStatus().preampFullDb).toBe(lockedPreamp);
    expect(engine.getStatus().abMatchDb).toBe(initialMatch);
    expect(engine.getConsolidationComputeCount()).toBe(computesBeforeLock);

    // Confirming / unlocking immediately recalculates true auto-preamp & 10-band consolidation
    engine.setRefinementHeadroomLock(false);
    expect(engine.isRefinementHeadroomLocked()).toBe(false);
    expect(engine.getConsolidationComputeCount()).toBe(computesBeforeLock + 1);
    expect(engine.getStatus().preampFullDb).toBeLessThan(initialPreamp);
  });

  it('engages Tuned Sweep Lock to force Full Engine (Layer 0 + A + B) and restores prior preview10Band / layerBBypassed on release', () => {
    clearConsolidationCache();
    const engine = new BijakLarasAudioEngine();
    const freqs = createLogGrid();

    engine.updateRouting({
      eqState: {
        layer0Filters: [],
        layerA: { ...DEFAULT_LAYER_A, treble: 1.5 },
        layerBFilters: [createLayerBFilter('peak', 6628, 0, { id: 'p1', gain: -3.0, q: 6.0 })],
        freqs,
      },
      auditionMode: 'tuned',
      preview10Band: true,
      layerBBypassed: true,
      consolidationMode: 'full',
    });

    expect(engine.getRoutingFlags()).toEqual({
      auditionMode: 'tuned',
      preview10Band: true,
      layerBBypassed: true,
    });
    expect(engine.isTunedSweepLocked()).toBe(false);

    // Engaging Tuned Sweep Lock saves prior flags and forces Full Engine (preview10Band=false, layerBBypassed=false)
    const saved = engine.engageTunedSweepLock();
    expect(saved).toEqual({ preview10Band: true, layerBBypassed: true });
    expect(engine.isTunedSweepLocked()).toBe(true);
    expect(engine.getRoutingFlags()).toEqual({
      auditionMode: 'tuned',
      preview10Band: false,
      layerBBypassed: false,
    });
    expect(engine.getStatus().activeBranch).toBe('fullEngine');

    // Re-engaging during the same sweep session preserves the original saved snapshot
    engine.setLayerBBypassed(true);
    const savedAgain = engine.engageTunedSweepLock();
    expect(savedAgain).toEqual({ preview10Band: true, layerBBypassed: true });
    expect(engine.getRoutingFlags().layerBBypassed).toBe(false);

    // Exiting Peak & Dip releases Sweep Lock and restores previous preview10Band & layerBBypassed
    const restored = engine.releaseTunedSweepLock(true);
    expect(restored).toEqual({ preview10Band: true, layerBBypassed: true });
    expect(engine.isTunedSweepLocked()).toBe(false);
    expect(engine.getRoutingFlags()).toEqual({
      auditionMode: 'tuned',
      preview10Band: true,
      layerBBypassed: true,
    });
  });

  it('restarts playback offset at loopStartSec when setLoopWindow is called with restartFromWindowStart = true', async () => {
    const engine = new BijakLarasAudioEngine();
    const buf = createMockAudioBuffer(0.2, 120);
    const mockCtx = {
      sampleRate: 48000,
      currentTime: 0,
      state: 'running',
      resume: vi.fn(async () => {}),
      decodeAudioData: vi.fn(async () => buf),
      close: vi.fn(async () => {}),
    } as unknown as AudioContext;
    vi.spyOn(engine, 'ensureContext').mockResolvedValue(mockCtx);

    await engine.loadAudioFile(createFakeFile('excerpt-test.flac'));
    engine.seek(35);
    expect(engine.getCurrentTimeSec()).toBe(35);

    // Without restartFromWindowStart, staying inside [30, 42] keeps offset at 35
    engine.setLoopWindow(30, 42, false);
    expect(engine.getCurrentTimeSec()).toBe(35);

    // With restartFromWindowStart = true (used by Blind A/B auto-excerpt), jumps cleanly to 30
    engine.setLoopWindow(30, 42, true);
    expect(engine.getCurrentTimeSec()).toBe(30);
    expect(engine.setLoopWindow(0, null, true)).toBe(true);
    expect(engine.getCurrentTimeSec()).toBe(0);
  });

  it('awaits in-flight graph initialization on concurrent ensureContext() calls', async () => {
    const engine = new BijakLarasAudioEngine();
    const deferred = createDeferred<AudioContext>();
    const mockCtx = {
      state: 'running',
      sampleRate: 48000,
      currentTime: 0,
      resume: vi.fn(async () => {}),
    } as unknown as AudioContext;

    // Simulate the window inside initializeGraph() where `this.ctx` is already assigned
    // (line `this.ctx = ctx`) but the worklet registration and rack wiring are still pending.
    const engineAny = engine as unknown as {
      initializeGraph: () => Promise<AudioContext>;
      ctx: AudioContext | null;
    };
    vi.spyOn(engineAny, 'initializeGraph').mockImplementation(() => {
      engineAny.ctx = mockCtx;
      return deferred.promise;
    });

    const first = engine.ensureContext();
    const second = engine.ensureContext();

    let secondResolved = false;
    void second.then(() => { secondResolved = true; });
    await Promise.resolve();
    await Promise.resolve();
    // While the graph is still wiring, the second caller must NOT short-circuit on the
    // prematurely assigned `this.ctx` — a real play() would otherwise silently no-op.
    expect(secondResolved).toBe(false);

    deferred.resolve(mockCtx);
    await expect(first).resolves.toBe(mockCtx);
    await expect(second).resolves.toBe(mockCtx);
  });

  it('preserves all 13 tonal filters (10-band Layer 0 + 3 Layer A biquads) in 16-slot tonal rack', () => {
    const layer0 = Array.from({ length: 10 }, (_, idx) => ({
      id: `l0-${idx}`,
      enabled: true,
      type: 'PK' as const,
      fc: 60 * Math.pow(1.5, idx),
      gain: idx % 2 === 0 ? 1.5 : -1.5,
      q: 1.4,
    }));
    const layerAFilters = layerAToFilters({ bass: 2.0, vocal: 1.0, treble: 2.0 });
    expect(layerAFilters).toHaveLength(3);

    const slots = buildWorkletSlotCoeffs([...layer0, ...layerAFilters], 48000, 16);
    expect(slots).toHaveLength(13);
  });
});
