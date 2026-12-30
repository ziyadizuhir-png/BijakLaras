import { describe, expect, it } from 'vitest';
import type { FRCurve, TargetReference } from '../../types/index.ts';
import {
  biquadMagnitudeDb,
  buildBaseTarget,
  cascadeMagnitudeDb,
  createDefaultTargetRegistry,
  createLogGrid,
  DEFAULT_DF_MODIFIER,
  fitAutoEQ,
  getTargetReferenceForRig,
  interpolateLogLinear,
  normalizeAtFrequency,
  parseCustomDFTarget,
  resolveBaseTarget,
  withTargetReference,
} from '../index.ts';

describe('Bundled offline IEF Preference 2025 user-provided targets (?raw) & anti-double-tilt checks', () => {
  it('loads BK-5128 and IEC-711 offline via ?raw as final_base_target while keeping OTHER as placeholder', () => {
    const reg = createDefaultTargetRegistry();

    const ref5128 = getTargetReferenceForRig(reg, 'BK-5128');
    const ref711 = getTargetReferenceForRig(reg, 'IEC-711');
    const refOther = getTargetReferenceForRig(reg, 'OTHER');

    expect(ref5128.isPlaceholder).toBe(false);
    expect(ref5128.source).toBe('user_provided');
    expect(ref5128.targetKind).toBe('final_base_target');

    expect(ref711.isPlaceholder).toBe(false);
    expect(ref711.source).toBe('user_provided');
    expect(ref711.targetKind).toBe('final_base_target');

    expect(refOther.isPlaceholder).toBe(true);
    expect(refOther.source).toBe('builtin');

    // Sanity check both real curves: 48 PPO to exact 20000 Hz, zero NaN/Infinity, SPL(1 kHz) === 0 dB
    for (const ref of [ref5128, ref711]) {
      const { freqs, spl } = ref.curve;
      expect(ref.curve.ppo).toBe(48);
      expect(freqs.length).toBe(480);
      expect(freqs[0]).toBeCloseTo(20, 8);
      expect(freqs[freqs.length - 1]).toBe(20000);
      expect(ref.curve.extrapolatedLow).toBe(false);
      expect(ref.curve.extrapolatedHigh).toBe(false);

      for (let i = 0; i < spl.length; i++) {
        expect(Number.isFinite(freqs[i]!)).toBe(true);
        expect(Number.isFinite(spl[i]!)).toBe(true);
      }

      const at1k = interpolateLogLinear(freqs, spl, new Float64Array([1000])).spl[0]!;
      expect(at1k).toBeCloseTo(0, 8);
    }

    // Confirm BK-5128 and IEC-711 IEF Preference 2025 remain strictly distinct (never silently cross-applied)
    const at20_5128 = interpolateLogLinear(
      ref5128.curve.freqs,
      ref5128.curve.spl,
      new Float64Array([20]),
    ).spl[0]!;
    const at20_711 = interpolateLogLinear(
      ref711.curve.freqs,
      ref711.curve.spl,
      new Float64Array([20]),
    ).spl[0]!;
    expect(at20_5128).toBeCloseTo(6.21, 1);
    expect(at20_711).toBeCloseTo(7.89, 1);
    expect(Math.abs(at20_711 - at20_5128)).toBeGreaterThan(1.5);
  });

  it('prevents double-tilt / double-bass on final_base_target while applying ~+7.6 dB at 20 Hz on raw_df', () => {
    const reg = createDefaultTargetRegistry();

    // 1) final_base_target mode: resolveBaseTarget MUST return exact normalized curve without re-applying modifiers
    for (const rig of ['BK-5128', 'IEC-711'] as const) {
      const ref = getTargetReferenceForRig(reg, rig);
      const resolved = resolveBaseTarget(ref, DEFAULT_DF_MODIFIER);
      expect(resolved.spl.length).toBe(ref.curve.spl.length);
      for (let i = 0; i < resolved.spl.length; i++) {
        expect(resolved.spl[i]).toBeCloseTo(ref.curve.spl[i]!, 10);
      }
    }

    // 2) raw_df mode: resolveBaseTarget applies -1 dB/oct tilt + +2 dB bass shelf (105 Hz Q 0.707)
    //    Expected BaseTarget(20 Hz) - rawDF(20 Hz) ≈ +5.64 dB (tilt) + +1.98 dB (shelf) ≈ +7.6 dB
    const freqs = createLogGrid();
    const rawDfCurve: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'OTHER',
      sourceName: 'Synthetic Flat Raw DF',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };
    const rawDfRef: TargetReference = {
      id: 'test-raw-df',
      name: 'Synthetic Raw DF',
      rigType: 'OTHER',
      curve: rawDfCurve,
      isPlaceholder: false,
      source: 'custom_import',
      targetKind: 'raw_df',
    };

    const resolvedRaw = resolveBaseTarget(rawDfRef, DEFAULT_DF_MODIFIER);
    const delta20Hz = resolvedRaw.spl[0]! - rawDfCurve.spl[0]!;
    expect(delta20Hz).toBeGreaterThan(7.4);
    expect(delta20Hz).toBeLessThan(7.8);

    const at1k = interpolateLogLinear(freqs, resolvedRaw.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);
  });

  it('isolates custom target imports strictly to the chosen rig slot', () => {
    const reg = createDefaultTargetRegistry();
    const grid = createLogGrid();
    const syntheticTxt = Array.from(grid)
      .filter((_, idx) => idx % 8 === 0 || idx === grid.length - 1)
      .map((f) => `${f.toFixed(2)} ${(80 + 0.5 * Math.sin(Math.log2(f / 20))).toFixed(3)}`)
      .join('\n');

    const customOther = parseCustomDFTarget(syntheticTxt, 'OTHER', 'Ujian Target Lain-lain', 'raw_df');
    expect(customOther.isPlaceholder).toBe(false);
    expect(customOther.source).toBe('custom_import');
    expect(customOther.targetKind).toBe('raw_df');

    const updated = withTargetReference(reg, customOther);
    expect(getTargetReferenceForRig(updated, 'OTHER').isPlaceholder).toBe(false);
    expect(getTargetReferenceForRig(updated, 'BK-5128').source).toBe('user_provided');
    expect(getTargetReferenceForRig(updated, 'IEC-711').source).toBe('user_provided');
  });

  it('applies exact -1.0 dB/oct tilt + +2.0 dB low shelf (105 Hz Q 0.707) in buildBaseTarget', () => {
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

    const baseTarget = buildBaseTarget(flatDF, DEFAULT_DF_MODIFIER);
    const at1k = interpolateLogLinear(freqs, baseTarget.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);

    const shelf = biquadMagnitudeDb({ type: 'LSC', fc: 105, gain: 2.0, q: 0.707 }, freqs);
    const shelfAt1k = interpolateLogLinear(freqs, shelf, new Float64Array([1000])).spl[0]!;

    for (const testHz of [30, 105, 500, 2000, 8000, 16000]) {
      const actual = interpolateLogLinear(freqs, baseTarget.spl, new Float64Array([testHz])).spl[0]!;
      const shelfVal = interpolateLogLinear(freqs, shelf, new Float64Array([testHz])).spl[0]!;
      const expected = -1.0 * Math.log2(testHz / 1000) + (shelfVal - shelfAt1k);
      expect(actual).toBeCloseTo(expected, 4);
    }
  });
});

