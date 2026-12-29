import { describe, expect, it } from 'vitest';
import {
  biquadMagnitudeDb,
  bwOctavesToDigitalQ,
  cascadeMagnitudeDb,
  clampLayerA,
  computeBaseResponseAtFc,
  computeLayerAResponse,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  detectLayerBOverlap,
  evaluateStartTopEndMarkers,
  getDoubleBoostHint,
  getLayerBCountNotice,
  hasAnyStaleLayerBFilter,
  interpolateLogLinear,
  isLayerBFilterStale,
  isLayerBStale,
  layerAToFilters,
  MAX_LAYER_B_FILTERS,
  quantizeBaseDb,
  quantizeLayerA,
  shelfQToSlope,
  snapLayerADetent,
} from '../index.ts';

describe('RBJ biquad math (PK, LSC, HSC)', () => {
  it('computes exact PK, LSC, and HSC responses at 48 kHz', () => {
    const probe = new Float64Array([20, 105, 1000, 2500, 8000, 18000]);

    // Peaking filter at 2500 Hz, +4 dB, Q 2.0
    const pk = biquadMagnitudeDb({ type: 'PK', fc: 2500, gain: 4.0, q: 2.0 }, probe, 48000);
    expect(pk[3]).toBeCloseTo(4.0, 4); // exact at fc
    expect(Math.abs(pk[0]!)).toBeLessThan(0.05); // ~0 dB far below fc
    expect(Math.abs(pk[5]!)).toBeLessThan(0.15); // ~0 dB far above fc

    // Low Shelf at 105 Hz, +6 dB, Q = 1/sqrt(2) (S = 1.0)
    expect(shelfQToSlope(Math.SQRT1_2, 6.0)).toBeCloseTo(1.0, 6);
    const lsc = biquadMagnitudeDb({ type: 'LSC', fc: 105, gain: 6.0, q: Math.SQRT1_2 }, probe, 48000);
    expect(lsc[0]).toBeGreaterThan(5.8); // approaches +6 dB at 20 Hz
    expect(lsc[1]).toBeCloseTo(3.0, 2); // half-gain at fc
    expect(Math.abs(lsc[4]!)).toBeLessThan(0.05); // ~0 dB at 8 kHz

    // High Shelf at 8000 Hz, -4 dB, Q = 0.7071
    const hsc = biquadMagnitudeDb({ type: 'HSC', fc: 8000, gain: -4.0, q: Math.SQRT1_2 }, probe, 48000);
    expect(Math.abs(hsc[0]!)).toBeLessThan(0.05); // ~0 dB at 20 Hz
    expect(hsc[4]).toBeCloseTo(-2.0, 2); // half-gain at fc
    expect(hsc[5]).toBeLessThan(-3.5); // approaches -4 dB near top
  });

  it('skips disabled filters in cascadeMagnitudeDb', () => {
    const freqs = createLogGrid();
    const res = cascadeMagnitudeDb(
      [
        { id: 'f1', enabled: true, type: 'PK', fc: 1000, gain: 3.0, q: 1.0 },
        { id: 'f2', enabled: false, type: 'PK', fc: 1000, gain: -6.0, q: 1.0 },
      ],
      freqs,
    );
    const at1k = interpolateLogLinear(freqs, res, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(3.0, 3);
  });
});

describe('Layer A fixed 3-control orthogonal macro engine (Hibrid C)', () => {
  it('keeps Bass (85 Hz), Vocal (2000 Hz Q0.8), and Treble (4800 Hz) clean and orthogonal', () => {
    const freqs = createLogGrid();
    const bassCut = computeLayerAResponse({ ...DEFAULT_LAYER_A, bass: -6.0 }, freqs);
    const trebleBoost = computeLayerAResponse({ ...DEFAULT_LAYER_A, treble: 3.5 }, freqs);

    const bassAt50 = interpolateLogLinear(freqs, bassCut, new Float64Array([50])).spl[0]!;
    const bassAt200 = interpolateLogLinear(freqs, bassCut, new Float64Array([200])).spl[0]!;
    const trebleAt2k = interpolateLogLinear(freqs, trebleBoost, new Float64Array([2000])).spl[0]!;
    const trebleAt8k = interpolateLogLinear(freqs, trebleBoost, new Float64Array([8000])).spl[0]!;

    expect(bassAt50).toBeLessThan(-4.5);
    expect(Math.abs(bassAt200)).toBeLessThan(0.3); // Clean lower-mids (no scoop)
    expect(Math.abs(trebleAt2k)).toBeLessThan(0.15); // Near-zero bleed at Vocal Fc
    expect(trebleAt8k).toBeGreaterThan(2.5);
  });

  it('expands 3 active sliders into exactly 3 biquads and clamps Hibrid C bounds', () => {
    const clamped = clampLayerA({ bass: 99, vocal: 10, treble: -10 });
    expect(clamped).toEqual({ bass: 5.0, vocal: 3.5, treble: -5.0 });

    const clampedLow = clampLayerA({ bass: -99, vocal: -10, treble: 99 });
    expect(clampedLow).toEqual({ bass: -6.0, vocal: -3.5, treble: 6.0 });

    const filters = layerAToFilters({ bass: 2.0, vocal: -1.5, treble: 2.0 });
    expect(filters).toHaveLength(3);
    expect(filters.map((f) => `${f.type}:${f.fc}:${f.q}`)).toEqual([
      'LSC:85:0.707',
      'PK:2000:0.8',
      'HSC:4800:0.707',
    ]);
  });

  it('preserves bit-exact v1_4slider filter expansion for historical sessions', () => {
    const legacyFilters = layerAToFilters({
      bass: 2.0,
      vocal: -1.5,
      treble: 0,
      schema: 'v1_4slider',
      legacyTilt: 1.0,
      legacyAir: 2.0,
    });
    expect(legacyFilters).toHaveLength(5);
    expect(legacyFilters.map((f) => `${f.type}:${f.fc}:${f.q}`)).toEqual([
      'LSC:105:0.707',
      'LSC:400:0.5',
      'HSC:2500:0.5',
      'PK:1800:0.9',
      'HSC:10000:0.707',
    ]);
  });

  it('handles snap-to-zero detent and stale Layer B detection', () => {
    expect(snapLayerADetent(0.14)).toBe(0);
    expect(snapLayerADetent(-0.14)).toBe(0);
    expect(snapLayerADetent(0.15)).toBe(0.15);
    expect(snapLayerADetent(-0.5)).toBe(-0.5);

    const snap = { bass: 1.0, vocal: 0.5, treble: 0 };
    expect(isLayerBStale(undefined, snap)).toBe(false);
    expect(isLayerBStale(snap, { bass: 1.9, vocal: 0.5, treble: 0 })).toBe(false);
    expect(isLayerBStale(snap, { bass: 2.0, vocal: 0.5, treble: 0 })).toBe(true);
    expect(isLayerBStale(snap, { bass: 1.0, vocal: 0.5, treble: -1.1 })).toBe(true);
  });
});

describe('Layer B asymmetric Peak & Dip rules', () => {
  it('enforces asymmetric gain and Q bounds for Peak vs Dip', () => {
    const peakDefault = createLayerBFilter('peak', 7800, 0);
    expect(peakDefault.type).toBe('PK');
    expect(peakDefault.gain).toBe(-3.0);
    expect(peakDefault.q).toBe(6.0);

    const peakClamped = createLayerBFilter('peak', 7800, 1, { gain: 2.0, q: 15.0 });
    expect(peakClamped.gain).toBe(-1.0); // Peak cannot be positive or above -1.0
    expect(peakClamped.q).toBe(10.0);

    const dipDefault = createLayerBFilter('dip', 9200, 2);
    expect(dipDefault.type).toBe('PK');
    expect(dipDefault.gain).toBe(2.0);
    expect(dipDefault.q).toBe(3.0);

    const dipClamped = createLayerBFilter('dip', 9200, 3, { gain: 9.0, q: 8.0 });
    expect(dipClamped.gain).toBe(4.0); // Conservative Dip cap +4.0 dB
    expect(dipClamped.q).toBe(5.0); // Wider Q cap 5.0
  });

  it('enforces hard cap of 10 Layer B filters and provides soft/full count notices', () => {
    expect(() => createLayerBFilter('peak', 6000, MAX_LAYER_B_FILTERS - 1)).not.toThrow();
    expect(() => createLayerBFilter('peak', 6000, MAX_LAYER_B_FILTERS)).toThrow(/Had maksimum 10/i);

    expect(getLayerBCountNotice(4).level).toBe('none');
    expect(getLayerBCountNotice(5).level).toBe('soft');
    expect(getLayerBCountNotice(10).level).toBe('full');
  });

  it('triggers gentle Bahasa Melayu double-boost hint when treble >= +2.0 dB and dip > 6 kHz', () => {
    const hint = getDoubleBoostHint(
      { ...DEFAULT_LAYER_A, treble: 2.0 },
      { kind: 'dip', fc: 8500 },
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain('Treble');
    expect(hint).toContain('Isi Dip');

    // No hint when treble < 2.0, or Peak cut, or Dip <= 6 kHz
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, treble: 1.5 }, { kind: 'dip', fc: 8500 })).toBeNull();
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, treble: 3.0 }, { kind: 'peak', fc: 8500 })).toBeNull();
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, treble: 3.0 }, { kind: 'dip', fc: 6000 })).toBeNull();
  });

  it('guards against non-finite gain/Q overrides in createLayerBFilter', () => {
    const peak = createLayerBFilter('peak', 8000, 0, {
      gain: Number.NaN,
      q: Number.POSITIVE_INFINITY,
    });
    expect(Number.isFinite(peak.gain)).toBe(true);
    expect(Number.isFinite(peak.q)).toBe(true);
    expect(peak.gain).toBe(-3.0);
    expect(peak.q).toBe(6.0);

    const dip = createLayerBFilter('dip', 5000, 0, {
      gain: Number.NEGATIVE_INFINITY,
      q: Number.NaN,
    });
    expect(dip.gain).toBe(2.0);
    expect(dip.q).toBe(3.0);
  });

  it('tracks Layer B stale state per filter so editing one filter does not clear untouched stale filters', () => {
    const initialA = { ...DEFAULT_LAYER_A, bass: 0 };
    const shiftedA = { ...DEFAULT_LAYER_A, bass: 2.5 };

    const f1 = createLayerBFilter('peak', 7800, 0, { id: 'f1', tunedAtLayerA: initialA });
    const f2 = createLayerBFilter('dip', 10000, 1, { id: 'f2', tunedAtLayerA: initialA });

    // Both stale after Layer A bass shifts by +2.5 dB
    expect(isLayerBFilterStale(f1, shiftedA)).toBe(true);
    expect(isLayerBFilterStale(f2, shiftedA)).toBe(true);
    expect(hasAnyStaleLayerBFilter([f1, f2], shiftedA)).toBe(true);

    // Editing/reviewing ONLY f2 updates f2.tunedAtLayerA, leaving f1 still stale
    const f2Reviewed = { ...f2, gain: 2.5, tunedAtLayerA: shiftedA };
    expect(isLayerBFilterStale(f2Reviewed, shiftedA)).toBe(false);
    expect(isLayerBFilterStale(f1, shiftedA)).toBe(true);
    expect(hasAnyStaleLayerBFilter([f1, f2Reviewed], shiftedA)).toBe(true);

    // Only when f1 is also reviewed does the list become non-stale
    const f1Reviewed = { ...f1, tunedAtLayerA: shiftedA };
    expect(hasAnyStaleLayerBFilter([f1Reviewed, f2Reviewed], shiftedA)).toBe(false);
  });

  it('validates ascending and descending Start -> Top -> End markers and computes safe RBJ digital Anggaran Q', () => {
    // Ascending sweep: 7200 -> 7800 -> 8500 Hz
    const asc = evaluateStartTopEndMarkers({
      startHz: 7200,
      topHz: 7800,
      endHz: 8500,
      kind: 'peak',
      sampleRate: 48000,
    });
    expect(asc.ok).toBe(true);
    if (asc.ok) {
      expect(asc.direction).toBe('ascending');
      expect(asc.fLow).toBe(7200);
      expect(asc.fHigh).toBe(8500);
      expect(asc.fc).toBe(7800);
      expect(asc.defaultGain).toBe(-3.0);
      expect(asc.estimatedQ).toBeGreaterThanOrEqual(3.0);
      expect(asc.estimatedQ).toBeLessThanOrEqual(10.0);

      // Verify exact RBJ digital bandwidth formula: 1 / Q = 2 * sinh((ln(2)/2) * BW * (w0/sin(w0)))
      const bw = Math.log2(8500 / 7200);
      expect(asc.rawEstimatedQ).toBeCloseTo(bwOctavesToDigitalQ(7800, bw, 48000), 6);
    }

    // Descending sweep: 8500 -> 7800 -> 7200 Hz auto-sorts to identical bounds & Q
    const desc = evaluateStartTopEndMarkers({
      startHz: 8500,
      topHz: 7800,
      endHz: 7200,
      kind: 'peak',
      sampleRate: 48000,
    });
    expect(desc.ok).toBe(true);
    if (asc.ok && desc.ok) {
      expect(desc.direction).toBe('descending');
      expect(desc.fLow).toBe(asc.fLow);
      expect(desc.fHigh).toBe(asc.fHigh);
      expect(desc.estimatedQ).toBe(asc.estimatedQ);
    }

    // Clamping to asymmetric Dip bounds [2.0, 5.0] with +2.0 dB default gain
    const narrowDip = evaluateStartTopEndMarkers({
      startHz: 7600,
      topHz: 7800,
      endHz: 8000,
      kind: 'dip',
      sampleRate: 48000,
    });
    expect(narrowDip.ok).toBe(true);
    if (narrowDip.ok) {
      expect(narrowDip.defaultGain).toBe(2.0);
      expect(narrowDip.estimatedQ).toBe(5.0);
      expect(narrowDip.wasQClamped).toBe(true);
    }

    // Clamping ultra-narrow Peak to max Q 10.0
    const ultraNarrowPeak = evaluateStartTopEndMarkers({
      startHz: 7700,
      topHz: 7800,
      endHz: 7900,
      kind: 'peak',
      sampleRate: 48000,
    });
    expect(ultraNarrowPeak.ok).toBe(true);
    if (ultraNarrowPeak.ok) {
      expect(ultraNarrowPeak.estimatedQ).toBe(10.0);
      expect(ultraNarrowPeak.wasQClamped).toBe(true);
    }

    // Reject Top outside [Start, End]
    const topOutside = evaluateStartTopEndMarkers({
      startHz: 7200,
      topHz: 9000,
      endHz: 8500,
      kind: 'peak',
    });
    expect(topOutside.ok).toBe(false);

    // Reject overlapping markers
    const overlap = evaluateStartTopEndMarkers({
      startHz: 7800,
      topHz: 7800,
      endHz: 8400,
      kind: 'peak',
    });
    expect(overlap.ok).toBe(false);

    // Reject impossible wide (> 2 octaves) or impossibly narrow (< 0.03 octaves) bandwidths
    const tooWide = evaluateStartTopEndMarkers({
      startHz: 1000,
      topHz: 3000,
      endHz: 8000,
      kind: 'peak',
    });
    expect(tooWide.ok).toBe(false);

    const tooNarrow = evaluateStartTopEndMarkers({
      startHz: 8000,
      topHz: 8050,
      endHz: 8100,
      kind: 'peak',
    });
    expect(tooNarrow.ok).toBe(false);

    // Digital warping increases effective Q difference at high frequencies vs sample rate
    const q44 = bwOctavesToDigitalQ(12000, 0.25, 44100);
    const q96 = bwOctavesToDigitalQ(12000, 0.25, 96000);
    expect(q44).toBeLessThan(q96);
  });

  it('quantizeLayerA cleans IEEE-754 decimal artifacts, eliminates -0, and respects bounds', () => {
    const cleaned = quantizeLayerA({
      bass: 0.1 + 0.2, // 0.30000000000000004
      vocal: -0.04, // rounds to -0 -> must become +0
      treble: 9.99, // clamped to +6.0
    });

    expect(cleaned).toEqual({
      bass: 0.3,
      vocal: 0,
      treble: 6.0,
    });
    expect(Object.is(cleaned.vocal, -0)).toBe(false);

    const negZero = quantizeLayerA({ bass: -0, vocal: -0, treble: -0 });
    expect(Object.is(negZero.bass, -0)).toBe(false);
    expect(Object.is(negZero.vocal, -0)).toBe(false);
    expect(Object.is(negZero.treble, -0)).toBe(false);
  });

  it('detectLayerBOverlap detects RBJ same-direction overlap, identifies dominant filter, and passes distant filters', () => {
    const p1 = createLayerBFilter('peak', 6600, 0, { id: 'p1', gain: -5.0, q: 4.5 });
    const p2 = createLayerBFilter('peak', 6900, 1, { id: 'p2', gain: -2.0, q: 5.0 });
    const distant = createLayerBFilter('peak', 12500, 2, { id: 'p3', gain: -4.0, q: 6.0 });

    // Candidate at 6700 Hz overlaps both p1 & p2, with p1 being dominant
    const overlap = detectLayerBOverlap({
      existingFilters: [p1, p2, distant],
      candidateKind: 'peak',
      candidateFc: 6700,
      candidateGain: -3.0,
      candidateQ: 6.0,
      sampleRate: 48000,
    });
    expect(overlap.hasOverlap).toBe(true);
    expect(overlap.dominantFilter?.id).toBe('p1');
    expect(overlap.dominantResponseDb).toBeLessThanOrEqual(-1.5);

    // Distant candidate at 4200 Hz has no overlap
    const noOverlap = detectLayerBOverlap({
      existingFilters: [p1, p2, distant],
      candidateKind: 'peak',
      candidateFc: 4200,
      candidateGain: -3.0,
      candidateQ: 6.0,
      sampleRate: 48000,
    });
    expect(noOverlap.hasOverlap).toBe(false);
    expect(noOverlap.dominantFilter).toBeNull();
    expect(noOverlap.exceedsPracticalLimit).toBe(false);
  });

  it('detectLayerBOverlap flags exceedsPracticalLimit when combined gain exceeds -8 dB (peak) or +4 dB (dip)', () => {
    const deepPeak = createLayerBFilter('peak', 6600, 0, { id: 'p-deep', gain: -6.0, q: 5.0 });
    const peakLimit = detectLayerBOverlap({
      existingFilters: [deepPeak],
      candidateKind: 'peak',
      candidateFc: 6650,
      candidateGain: -3.0,
      candidateQ: 6.0,
      sampleRate: 48000,
    });
    expect(peakLimit.hasOverlap).toBe(true);
    expect(peakLimit.combinedGainAtFcDb).toBeLessThan(-8.0);
    expect(peakLimit.exceedsPracticalLimit).toBe(true);
    expect(peakLimit.practicalLimitDb).toBe(-8.0);

    const strongDip = createLayerBFilter('dip', 9000, 0, { id: 'd-strong', gain: 3.0, q: 3.0 });
    const dipLimit = detectLayerBOverlap({
      existingFilters: [strongDip],
      candidateKind: 'dip',
      candidateFc: 9050,
      candidateGain: 2.0,
      candidateQ: 3.0,
      sampleRate: 48000,
    });
    expect(dipLimit.hasOverlap).toBe(true);
    expect(dipLimit.combinedGainAtFcDb).toBeGreaterThan(4.0);
    expect(dipLimit.exceedsPracticalLimit).toBe(true);
    expect(dipLimit.practicalLimitDb).toBe(4.0);
  });

  it('frequency-aware stale (tunedBaseDbAtFc) ignores Bass shifts at 6628 Hz, flags Air/Layer 0 shifts >= 1 dB, and falls back for legacy filters', () => {
    const baseLayer0 = [
      { id: 'l0-hi', enabled: true, type: 'PK' as const, fc: 6628, gain: 0.5, q: 2.0 },
    ];
    const initialA = { ...DEFAULT_LAYER_A };
    const baseAt6628 = computeBaseResponseAtFc(baseLayer0, initialA, 6628, 48000);
    expect(baseAt6628).toBe(0.5);

    // Quantization check: clean 0.1 dB without -0
    expect(quantizeBaseDb(-0.04)).toBe(0);
    expect(Object.is(quantizeBaseDb(-0.04), -0)).toBe(false);
    expect(quantizeBaseDb(0.1 + 0.2)).toBe(0.3);

    const filter6628 = createLayerBFilter('peak', 6628, 0, {
      id: 'pk-6628',
      gain: -3.5,
      q: 6.0,
      tunedAtLayerA: initialA,
      tunedBaseDbAtFc: baseAt6628,
    });

    // 1. Changing Bass by +5.0 dB MUST NOT mark the 6628 Hz filter stale
    const bassBoostedA = { ...DEFAULT_LAYER_A, bass: 5.0 };
    expect(
      isLayerBFilterStale(filter6628, bassBoostedA, undefined, 1.0, {
        layer0Filters: baseLayer0,
        sampleRate: 48000,
      }),
    ).toBe(false);

    // 2. Changing Treble by +4.0 dB shifts 9500 Hz (above 4.8 kHz HSC corner) by >= 1.0 dB -> MUST mark stale
    const trebleBoostedA = { ...DEFAULT_LAYER_A, treble: 4.0 };
    const baseAt9500 = computeBaseResponseAtFc(baseLayer0, initialA, 9500, 48000);
    const filter9500 = createLayerBFilter('peak', 9500, 1, {
      id: 'p-9500',
      gain: -3.0,
      q: 6.0,
      tunedAtLayerA: initialA,
      tunedBaseDbAtFc: baseAt9500,
    });
    expect(
      computeBaseResponseAtFc(baseLayer0, trebleBoostedA, 9500, 48000) - baseAt9500,
    ).toBeGreaterThanOrEqual(1.0);
    expect(
      isLayerBFilterStale(filter9500, trebleBoostedA, undefined, 1.0, {
        layer0Filters: baseLayer0,
        sampleRate: 48000,
      }),
    ).toBe(true);

    // 3. Changing Layer 0 around 6628 Hz by >= 1.0 dB (even with Layer A unchanged) -> MUST mark stale
    const shiftedLayer0 = [
      { id: 'l0-hi', enabled: true, type: 'PK' as const, fc: 6628, gain: 2.0, q: 2.0 },
    ];
    expect(
      isLayerBFilterStale(filter6628, initialA, undefined, 1.0, {
        layer0Filters: shiftedLayer0,
        sampleRate: 48000,
      }),
    ).toBe(true);

    // 4. Legacy filter without tunedBaseDbAtFc safely falls back to tunedAtLayerA
    const legacyFilter = createLayerBFilter('peak', 6628, 0, {
      id: 'pk-legacy',
      gain: -3.5,
      q: 6.0,
      tunedAtLayerA: initialA,
    });
    expect(legacyFilter.tunedBaseDbAtFc).toBeUndefined();
    expect(
      isLayerBFilterStale(legacyFilter, bassBoostedA, undefined, 1.0, {
        layer0Filters: baseLayer0,
        sampleRate: 48000,
      }),
    ).toBe(true);
  });
});
