import { describe, expect, it } from 'vitest';
import {
  biquadMagnitudeDb,
  cascadeMagnitudeDb,
  clampLayerA,
  computeLayerAResponse,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  getDoubleBoostHint,
  getLayerBCountNotice,
  hasAnyStaleLayerBFilter,
  interpolateLogLinear,
  isLayerBFilterStale,
  isLayerBStale,
  layerAToFilters,
  MAX_LAYER_B_FILTERS,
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

describe('Layer A fixed 4-control macro engine', () => {
  it('keeps dual-shelf tilt (400 Hz / 2500 Hz, Q 0.5) balanced near 0 dB at 1 kHz', () => {
    const freqs = createLogGrid();
    const brightTilt = computeLayerAResponse({ ...DEFAULT_LAYER_A, tilt: 2.5 }, freqs);
    const at100 = interpolateLogLinear(freqs, brightTilt, new Float64Array([100])).spl[0]!;
    const at1k = interpolateLogLinear(freqs, brightTilt, new Float64Array([1000])).spl[0]!;
    const at10k = interpolateLogLinear(freqs, brightTilt, new Float64Array([10000])).spl[0]!;

    expect(Math.abs(at1k)).toBeLessThan(0.15);
    expect(at100).toBeLessThan(-1.5);
    expect(at10k).toBeGreaterThan(1.5);
  });

  it('expands 4 active sliders into exactly 5 biquads and clamps bounds', () => {
    const clamped = clampLayerA({ bass: 99, tilt: -99, vocal: 10, air: -10 });
    expect(clamped).toEqual({ bass: 6.0, tilt: -3.0, vocal: 3.5, air: -4.5 });

    const filters = layerAToFilters({ bass: 2.0, tilt: 1.0, vocal: -1.5, air: 2.0 });
    expect(filters).toHaveLength(5);
    expect(filters.map((f) => `${f.type}:${f.fc}:${f.q}`)).toEqual([
      'LSC:105:0.707',
      'LSC:400:0.5',
      'HSC:2500:0.5',
      'PK:2500:1',
      'HSC:8000:0.707',
    ]);
  });

  it('handles snap-to-zero detent and stale Layer B detection', () => {
    expect(snapLayerADetent(0.14)).toBe(0);
    expect(snapLayerADetent(-0.14)).toBe(0);
    expect(snapLayerADetent(0.15)).toBe(0.15);
    expect(snapLayerADetent(-0.5)).toBe(-0.5);

    const snap = { bass: 1.0, tilt: 0, vocal: 0.5, air: 0 };
    expect(isLayerBStale(undefined, snap)).toBe(false);
    expect(isLayerBStale(snap, { bass: 1.9, tilt: 0, vocal: 0.5, air: 0 })).toBe(false);
    expect(isLayerBStale(snap, { bass: 2.0, tilt: 0, vocal: 0.5, air: 0 })).toBe(true);
    expect(isLayerBStale(snap, { bass: 1.0, tilt: 0, vocal: 0.5, air: -1.1 })).toBe(true);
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

  it('triggers gentle Bahasa Melayu double-boost hint when air >= +2.0 dB and dip > 6 kHz', () => {
    const hint = getDoubleBoostHint(
      { ...DEFAULT_LAYER_A, air: 2.0 },
      { kind: 'dip', fc: 8500 },
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain('Air');
    expect(hint).toContain('Isi Dip');

    // No hint when air < 2.0, or Peak cut, or Dip <= 6 kHz
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, air: 1.5 }, { kind: 'dip', fc: 8500 })).toBeNull();
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, air: 3.0 }, { kind: 'peak', fc: 8500 })).toBeNull();
    expect(getDoubleBoostHint({ ...DEFAULT_LAYER_A, air: 3.0 }, { kind: 'dip', fc: 6000 })).toBeNull();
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
});
