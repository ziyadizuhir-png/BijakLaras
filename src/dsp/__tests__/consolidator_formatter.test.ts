import { describe, expect, it } from 'vitest';
import type { LayerAState, LayerBFilter, PEQFilter } from '../../types/index.ts';
import {
  buildPerceptualConsolidationWeights,
  cascadeMagnitudeDb,
  classifyRmseQuality,
  clearConsolidationCache,
  consolidatePEQ,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  EXPORT_HARDWARE_PRESETS,
  formatAutoEqPEQ,
  formatWaveletGraphicEQ,
  getConsolidationCacheStats,
  MAX_PEQ_BANDS,
  WAVELET_127_FREQS,
} from '../index.ts';

function make8BandLayer0(): PEQFilter[] {
  return [
    { id: 'l0-1', enabled: true, type: 'LSC', fc: 90, gain: -2.2, q: 0.71 },
    { id: 'l0-2', enabled: true, type: 'PK', fc: 180, gain: -1.8, q: 1.4 },
    { id: 'l0-3', enabled: true, type: 'PK', fc: 420, gain: 1.5, q: 1.8 },
    { id: 'l0-4', enabled: true, type: 'PK', fc: 950, gain: -1.1, q: 2.2 },
    { id: 'l0-5', enabled: true, type: 'PK', fc: 1900, gain: 2.4, q: 1.9 },
    { id: 'l0-6', enabled: true, type: 'PK', fc: 3200, gain: -2.0, q: 2.5 },
    { id: 'l0-7', enabled: true, type: 'PK', fc: 4600, gain: 1.3, q: 2.0 },
    { id: 'l0-8', enabled: true, type: 'HSC', fc: 7000, gain: -1.4, q: 0.9 },
  ];
}

