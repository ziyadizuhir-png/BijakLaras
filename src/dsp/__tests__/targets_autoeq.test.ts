import { describe, expect, it } from 'vitest';
import type { FRCurve } from '../../types/index.ts';
import {
  biquadMagnitudeDb,
  buildBaseTarget,
  cascadeMagnitudeDb,
  createDefaultTargetRegistry,
  createLogGrid,
  DEFAULT_JM1_MODIFIER,
  fitAutoEQ,
  getTargetReferenceForRig,
  interpolateLogLinear,
  normalizeAtFrequency,
  parseCustomDFTarget,
  withTargetReference,
} from '../index.ts';

/**
 * Synthetic Diffuse Field fixture strictly for unit testing (NOT real JM-1 DF data).
 */
function makeSyntheticDFCurve(rigType: 'BK-5128' | 'IEC-711' = 'BK-5128'): FRCurve {
  const freqs = createLogGrid();
  const pinna = biquadMagnitudeDb({ type: 'PK', fc: 3000, gain: 8.0, q: 1.2 }, freqs);
  const spl = normalizeAtFrequency(freqs, pinna, 1000);
  return {
    freqs,
    spl,
    ppo: 48,
    rigType,
    sourceName: 'Synthetic Test DF Fixture',
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

describe('Target registry & JM-1 base target builder', () => {
  it('starts all rigs as transparent placeholders and keeps rigs strictly isolated', () => {
    const reg = createDefaultTargetRegistry();
    expect(reg['BK-5128'].isPlaceholder).toBe(true);
    expect(reg['IEC-711'].isPlaceholder).toBe(true);
    expect(reg.OTHER.isPlaceholder).toBe(true);

    // Import custom DF text only for IEC-711
    const grid = createLogGrid();
    const syntheticTxt = Array.from(grid)
      .filter((_, idx) => idx % 8 === 0 || idx === grid.length - 1)
      .map((f) => `${f.toFixed(2)} ${(80 + 0.5 * Math.sin(Math.log2(f / 20))).toFixed(3)}`)
      .join('\n');

    const customIec = parseCustomDFTarget(syntheticTxt, 'IEC-711', 'Ujian IEC-711 DF');
    expect(customIec.isPlaceholder).toBe(false);
    expect(customIec.source).toBe('custom_import');

    const updated = withTargetReference(reg, customIec);
    expect(getTargetReferenceForRig(updated, 'IEC-711').isPlaceholder).toBe(false);
    expect(getTargetReferenceForRig(updated, 'BK-5128').isPlaceholder).toBe(true);
  });

  it('applies exact -1.0 dB/oct tilt + +2.0 dB low shelf (105 Hz Q 0.707) normalized at 1 kHz', () => {
    // Use flat 0 dB synthetic DF so modifier effect is directly observable
    const freqs = createLogGrid();
    const flatDF: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      sourceName: 'Flat Synthetic DF',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const baseTarget = buildBaseTarget(flatDF, DEFAULT_JM1_MODIFIER);
    const at1k = interpolateLogLinear(freqs, baseTarget.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);

    // Compare against manual analytical formula
    const shelf = biquadMagnitudeDb(
      { type: 'LSC', fc: 105, gain: 2.0, q: 0.707 },
      freqs,
    );
    const shelfAt1k = interpolateLogLinear(freqs, shelf, new Float64Array([1000])).spl[0]!;

    for (const testHz of [30, 105, 500, 2000, 8000, 16000]) {
      const actual = interpolateLogLinear(freqs, baseTarget.spl, new Float64Array([testHz])).spl[0]!;
      const shelfVal = interpolateLogLinear(freqs, shelf, new Float64Array([testHz])).spl[0]!;
      const expected = -1.0 * Math.log2(testHz / 1000) + (shelfVal - shelfAt1k);
      expect(actual).toBeCloseTo(expected, 4);
    }
  });
});

describe('Layer 0 AutoEQ solver with 5 kHz HpTF restraint', () => {
  it('reduces 20 Hz-5 kHz error substantially while refusing to chase a sharp 8 kHz coupler peak', () => {
    const df = makeSyntheticDFCurve('BK-5128');
    const target = buildBaseTarget(df, DEFAULT_JM1_MODIFIER);
    const freqs = target.freqs;

    // Synthesize an IEM FR that deviates from target:
    //  - +4 dB mid-bass bloat @ 150 Hz
    //  - -3.5 dB upper-mid scoop @ 2200 Hz
    //  - +3 dB lower-mid hump @ 500 Hz
    //  - Sharp +12 dB Q=10 coupler resonance peak at 8000 Hz (must NOT be chased!)
    const deviations = cascadeMagnitudeDb(
      [
        { id: 'd1', enabled: true, type: 'LSC', fc: 150, gain: 4.0, q: 0.75 },
        { id: 'd2', enabled: true, type: 'PK', fc: 500, gain: 3.0, q: 1.5 },
        { id: 'd3', enabled: true, type: 'PK', fc: 2200, gain: -3.5, q: 1.6 },
        { id: 'd4', enabled: true, type: 'PK', fc: 8000, gain: 12.0, q: 10.0 },
      ],
      freqs,
    );

    const rawSpl = new Float64Array(freqs.length);
    for (let i = 0; i < freqs.length; i++) {
      rawSpl[i] = target.spl[i]! + deviations[i]!;
    }
    const rawFR: FRCurve = {
      freqs,
      spl: normalizeAtFrequency(freqs, rawSpl, 1000),
      ppo: 48,
      rigType: 'BK-5128',
      sourceName: 'Synthetic IEM with 8k Coupler Peak',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const filters = fitAutoEQ(rawFR, target);
    expect(filters.length).toBeGreaterThan(0);
    expect(filters.length).toBeLessThanOrEqual(8);

    // Every filter must exceed prune threshold
    for (const f of filters) {
      expect(Math.abs(f.gain)).toBeGreaterThanOrEqual(0.15);
      // Strict HpTF bounds above 5500 Hz
      if (f.fc >= 5500) {
        expect(f.q).toBeLessThanOrEqual(1.2);
        expect(Math.abs(f.gain)).toBeLessThanOrEqual(2.5);
      }
      // Below 5000 Hz bounds
      if (f.fc <= 5000) {
        expect(f.q).toBeLessThanOrEqual(4.0);
        expect(f.gain).toBeGreaterThanOrEqual(-10.0);
        expect(f.gain).toBeLessThanOrEqual(6.0);
      }
    }

    // Measure RMSE before and after in 20 Hz - 5000 Hz
    const eqResp = cascadeMagnitudeDb(filters, freqs);
    let sseBefore = 0;
    let sseAfter = 0;
    let countLow = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i]! <= 5000) {
        const errBefore = target.spl[i]! - rawFR.spl[i]!;
        const errAfter = target.spl[i]! - (rawFR.spl[i]! + eqResp[i]!);
        sseBefore += errBefore * errBefore;
        sseAfter += errAfter * errAfter;
        countLow++;
      }
    }
    const rmseBefore = Math.sqrt(sseBefore / countLow);
    const rmseAfter = Math.sqrt(sseAfter / countLow);
    expect(rmseAfter).toBeLessThan(rmseBefore * 0.25);
    expect(rmseAfter).toBeLessThan(0.5);

    // Verify EQ does NOT apply a deep narrow notch at 8000 Hz (coupler peak protection)
    const eqAt8k = interpolateLogLinear(freqs, eqResp, new Float64Array([8000])).spl[0]!;
    expect(eqAt8k).toBeGreaterThan(-3.5);

    // Verify determinism
    const filtersRepeat = fitAutoEQ(rawFR, target);
    expect(filtersRepeat).toEqual(filters);
  });
});
