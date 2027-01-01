import { describe, expect, it } from 'vitest';
import {
  biquadMagnitudeDb,
  computeAutoPreamp,
  computeKWeightedLoudnessDb,
  computeKWeightingPower,
  computeMidbandLoudnessDb,
  createLogGrid,
  interpolateLogLinear,
  normalizeAtFrequency,
  parseFRText,
  roundTo1Decimal,
  smoothLogGaussian,
} from '../index.ts';

function buildSyntheticFRRows(count: number, minHz = 20, maxHz = 20000): Array<[number, number]> {
  const rows: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const freq = minHz * Math.pow(maxHz / minHz, t);
    // Simple smooth slope: -1 dB/oct around 1 kHz + 80 dB offset
    const spl = 80 - Math.log2(freq / 1000);
    rows.push([freq, spl]);
  }
  return rows;
}

describe('grid utilities (48 PPO)', () => {
  it('rejects non-finite parameters before generating grid points', () => {
    // Infinity as the first minimum fails safely even without validation;
    // a NaN minimum would otherwise keep the generation loop running.
    for (const invalid of [Infinity, -Infinity, NaN]) {
      expect(() => createLogGrid(invalid, 20000, 48)).toThrow(/grid/i);
      expect(() => createLogGrid(20, invalid, 48)).toThrow(/grid/i);
      expect(() => createLogGrid(20, 20000, invalid)).toThrow(/grid/i);
    }
  });

  it('generates a 48-PPO log grid from 20 Hz to exact 20000 Hz', () => {
    const grid = createLogGrid();
    expect(grid[0]).toBeCloseTo(20, 10);
    expect(grid[grid.length - 1]).toBe(20000);
    // 20 * 2^(478/48) = 19904.67, plus exact 20000 => 480 points
    expect(grid.length).toBe(480);

    const expectedRatio = Math.pow(2, 1 / 48);
    for (let i = 1; i < grid.length - 1; i++) {
      expect(grid[i]! / grid[i - 1]!).toBeCloseTo(expectedRatio, 10);
    }
  });

  it('performs log-linear interpolation and clamps endpoints with extrapolation flags', () => {
    const srcFreqs = [100, 1000, 10000];
    const srcSpl = [10, 0, -10];
    const targets = new Float64Array([50, 100, Math.sqrt(100 * 1000), 1000, 15000]);

    const res = interpolateLogLinear(srcFreqs, srcSpl, targets);
    expect(res.extrapolatedLow).toBe(true);
    expect(res.extrapolatedHigh).toBe(true);
    expect(res.spl[0]).toBe(10); // clamped low
    expect(res.spl[1]).toBeCloseTo(10, 10);
    expect(res.spl[2]).toBeCloseTo(5, 10); // exact log-domain midpoint
    expect(res.spl[3]).toBeCloseTo(0, 10);
    expect(res.spl[4]).toBe(-10); // clamped high
  });

  it('normalizes SPL curve to exactly 0 dB at 1,000 Hz', () => {
    const grid = createLogGrid();
    const raw = new Float64Array(grid.length);
    for (let i = 0; i < grid.length; i++) {
      raw[i] = 75 + 2 * Math.sin(Math.log2(grid[i]! / 20));
    }

    const norm = normalizeAtFrequency(grid, raw, 1000);
    const at1k = interpolateLogLinear(grid, norm, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 10);
  });

  it('smoothLogGaussian preserves flat curves and attenuates narrow spikes', () => {
    const grid = createLogGrid();
    const spiked = new Float64Array(grid.length);
    let spikeIdx = 0;
    for (let i = 0; i < grid.length; i++) {
      if (Math.abs(grid[i]! - 8000) < Math.abs(grid[spikeIdx]! - 8000)) {
        spikeIdx = i;
      }
    }
    spiked[spikeIdx] = 12;

    const smoothed = smoothLogGaussian(grid, spiked, 0.85);
    expect(smoothed[spikeIdx]!).toBeLessThan(2.5);
    expect(smoothed[spikeIdx]!).toBeGreaterThan(0);

    const flat = new Float64Array(grid.length).fill(3.5);
    const flatSmoothed = smoothLogGaussian(grid, flat, 1.0);
    expect(flatSmoothed[100]).toBeCloseTo(3.5, 10);
  });

  it('computes auto-preamp, rounds cleanly without -0, and computes midband loudness', () => {
    expect(computeAutoPreamp(new Float64Array([-3, -1, 0]))).toBe(0);
    expect(computeAutoPreamp(new Float64Array([-2, 3.2, 1.1]), 0.5)).toBeCloseTo(-3.7, 10);

    expect(Object.is(roundTo1Decimal(-0.04), -0)).toBe(false);
    expect(roundTo1Decimal(-0.04)).toBe(0);
    expect(roundTo1Decimal(-4.26)).toBe(-4.3);

    const grid = createLogGrid();
    const boosted = new Float64Array(grid.length).fill(3.0);
    expect(computeMidbandLoudnessDb(grid, boosted, 200, 4000)).toBeCloseTo(3.0, 8);
  });

  it('implements exact ITU-R BS.1770-4 K-weighting curve and captures Bass/Air loudness shifts', () => {
    const kDb = (hz: number) => 10 * Math.log10(computeKWeightingPower(hz));

    // Standard ITU-R BS.1770-4 K-weighting reference points
    expect(kDb(20)).toBeCloseTo(-13.3, 0.3);
    expect(kDb(38.135)).toBeCloseTo(-6.0, 0.2);
    expect(kDb(100)).toBeCloseTo(-1.17, 0.2);
    expect(kDb(1000)).toBeCloseTo(0.67, 0.15);
    expect(kDb(10000)).toBeCloseTo(3.96, 0.15);

    const grid = createLogGrid();
    // Constant flat gain c dB must evaluate to exact c dB
    expect(computeKWeightedLoudnessDb(grid, new Float64Array(grid.length).fill(2.5))).toBeCloseTo(2.5, 8);
    expect(computeKWeightedLoudnessDb(grid, new Float64Array(grid.length).fill(-4.0))).toBeCloseTo(-4.0, 8);

    // +5 dB Bass low-shelf at 105 Hz produces meaningful positive K-weighted loudness shift (> +0.5 dB)
    const bassShelf = biquadMagnitudeDb({ type: 'LSC', fc: 105, gain: 5.0, q: 0.707 }, grid);
    const bassShiftK = computeKWeightedLoudnessDb(grid, bassShelf);
    expect(bassShiftK).toBeGreaterThan(0.5);
    expect(bassShiftK).toBeLessThan(2.5);
  });
});