describe('Hybrid <= 10-Band PEQ Consolidator', () => {
  const freqs = createLogGrid();

  it('compresses Layer 0 (8) + Layer A (4 sliders = 5 biquads) + Layer B (2 Peak + 1 Dip) into <= 10 bands while preserving Layer B verbatim', () => {
    const layer0 = make8BandLayer0();
    const layerA: LayerAState = {
      bass: 2.5,
      tilt: -1.2,
      vocal: 1.5,
      air: 1.8,
    };
    const layerB: LayerBFilter[] = [
      createLayerBFilter('peak', 6400, 0, { id: 'b-peak-1', gain: -4.0, q: 6.0 }),
      createLayerBFilter('peak', 8200, 1, { id: 'b-peak-2', gain: -3.5, q: 7.5 }),
      createLayerBFilter('dip', 9800, 2, { id: 'b-dip-1', gain: 2.0, q: 3.0 }),
    ];

    const full = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
    });

    expect(full.bandCount).toBeLessThanOrEqual(MAX_PEQ_BANDS);
    expect(full.maxBands).toBe(10);
    expect(full.reservedLayerBCount).toBe(3);
    expect(full.tonalBudget).toBe(7);
    expect(full.tonalSlotsExhausted).toBe(false);
    expect(full.filters.length).toBe(full.bandCount);

    // All 3 Layer B filters must be preserved verbatim (fc, gain, q untouched)
    for (const orig of layerB) {
      const match = full.filters.find((f) => f.id === orig.id);
      expect(match).toBeDefined();
      expect(match?.fc).toBe(orig.fc);
      expect(match?.gain).toBe(orig.gain);
      expect(match?.q).toBe(orig.q);
      expect(match?.type).toBe('PK');
    }

    // Low tonal compression error across the entire 20 Hz - 20 kHz spectrum
    expect(full.rmseDb).toBeLessThan(0.5);
    expect(full.maxErrorDb).toBeLessThan(1.5);

    // Also verify tasteOnly and sweepOnly stay <= 10 bands
    const tasteOnly = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'tasteOnly',
    });
    expect(tasteOnly.bandCount).toBeLessThanOrEqual(10);
    expect(tasteOnly.reservedLayerBCount).toBe(0);
    expect(tasteOnly.tonalBudget).toBe(10);
    expect(tasteOnly.rmseDb).toBeLessThan(0.35);

    const sweepOnly = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'sweepOnly',
    });
    expect(sweepOnly.bandCount).toBe(3);
    expect(sweepOnly.dialedOnTunedCurve).toBe(true);
    expect(sweepOnly.rmseDb).toBe(0);
    expect(sweepOnly.maxErrorDb).toBe(0);
  });

  it('handles k = 10 Layer B filters with tonalSlotsExhausted = true and bandCount = 10', () => {
    const layer0 = make8BandLayer0();
    const layerB: LayerBFilter[] = Array.from({ length: 10 }, (_, idx) =>
      createLayerBFilter(idx % 2 === 0 ? 'peak' : 'dip', 4500 + idx * 600, idx, {
        id: `b-${idx + 1}`,
      }),
    );

    const full = consolidatePEQ({
      layer0Filters: layer0,
      layerA: { bass: 2.0, tilt: 0, vocal: 0, air: 0 },
      layerBFilters: layerB,
      freqs,
      mode: 'full',
    });

    expect(full.bandCount).toBe(10);
    expect(full.reservedLayerBCount).toBe(10);
    expect(full.tonalBudget).toBe(0);
    expect(full.tonalSlotsExhausted).toBe(true);
  });

  it('triggers headroomWarning when combined Layer 0 + Air +3.0 dB + Dip +2.5 dB @ 10 kHz drives preamp below -6.0 dB', () => {
    const layer0: PEQFilter[] = [
      { id: 'l0-air', enabled: true, type: 'HSC', fc: 6500, gain: 1.5, q: 0.71 },
    ];
    const layerA: LayerAState = {
      ...DEFAULT_LAYER_A,
      air: 3.5,
    };
    const layerB: LayerBFilter[] = [
      createLayerBFilter('dip', 10000, 0, { id: 'dip-10k', gain: 2.5, q: 3.0 }),
    ];

    const res = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
    });

    // Combined peak around 10 kHz is ~1.5 + ~1.75 + 2.5 ≈ 5.8 dB (+ higher >10 kHz) -> preamp < -6.0 dB
    expect(res.preampDb).toBeLessThan(-6.0);
    expect(res.headroomWarning).toBe(true);
  });

  it('returns 0 bands and Preamp 0.0 dB when completely flat', () => {
    const res = consolidatePEQ({
      layer0Filters: [],
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [],
      freqs,
      mode: 'full',
    });

    expect(res.bandCount).toBe(0);
    expect(res.preampDb).toBe(0);
    expect(res.headroomWarning).toBe(false);
    expect(formatAutoEqPEQ(res)).toBe('Preamp: 0.0 dB');
  });

  it('caches consolidation results by EQ state signature + sampleRate and invalidates on changes', () => {
    clearConsolidationCache();
    const input = {
      layer0Filters: make8BandLayer0(),
      layerA: { bass: 2.5, tilt: -1.0, vocal: 1.0, air: 1.5 },
      layerBFilters: [createLayerBFilter('peak', 8000, 0, { id: 'p-cache', gain: -3.0, q: 6.0 })],
      freqs,
      mode: 'full' as const,
      sampleRate: 48000,
    };

    const first = consolidatePEQ(input);
    const statsAfterFirst = getConsolidationCacheStats();
    expect(statsAfterFirst.misses).toBe(1);
    expect(statsAfterFirst.hits).toBe(0);

    // Identical state + sampleRate must hit cache cleanly
    const second = consolidatePEQ(input);
    expect(second).toEqual(first);
    expect(getConsolidationCacheStats().hits).toBe(1);
    expect(getConsolidationCacheStats().misses).toBe(1);

    // Changing sampleRate must trigger a fresh miss
    consolidatePEQ({ ...input, sampleRate: 44100 });
    expect(getConsolidationCacheStats().misses).toBe(2);
  });

  it('optimizes TWS 5-Band PK hardware constraint directly into <= 5 PK-only filters within Gain/Q bounds', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const layer0 = make8BandLayer0();
    const layerA = { bass: 3.5, tilt: -1.5, vocal: 2.0, air: 2.5 };
    const layerB = [createLayerBFilter('peak', 8200, 0, { id: 'pk-1', gain: -4.0, q: 9.5 })];

    const twsConstraints = EXPORT_HARDWARE_PRESETS.tws5pk;
    const res = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
      constraints: twsConstraints,
    });

    expect(res.maxBands).toBe(5);
    expect(res.bandCount).toBeLessThanOrEqual(5);
    expect(res.filters.length).toBeLessThanOrEqual(5);

    for (const f of res.filters) {
      expect(f.type).toBe('PK');
      expect(f.gain).toBeGreaterThanOrEqual(twsConstraints.minGain - 1e-6);
      expect(f.gain).toBeLessThanOrEqual(twsConstraints.maxGain + 1e-6);
      expect(f.q).toBeGreaterThanOrEqual(twsConstraints.minQ - 1e-6);
      expect(f.q).toBeLessThanOrEqual(twsConstraints.maxQ + 1e-6);
    }

    expect(classifyRmseQuality(0.3)).toBe('accurate');
    expect(classifyRmseQuality(0.8)).toBe('good');
    expect(classifyRmseQuality(1.5)).toBe('fair');
    expect(classifyRmseQuality(2.4)).toBe('limited');
    expect(classifyRmseQuality(Number.NaN)).toBe('limited');
    expect(classifyRmseQuality(Number.POSITIVE_INFINITY)).toBe('limited');
    expect(classifyRmseQuality(Number.NEGATIVE_INFINITY)).toBe('limited');
    expect(classifyRmseQuality(-0.1)).toBe('limited');
  });

  it('applies perceptual frequency weights (1.0 <= 6 kHz, 0.5 at 10 kHz, 0.2 at 20 kHz) to prioritize core bands on constrained hardware', () => {
    const exactFreqs = new Float64Array([20, 1000, 6000, 10000, 20000]);
    const exactW = buildPerceptualConsolidationWeights(exactFreqs);
    expect(exactW[0]).toBeCloseTo(1.0, 10);
    expect(exactW[1]).toBeCloseTo(1.0, 10);
    expect(exactW[2]).toBeCloseTo(1.0, 10);
    expect(exactW[3]).toBeCloseTo(0.5, 10);
    expect(exactW[4]).toBeCloseTo(0.2, 10);

    const grid = createLogGrid();
    const w = buildPerceptualConsolidationWeights(grid);
    expect(w.length).toBe(grid.length);
    for (let i = 1; i < w.length; i++) {
      expect(w[i]!).toBeLessThanOrEqual(w[i - 1]! + 1e-12);
      expect(w[i]!).toBeGreaterThanOrEqual(0.2 - 1e-12);
    }
  });
});