describe('Layer 0 AutoEQ solver with 5 kHz HpTF restraint against real JM-1 base target', () => {
  it('reduces 20 Hz-5 kHz error substantially while refusing to chase a sharp 8 kHz coupler peak', () => {
    const reg = createDefaultTargetRegistry();
    const target = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'));
    const freqs = target.freqs;

    // Synthesize an IEM FR deviating from the real BK-5128 JM-1 base target:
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

    for (const f of filters) {
      expect(Math.abs(f.gain)).toBeGreaterThanOrEqual(0.15);
      if (f.fc >= 5500) {
        expect(f.q).toBeLessThanOrEqual(1.2);
        expect(Math.abs(f.gain)).toBeLessThanOrEqual(2.5);
      }
      if (f.fc <= 5000) {
        expect(f.q).toBeLessThanOrEqual(4.0);
        expect(f.gain).toBeGreaterThanOrEqual(-10.0);
        expect(f.gain).toBeLessThanOrEqual(6.0);
      }
    }

    const eqResp = cascadeMagnitudeDb(filters, freqs);
    const fittedSplRaw = new Float64Array(freqs.length);
    for (let i = 0; i < freqs.length; i++) {
      fittedSplRaw[i] = rawFR.spl[i]! + eqResp[i]!;
    }
    const fittedSplNorm = normalizeAtFrequency(freqs, fittedSplRaw, 1000);

    let sseBefore = 0;
    let sseAfter = 0;
    let countLow = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i]! <= 5000) {
        const errBefore = target.spl[i]! - rawFR.spl[i]!;
        const errAfter = target.spl[i]! - fittedSplNorm[i]!;
        sseBefore += errBefore * errBefore;
        sseAfter += errAfter * errAfter;
        countLow++;
      }
    }
    const rmseBefore = Math.sqrt(sseBefore / countLow);
    const rmseAfter = Math.sqrt(sseAfter / countLow);
    expect(rmseAfter).toBeLessThan(rmseBefore * 0.25);
    expect(rmseAfter).toBeLessThan(0.5);

    // Must NOT carve a deep narrow notch at 8000 Hz
    const eqAt8k = interpolateLogLinear(freqs, eqResp, new Float64Array([8000])).spl[0]!;
    expect(eqAt8k).toBeGreaterThan(-3.5);

    // Deterministic output
    expect(fitAutoEQ(rawFR, target)).toEqual(filters);
  });

  it('rejects equal-length frequency grids whose frequency values differ by 10%', () => {
    const freqs = createLogGrid();
    const shiftedFreqs = new Float64Array(freqs.length);
    for (let i = 0; i < freqs.length; i++) {
      shiftedFreqs[i] = freqs[i]! * 1.1;
    }

    const rawFR: FRCurve = {
      freqs: shiftedFreqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };
    const targetFR: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    expect(rawFR.freqs.length).toBe(targetFR.freqs.length);
    expect(() => fitAutoEQ(rawFR, targetFR)).toThrow(/Grid frekuensi.*tidak sepadan/i);
  });

  it('prevents aggressive boosts or cuts in extrapolated regions for a partial 100 Hz–8 kHz FR', () => {
    const reg = createDefaultTargetRegistry();
    const target = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'));

    // Build a partial FR measurement covering exact 100 Hz to 8,000 Hz that matches target inside [100, 8000]
    const spl100 = interpolateLogLinear(target.freqs, target.spl, new Float64Array([100])).spl[0]!;
    const spl8000 = interpolateLogLinear(target.freqs, target.spl, new Float64Array([8000])).spl[0]!;
    const lines: string[] = ['Freq\tSPL', `100.000\t${(spl100 + 85).toFixed(4)}`];
    for (let i = 0; i < target.freqs.length; i++) {
      const f = target.freqs[i]!;
      if (f > 100 && f < 8000) {
        lines.push(`${f.toFixed(3)}\t${(target.spl[i]! + 85).toFixed(4)}`);
      }
    }
    lines.push(`8000.000\t${(spl8000 + 85).toFixed(4)}`);
    const partialRaw = parseCustomDFTarget(lines.join('\n'), 'BK-5128', 'Partial 100-8k', 'final_base_target').curve;
    expect(partialRaw.extrapolatedLow).toBe(true);
    expect(partialRaw.extrapolatedHigh).toBe(true);
    expect(partialRaw.minMeasuredHz).toBeCloseTo(100, 4);
    expect(partialRaw.maxMeasuredHz).toBeCloseTo(8000, 4);

    // Because rawFR matches target inside the measured 100 Hz–8 kHz band, extrapolated flanks
    // (<100 Hz and >8 kHz) receive zero weight and must NOT produce fabricated corrections.
    const filters = fitAutoEQ(partialRaw, target);
    const resp = cascadeMagnitudeDb(filters, target.freqs);
    for (let i = 0; i < target.freqs.length; i++) {
      const f = target.freqs[i]!;
      if (f < 100 || f > 8000) {
        expect(Math.abs(resp[i]!)).toBeLessThan(0.5);
      }
    }
  });

  it('restrains high-Q positive boost on a narrow acoustic dip while preserving normal broad tonal fitting', () => {
    const freqs = createLogGrid();
    const target: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    // Case A: Narrow -8 dB acoustic dip (Q = 5.0) at 1,800 Hz + broad +3.5 dB bass bloat (140 Hz)
    const dipAndBass = cascadeMagnitudeDb(
      [
        { id: 'dip', enabled: true, type: 'PK', fc: 1800, gain: -8.0, q: 5.0 },
        { id: 'bass', enabled: true, type: 'LSC', fc: 140, gain: 3.5, q: 0.71 },
      ],
      freqs,
    );
    const rawWithDip: FRCurve = {
      freqs,
      spl: normalizeAtFrequency(freqs, dipAndBass, 1000),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const filters = fitAutoEQ(rawWithDip, target);
    const resp = cascadeMagnitudeDb(filters, freqs);

    // Dip protection: solver must NOT inject an aggressive sharp positive boost (> +4 dB at Q > 2.5)
    for (const f of filters) {
      if (f.type === 'PK' && f.gain > 0 && f.q > 2.5) {
        expect(f.gain).toBeLessThan(3.5);
      }
    }
    const boostAtDip = interpolateLogLinear(freqs, resp, new Float64Array([1800])).spl[0]!;
    const baseAt1k = interpolateLogLinear(freqs, resp, new Float64Array([1000])).spl[0]!;
    expect(boostAtDip - baseAt1k).toBeLessThan(4.5);

    // Normal broad tonal fitting (140 Hz bass bloat) must still be corrected accurately!
    const fittedNorm = normalizeAtFrequency(
      freqs,
      Float64Array.from(freqs, (_, i) => rawWithDip.spl[i]! + resp[i]!),
      1000,
    );
    const errAt60HzAfter = Math.abs(
      interpolateLogLinear(freqs, fittedNorm, new Float64Array([60])).spl[0]!,
    );
    expect(errAt60HzAfter).toBeLessThan(0.8);
  });

  it('Phase 0: Midband Median (200–3,000 Hz) alignment beats 1 kHz anchor on 1 kHz crossover peak IEMs', () => {
    const reg = createDefaultTargetRegistry();
    const target = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'));
    const freqs = target.freqs;

    // Multi-BA IEM with a +3.5 dB narrow crossover peak right at 1 kHz
    const dev = cascadeMagnitudeDb(
      [
        { id: 'ba1', enabled: true, type: 'PK', fc: 1000, gain: 3.5, q: 2.5 },
        { id: 'ba2', enabled: true, type: 'LSC', fc: 90, gain: -2.0, q: 0.7 },
      ],
      freqs,
    );
    const rawSpl = new Float64Array(freqs.length);
    for (let i = 0; i < freqs.length; i++) rawSpl[i] = target.spl[i]! + dev[i]!;

    const rawFR: FRCurve = {
      freqs,
      spl: normalizeAtFrequency(freqs, rawSpl, 1000),
      ppo: 48,
      rigType: 'BK-5128',
      sourceName: 'Multi-BA 1kHz Peak',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const filtersMedian = fitAutoEQ(rawFR, target, { alignmentMode: 'midband_median' });
    const filters1k = fitAutoEQ(rawFR, target, { alignmentMode: '1khz' });

    const respMedian = cascadeMagnitudeDb(filtersMedian, freqs);
    const resp1k = cascadeMagnitudeDb(filters1k, freqs);

    // Midband Median avoids boosting the entire spectrum +3.5 dB -> strictly less peak positive EQ gain (better headroom!)
    let maxPosMedian = 0;
    let maxPos1k = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (respMedian[i]! > maxPosMedian) maxPosMedian = respMedian[i]!;
      if (resp1k[i]! > maxPos1k) maxPos1k = resp1k[i]!;
    }
    expect(maxPosMedian).toBeLessThan(maxPos1k - 1.5);
  });

  it('enforces the combined +-2.5 dB HpTF cap across all frequencies > 5,500 Hz', () => {
    const freqs = createLogGrid();
    const target: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    // Extreme -7 dB broad treble depression from 4.5 kHz to 16 kHz that could tempt stacked filters > 5.5 kHz
    const depressedSpl = cascadeMagnitudeDb(
      [
        { id: 'tr1', enabled: true, type: 'HSC', fc: 4500, gain: -7.5, q: 0.71 },
        { id: 'tr2', enabled: true, type: 'PK', fc: 9000, gain: -4.0, q: 1.0 },
      ],
      freqs,
    );
    const rawFR: FRCurve = {
      freqs,
      spl: normalizeAtFrequency(freqs, depressedSpl, 1000),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const filters = fitAutoEQ(rawFR, target);
    const combinedResp = cascadeMagnitudeDb(filters, freqs);
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i]! > 5500) {
        expect(Math.abs(combinedResp[i]!)).toBeLessThanOrEqual(2.55);
      }
    }
    for (const f of filters) {
      expect(f.fc).toBeLessThanOrEqual(10000);
    }
  });

  it('applies zero AutoEQ weight at and above 10 kHz so upper-air coupler resonances are never auto-chased', () => {
    const freqs = createLogGrid();
    const target: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    // Pure high-frequency coupler spike strictly above 10 kHz (14 kHz, Q=8, +10 dB)
    const highSpike = cascadeMagnitudeDb(
      [{ id: 'hf-spike', enabled: true, type: 'PK', fc: 14000, gain: 10.0, q: 8.0 }],
      freqs,
    );
    const rawFR: FRCurve = {
      freqs,
      spl: normalizeAtFrequency(freqs, highSpike, 1000),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };

    const filters = fitAutoEQ(rawFR, target);
    const combinedResp = cascadeMagnitudeDb(filters, freqs);
    // Because >= 10 kHz carries 0 weight, solver must not place filters above 10 kHz or carve the 14 kHz spike
    for (const f of filters) {
      expect(f.fc).toBeLessThanOrEqual(10000);
    }
    const at14k = interpolateLogLinear(freqs, combinedResp, new Float64Array([14000])).spl[0]!;
    expect(Math.abs(at14k)).toBeLessThan(0.5);
  });
});
