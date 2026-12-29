import { describe, expect, it, vi } from 'vitest';
import {
  clearConsolidationCache,
  computeBaseResponseAcrossBand,
  consolidatePEQ,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  detectLayerBOverlap,
  EXPORT_HARDWARE_PRESETS,
  isLayerBFilterStale,
} from '../index.ts';
import {
  BijakLarasAudioEngine,
  BijakLarasSweepGenerator,
  buildRoutingSnapshot,
  computeAbcNeighborFreqs,
} from '../../audio/index.ts';
import type { ExportHardwareConstraints, PEQFilter } from '../../types/index.ts';

const MOONDROP_PUDDING: ExportHardwareConstraints = {
  presetId: 'custom',
  maxBands: 5,
  allowShelves: false,
  minGain: -12,
  maxGain: 3,
  minQ: 0.3,
  maxQ: 10,
};

describe('Technical Audit Fasa 1 & 2 Regressions', () => {
  it('2.2: reports non-zero RMSE and maxError when hardware clamps +4 dB filter to +3 dB in sweepOnly and full modes', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const dip4dB = createLayerBFilter('dip', 4500, 0, {
      id: 'dip-4db',
      gain: 4.0,
      q: 3.0,
    });

    const sweepOnlyRes = consolidatePEQ({
      layer0Filters: [],
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [dip4dB],
      freqs,
      mode: 'sweepOnly',
      constraints: MOONDROP_PUDDING,
      sampleRate: 48000,
    });

    expect(sweepOnlyRes.filters).toHaveLength(1);
    expect(sweepOnlyRes.filters[0]!.gain).toBe(3.0);
    expect(sweepOnlyRes.maxErrorDb).toBeGreaterThan(0.8);
    expect(sweepOnlyRes.rmseDb).toBeGreaterThan(0);

    const fullSingleBandRes = consolidatePEQ({
      layer0Filters: [],
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [dip4dB],
      freqs,
      mode: 'full',
      constraints: { ...MOONDROP_PUDDING, maxBands: 1 },
      sampleRate: 48000,
    });
    expect(fullSingleBandRes.maxErrorDb).toBeGreaterThan(0.8);
    expect(fullSingleBandRes.rmseDb).toBeGreaterThan(0);

    // With 5 bands available on Moondrop Pudding, Adaptive Band Allocation uses spare slots
    // to reconstruct +4 dB while strictly obeying the +3 dB per-band hardware ceiling
    const fullPuddingRes = consolidatePEQ({
      layer0Filters: [],
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [dip4dB],
      freqs,
      mode: 'full',
      constraints: MOONDROP_PUDDING,
      sampleRate: 48000,
    });
    expect(fullPuddingRes.filters.every((f) => f.gain <= 3.0 + 1e-6)).toBe(true);
    expect(fullPuddingRes.maxErrorDb).toBeGreaterThan(0);
    expect(fullPuddingRes.maxErrorDb).toBeLessThan(0.2);
  });

  it('2.3: hardware preview branch uses exact selected hardware constraints (5-band PK & Moondrop Pudding)', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const layer0: PEQFilter[] = [
      { id: 'l0-1', enabled: true, type: 'LSC', fc: 105, gain: 3.5, q: 0.707 },
      { id: 'l0-2', enabled: true, type: 'PK', fc: 350, gain: -2.0, q: 1.5 },
      { id: 'l0-3', enabled: true, type: 'PK', fc: 1800, gain: 2.5, q: 2.0 },
      { id: 'l0-4', enabled: true, type: 'PK', fc: 5200, gain: -3.0, q: 3.2 },
      { id: 'l0-5', enabled: true, type: 'HSC', fc: 8000, gain: 2.0, q: 0.707 },
    ];
    const layerA = { ...DEFAULT_LAYER_A, bass: 3.0, air: 2.0 };
    const layerB = [createLayerBFilter('dip', 6000, 0, { id: 'd1', gain: 4.0, q: 3.0 })];

    // 5-Band PK TWS preset in buildRoutingSnapshot
    const expectedTws = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.tws5pk,
      sampleRate: 48000,
    });
    const snapTws = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: true,
      consolidationMode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.tws5pk,
      sampleRate: 48000,
    });
    expect(snapTws.consolidation.maxBands).toBe(5);
    expect(snapTws.branches.preview10Band.filters.length).toBeLessThanOrEqual(5);
    expect(snapTws.branches.preview10Band.filters.every((f) => f.type === 'PK')).toBe(true);
    expect(snapTws.branches.preview10Band.preampDb).toBe(expectedTws.preampDb);
    expect(snapTws.consolidation.rmseDb).toBe(expectedTws.rmseDb);

    // Moondrop Pudding asymmetric custom profile in audioEngine
    const engine = new BijakLarasAudioEngine();
    engine.updateRouting({
      eqState: { layer0Filters: layer0, layerA, layerBFilters: layerB, freqs },
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: true,
      consolidationMode: 'full',
      exportConstraints: MOONDROP_PUDDING,
    });
    const expectedPudding = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
      constraints: MOONDROP_PUDDING,
      sampleRate: 48000,
    });
    expect(engine.getStatus().preamp10BandDb).toBe(expectedPudding.preampDb);
    expect(expectedPudding.filters.every((f) => f.type === 'PK')).toBe(true);
    expect(expectedPudding.filters.every((f) => f.gain <= 3.0 + 1e-6 && f.gain >= -12.0 - 1e-6)).toBe(true);
    expect(expectedPudding.filters.every((f) => f.q >= 0.3 - 1e-6 && f.q <= 10.0 + 1e-6)).toBe(true);
  });

  it('2.1: Combined Response Overlap Analyzer detects cancellation, cumulative L0+LA+LB boost/cut, and safe intentional tonal+resonance coexistence', () => {
    // 1. Opposite-polarity cancellation within bandwidth
    const existingPeak = createLayerBFilter('peak', 7000, 0, { id: 'p1', gain: -4.0, q: 5.0 });
    const cancelRes = detectLayerBOverlap({
      existingFilters: [existingPeak],
      candidateKind: 'dip',
      candidateFc: 7100,
      candidateGain: 3.0,
      candidateQ: 3.0,
      sampleRate: 48000,
    });
    expect(cancelRes.hasCancellation).toBe(true);
    expect(cancelRes.classification).toBe('cancellation');
    expect(cancelRes.shouldWarn).toBe(true);

    // 2. Combined L0 + LA + LB cumulative boost exceeds +10 dB even with zero existing Layer B filters
    const strongL0Boost: PEQFilter[] = [
      { id: 'l0-boost', enabled: true, type: 'PK', fc: 8000, gain: 6.5, q: 1.2 },
    ];
    const strongTreble = { ...DEFAULT_LAYER_A, treble: 3.0 };
    const cumBoost = detectLayerBOverlap({
      existingFilters: [],
      candidateKind: 'dip',
      candidateFc: 8000,
      candidateGain: 3.0,
      candidateQ: 3.0,
      layer0Filters: strongL0Boost,
      layerA: strongTreble,
      sampleRate: 48000,
    });
    expect(cumBoost.hasOverlap).toBe(false);
    expect(cumBoost.cumulativeBoostWarning).toBe(true);
    expect(cumBoost.exceedsPracticalLimit).toBe(true);
    expect(cumBoost.shouldWarn).toBe(true);

    // 3. Broad tonal boost (Layer A treble +3.5 dB) + narrow resonance peak cut (-3.0 dB @ 10 kHz) = intentional & safe
    const safeCoexist = detectLayerBOverlap({
      existingFilters: [],
      candidateKind: 'peak',
      candidateFc: 10000,
      candidateGain: -3.0,
      candidateQ: 6.0,
      layer0Filters: [],
      layerA: { ...DEFAULT_LAYER_A, treble: 3.5 },
      sampleRate: 48000,
    });
    expect(safeCoexist.classification).toBe('intentional_tonal_resonance');
    expect(safeCoexist.exceedsPracticalLimit).toBe(false);
    expect(safeCoexist.shouldWarn).toBe(false);
  });

  it('3.1: computeAbcNeighborFreqs enforces A < B < C bracketing, rejects invalid markers, and scales fallback with Q', () => {
    // Valid bracketing markers
    const valid = computeAbcNeighborFreqs(7000, 6200, 7800);
    expect(valid.usedMarkers).toBe(true);
    expect(valid.aHz).toBeLessThan(valid.bHz);
    expect(valid.bHz).toBeLessThan(valid.cHz);

    // Invalid markers: fc (9000 Hz) is OUTSIDE [6200, 7800] -> must reject and fall back so A < B < C
    const unbracketed = computeAbcNeighborFreqs(9000, 6200, 7800);
    expect(unbracketed.usedMarkers).toBe(false);
    expect(unbracketed.aHz).toBeLessThan(unbracketed.bHz);
    expect(unbracketed.bHz).toBeLessThan(unbracketed.cHz);

    // Bandwidth-aware Q fallback: wider resonance (Q=2) spaces neighbors farther than narrow resonance (Q=8)
    const wideFallback = computeAbcNeighborFreqs(6000, null, null, 2.0);
    const narrowFallback = computeAbcNeighborFreqs(6000, null, null, 8.0);
    expect(wideFallback.cHz - wideFallback.aHz).toBeGreaterThan(
      narrowFallback.cHz - narrowFallback.aHz,
    );
  });

  it('3.2: bandwidth-aware stale detection catches skirt shifts while leaving unaffected bands clean', () => {
    const baseLayerA = { ...DEFAULT_LAYER_A };
    const midFilter = createLayerBFilter('dip', 2000, 0, {
      id: 'd-2k',
      gain: 2.0,
      q: 2.0, // wide bandwidth (~1500..2600 Hz)
      tunedAtLayerA: baseLayerA,
      tunedBaseBandDb: computeBaseResponseAcrossBand([], baseLayerA, 2000, 2.0, 48000),
    });

    // Bass-only change does NOT affect 2 kHz band -> stays clean
    expect(
      isLayerBFilterStale(midFilter, { ...baseLayerA, bass: 4.0 }, undefined, 1.0, {
        layer0Filters: [],
        sampleRate: 48000,
      }),
    ).toBe(false);

    // Vocal change (+2.0 dB @ 2500 Hz) shifts the upper bandwidth edge of the 2 kHz Q=2 filter -> flagged stale
    expect(
      isLayerBFilterStale(midFilter, { ...baseLayerA, vocal: 2.0 }, undefined, 1.0, {
        layer0Filters: [],
        sampleRate: 48000,
      }),
    ).toBe(true);
  });

  it('3.3: sweepGenerator.start() recovers cleanly (isPlaying=false, gate closed) when AudioContext fails', async () => {
    const engine = new BijakLarasAudioEngine();
    vi.spyOn(engine, 'ensureContext').mockRejectedValue(new Error('AudioContext blocked'));
    const gateSpy = vi.spyOn(engine, 'setSweepGateOpen');

    const gen = new BijakLarasSweepGenerator(engine);
    await expect(gen.start(7500, 'sine')).rejects.toThrow('AudioContext blocked');
    expect(gen.getState().isPlaying).toBe(false);
    expect(gateSpy).toHaveBeenCalledWith(false, expect.any(Number));
  });

  it('3.5: audioEngine skips redundant consolidation during slider drags when preview10Band is off, and computes on demand when preview10Band turns on', () => {
    clearConsolidationCache();
    const engine = new BijakLarasAudioEngine();
    const freqs = createLogGrid();

    // Initial routing call computes once
    engine.updateRouting({
      eqState: { layer0Filters: [], layerA: DEFAULT_LAYER_A, layerBFilters: [], freqs },
      auditionMode: 'tuned',
      preview10Band: false,
      consolidationMode: 'full',
    });
    const afterInit = engine.getConsolidationComputeCount();
    expect(afterInit).toBe(1);

    // Simulate 10 rapid Layer A slider drag steps while preview10Band is false
    for (let step = 1; step <= 10; step++) {
      engine.setEqState({
        layer0Filters: [],
        layerA: { ...DEFAULT_LAYER_A, bass: step * 0.5 },
        layerBFilters: [],
        freqs,
      });
    }
    expect(engine.getConsolidationComputeCount()).toBe(afterInit);

    // Turning preview10Band on immediately runs consolidation for the latest EQ state
    engine.updateRouting({ preview10Band: true });
    expect(engine.getConsolidationComputeCount()).toBe(afterInit + 1);
  });

  it('4 (R&D -> Prod): Adaptive Band Allocation prevents 5-band tonal starvation while preserving 10-band Hybrid fast-path', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const layer0: PEQFilter[] = [
      { id: 'l0-1', enabled: true, type: 'LSC', fc: 90, gain: -4.5, q: 0.71 },
      { id: 'l0-2', enabled: true, type: 'PK', fc: 400, gain: 3.0, q: 1.4 },
      { id: 'l0-3', enabled: true, type: 'PK', fc: 2500, gain: -3.5, q: 1.6 },
      { id: 'l0-4', enabled: true, type: 'HSC', fc: 7500, gain: -3.0, q: 0.8 },
    ];
    const layerA = { bass: 3.5, vocal: 1.5, treble: 2.0 };
    const heavyLayerB = [
      createLayerBFilter('peak', 4800, 0, { id: 'p1', gain: -2.5, q: 5.5 }),
      createLayerBFilter('peak', 6500, 1, { id: 'p2', gain: -5.0, q: 7.0 }),
      createLayerBFilter('peak', 7900, 2, { id: 'p3', gain: -4.0, q: 6.0 }),
      createLayerBFilter('dip', 9500, 3, { id: 'd1', gain: 2.0, q: 3.0 }),
      createLayerBFilter('peak', 11500, 4, { id: 'p4', gain: -3.0, q: 6.0 }),
    ];

    // Constrained 5-Band PK with 5 Layer B filters -> Adaptive Fallback prevents tonal starvation
    const twsRes = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: heavyLayerB,
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.tws5pk,
      sampleRate: 48000,
    });
    expect(twsRes.allocationStrategy).toBe('adaptive');
    expect(twsRes.bandCount).toBeLessThanOrEqual(5);
    expect(twsRes.filters.every((f) => f.type === 'PK')).toBe(true);
    expect(twsRes.weightedRmseDb).toBeDefined();
    expect(twsRes.weightedRmseDb!).toBeLessThan(0.8);
    expect(twsRes.localResonanceErrorDb).toBeDefined();
    expect(twsRes.localResonanceErrorDb!).toBeLessThan(2.0);

    // Unconstrained Standard 10-Band with 2 Layer B filters -> preserves Hybrid fast-path
    const stdRes = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: heavyLayerB.slice(0, 2),
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.standard10,
      sampleRate: 48000,
    });
    expect(stdRes.allocationStrategy).toBe('hybrid');
    expect(stdRes.weightedRmseDb!).toBeLessThan(0.35);
    expect(stdRes.localResonanceErrorDb!).toBeLessThan(0.35);
  });

  it('Audit #1: turning preview10Band off and flattening EQ does NOT let stale cached consolidation drag down abMatchDb', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const engine = new BijakLarasAudioEngine();

    // 1. Enable preview10Band with heavy bass+treble boost (drives preview preamp strongly negative)
    engine.updateRouting({
      eqState: {
        layer0Filters: [],
        layerA: { bass: 5.0, vocal: 3.5, treble: 6.0 },
        layerBFilters: [],
        freqs,
      },
      auditionMode: 'tuned',
      preview10Band: true,
      consolidationMode: 'full',
    });

    // 2. Turn preview10Band OFF, then flatten Layer A back to 0 dB
    engine.updateRouting({
      eqState: {
        layer0Filters: [],
        layerA: DEFAULT_LAYER_A,
        layerBFilters: [],
        freqs,
      },
      auditionMode: 'tuned',
      preview10Band: false,
      consolidationMode: 'full',
    });

    // Flat EQ with preview10Band off MUST have 0.00 dB abMatchDb (not dragged down by stale cache!)
    expect(engine.getStatus().abMatchDb).toBeCloseTo(0, 4);
  });

  it('Audit #2: validateLayerBFilters preserves tunedBaseBandDb during backup restore', async () => {
    const { validateLayerBFilters } = await import('../../db/serialization.ts');
    const band = computeBaseResponseAcrossBand([], { ...DEFAULT_LAYER_A, treble: 2.0 }, 9000, 5.0, 48000);
    const f = createLayerBFilter('peak', 9000, 0, {
      id: 'p-backup',
      gain: -3.0,
      q: 5.0,
      tunedBaseDbAtFc: band.center,
      tunedBaseBandDb: band,
    });

    const restored = validateLayerBFilters([f], 'draftLayerB');
    expect(restored).toHaveLength(1);
    expect(restored[0]!.tunedBaseBandDb).toEqual(band);
  });
});