describe('AutoEq PEQ & Wavelet GraphicEQ formatters', () => {
  it('formats exact AutoEq PEQ syntax', () => {
    const txt = formatAutoEqPEQ({
      preampDb: -4.2,
      filters: [
        { id: '1', enabled: true, type: 'LSC', fc: 105, gain: 3.2, q: 0.707 },
        { id: '2', enabled: true, type: 'PK', fc: 2500, gain: -1.8, q: 1.0 },
      ],
    });

    expect(txt).toBe(
      [
        'Preamp: -4.2 dB',
        'Filter 1: ON LSC Fc 105 Hz Gain 3.2 dB Q 0.71',
        'Filter 2: ON PK Fc 2500 Hz Gain -1.8 dB Q 1.00',
      ].join('\n'),
    );
  });

  it('formats 127-band Wavelet GraphicEQ with all values shifted <= 0.0 dB', () => {
    const freqs = createLogGrid();
    const resp = cascadeMagnitudeDb(
      [
        { id: '1', enabled: true, type: 'LSC', fc: 105, gain: 4.5, q: 0.707 },
        { id: '2', enabled: true, type: 'PK', fc: 3000, gain: -2.0, q: 1.5 },
      ],
      freqs,
    );

    const wavelet = formatWaveletGraphicEQ(freqs, resp);
    expect(wavelet.startsWith('GraphicEQ: ')).toBe(true);

    const body = wavelet.slice('GraphicEQ: '.length);
    const pairs = body.split('; ');
    expect(pairs.length).toBe(127);
    expect(WAVELET_127_FREQS.length).toBe(127);

    let maxVal = -Infinity;
    for (let i = 0; i < pairs.length; i++) {
      const [freqStr, valStr] = pairs[i]!.split(' ');
      expect(Number(freqStr)).toBe(WAVELET_127_FREQS[i]);
      const val = Number(valStr);
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeLessThanOrEqual(0.0);
      if (val > maxVal) maxVal = val;
    }
    expect(maxVal).toBeCloseTo(0.0, 1);
  });
});