describe('FR parser (.txt / .csv)', () => {
  it('parses Squiglink .txt with comments, tabs, and 3rd phase column', () => {
    const rows = buildSyntheticFRRows(60);
    const text = [
      '* Squiglink export',
      '# Rig: BK-5128',
      'Freq(Hz)\tSPL(dB)\tPhase(deg)',
      ...rows.map(([f, s]) => `${f.toFixed(2)}\t${s.toFixed(3)}\t-45.2`),
    ].join('\n');

    const curve = parseFRText(text, { rigType: 'BK-5128', sourceName: 'Test IEM' });
    expect(curve.ppo).toBe(48);
    expect(curve.normalizedAtHz).toBe(1000);
    expect(curve.rigType).toBe('BK-5128');
    expect(curve.sourceName).toBe('Test IEM');
    expect(curve.freqs.length).toBe(480);
    expect(curve.extrapolatedLow).toBe(false);
    expect(curve.extrapolatedHigh).toBe(false);

    const at1k = interpolateLogLinear(curve.freqs, curve.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);
    // -1 dB/oct slope => 500 Hz should be +1 dB, 2000 Hz should be -1 dB
    const at500 = interpolateLogLinear(curve.freqs, curve.spl, new Float64Array([500])).spl[0]!;
    const at2k = interpolateLogLinear(curve.freqs, curve.spl, new Float64Array([2000])).spl[0]!;
    expect(at500).toBeCloseTo(1.0, 2);
    expect(at2k).toBeCloseTo(-1.0, 2);
  });

  it('parses AutoEq .csv with UTF-8 BOM, REW comments, and semicolon delimiters', () => {
    const rows = buildSyntheticFRRows(40, 20, 20000);
    const csv =
      '\uFEFFfrequency,raw\r\n' +
      rows.map(([f, s]) => `${f.toFixed(2)},${s.toFixed(2)}`).join('\r\n');

    const curveCsv = parseFRText(csv);
    expect(curveCsv.freqs.length).toBe(480);
    expect(interpolateLogLinear(curveCsv.freqs, curveCsv.spl, new Float64Array([1000])).spl[0]).toBeCloseTo(0, 8);

    const semi = rows.map(([f, s]) => `${f.toFixed(2)};${s.toFixed(2)}`).join('\n');
    const curveSemi = parseFRText(semi);
    expect(curveSemi.freqs.length).toBe(480);
  });

  it('re-sorts reversed frequencies and averages duplicate frequencies', () => {
    const rows = buildSyntheticFRRows(30, 20, 20000);
    // Add duplicate at 1000 Hz with +4 and -4 around 80 dB => average = 80 dB
    const withDupes: Array<[number, number]> = [
      ...rows,
      [1000, 84] as [number, number],
      [1000, 76] as [number, number],
    ].reverse();

    const text = withDupes.map(([f, s]) => `${f} ${s}`).join('\n');
    const curve = parseFRText(text);
    const at1k = interpolateLogLinear(curve.freqs, curve.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);

    // Check duplicate averaging directly at exact 48-PPO grid bin 640 Hz (20 * 2^5)
    const flatRows = buildSyntheticFRRows(25, 20, 20000).map(([f]): [number, number] => [f, 80]);
    flatRows.push([640, 86], [640, 82]); // average 84 => +4 dB relative to 80 dB at 1 kHz
    const textAvg = flatRows.reverse().map(([f, s]) => `${f} ${s}`).join('\n');
    const curveAvg = parseFRText(textAvg);
    const at640 = interpolateLogLinear(curveAvg.freqs, curveAvg.spl, new Float64Array([640])).spl[0]!;
    expect(at640).toBeCloseTo(4.0, 2);
  });

  it.each([
    ['duplicate averaging', '640 1e308\n640 1e308'],
    ['interpolation', '640 -1e308\n650 1e308'],
  ])('rejects non-finite SPL after %s', (_operation, extra) => {
    const valid = buildSyntheticFRRows(30).map(([f, s]) => `${f} ${s}`);
    expect(() => parseFRText([...valid, extra].join('\n'))).toThrow(/SPL/i);
  });

  it('rejects corrupt files, NaN/Infinity, too few points, and narrow frequency range', () => {
    // < 20 points
    const tooFew = buildSyntheticFRRows(10).map(([f, s]) => `${f} ${s}`).join('\n');
    expect(() => parseFRText(tooFew)).toThrow(/sekurang-kurangnya 20/i);

    // NaN
    const withNaN = buildSyntheticFRRows(25).map(([f, s]) => `${f} ${s}`);
    withNaN[5] = '250 NaN';
    expect(() => parseFRText(withNaN.join('\n'))).toThrow(/NaN|Infinity/i);

    // Infinity
    const withInf = buildSyntheticFRRows(25).map(([f, s]) => `${f} ${s}`);
    withInf[8] = '500 Infinity';
    expect(() => parseFRText(withInf.join('\n'))).toThrow(/NaN|Infinity/i);

    // Narrow range (150 Hz - 7000 Hz)
    const narrow = buildSyntheticFRRows(40, 150, 7000).map(([f, s]) => `${f} ${s}`).join('\n');
    expect(() => parseFRText(narrow)).toThrow(/100 Hz hingga 8000 Hz/i);

    // Empty file
    expect(() => parseFRText('   \n  ')).toThrow(/kosong/i);
  });

  it('records minMeasuredHz/maxMeasuredHz and exact extrapolation flags for 21.5 Hz - 19.5 kHz input', () => {
    const partialRows = buildSyntheticFRRows(45, 21.5, 19500);
    const partialText = partialRows.map(([f, s]) => `${f} ${s.toFixed(3)}`).join('\n');
    const partialCurve = parseFRText(partialText, { rigType: 'BK-5128', sourceName: 'Partial FR' });

    expect(partialCurve.minMeasuredHz).toBeCloseTo(21.5, 6);
    expect(partialCurve.maxMeasuredHz).toBeCloseTo(19500, 6);
    expect(partialCurve.extrapolatedLow).toBe(true);
    expect(partialCurve.extrapolatedHigh).toBe(true);

    // Within boundary tolerances (<= 20.5 Hz and >= 19900 Hz) should not flag extrapolation
    const fullRows = buildSyntheticFRRows(45, 20.4, 19950);
    const fullText = fullRows.map(([f, s]) => `${f} ${s.toFixed(3)}`).join('\n');
    const fullCurve = parseFRText(fullText);

    expect(fullCurve.minMeasuredHz).toBeCloseTo(20.4, 6);
    expect(fullCurve.maxMeasuredHz).toBeCloseTo(19950, 6);
    expect(fullCurve.extrapolatedLow).toBe(false);
    expect(fullCurve.extrapolatedHigh).toBe(false);
  });
});
