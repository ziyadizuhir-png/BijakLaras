import { describe, expect, it } from 'vitest';
import type { PEQFilter } from '../../types/index.ts';
import {
  averageLeftRightFR,
  biquadMagnitudeDb,
  buildPowerampFilename,
  clampLayerBFilter,
  createLogGrid,
  DEFAULT_SAMPLE_RATE,
  formatPowerampEQJson,
  parseFRText,
  quantizePEQForHardware,
} from '../index.ts';
import {
  buildWorkletSlotCoeffs,
  computeCytomicSvfCoeffs,
  processCytomicSvfMono,
} from '../../audio/rbjEqWorklet.ts';
import { validateLayerBFilters } from '../../db/serialization.ts';
import {
  abandonNativeAudioFocus,
  getNativeAudioRoute,
  requestNativeAudioFocus,
  subscribeNativeAudioGuard,
} from '../../native/audioGuard.ts';

/**
 * Evaluates exact DFT magnitude (dB) of a finite impulse response at frequency `freqHz`.
 */
function dftMagnitudeDb(ir: Float64Array, freqHz: number, sampleRate: number): number {
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let n = 0; n < ir.length; n++) {
    const x = ir[n] ?? 0;
    const angle = omega * n;
    re += x * Math.cos(angle);
    im -= x * Math.sin(angle);
  }
  const mag = Math.hypot(re, im);
  return 20 * Math.log10(Math.max(mag, 1e-15));
}

function makeSyntheticFrText(fn: (hz: number) => number): string {
  const grid = createLogGrid(20, 20000, 48);
  const lines = ['Freq\tSPL'];
  for (let i = 0; i < grid.length; i++) {
    const f = grid[i]!;
    lines.push(`${f.toFixed(2)}\t${fn(f).toFixed(4)}`);
  }
  return lines.join('\n');
}

describe('Phase 2: Cytomic TPT SVF 1:1 RBJ parity & modulation stability', () => {
  const sampleRate = DEFAULT_SAMPLE_RATE;
  const probeFreqs = [40, 85, 250, 1000, 2000, 4800, 8200, 12000];
  const impulse = new Float64Array(8192);
  impulse[0] = 1;

  const testCases: Array<{ label: string; filter: PEQFilter }> = [
    {
      label: 'PK broad vocal boost (2000 Hz, +3.5 dB, Q=0.85)',
      filter: { id: 'pk1', enabled: true, type: 'PK', fc: 2000, gain: 3.5, q: 0.85 },
    },
    {
      label: 'PK narrow resonance cut (8200 Hz, -6.0 dB, Q=7.5)',
      filter: { id: 'pk2', enabled: true, type: 'PK', fc: 8200, gain: -6.0, q: 7.5 },
    },
    {
      label: 'LSC standard shelf (85 Hz, +4.5 dB, Q=0.707)',
      filter: { id: 'ls1', enabled: true, type: 'LSC', fc: 85, gain: 4.5, q: 0.707 },
    },
    {
      label: 'LSC custom gentle shelf (120 Hz, -3.0 dB, Q=0.5)',
      filter: { id: 'ls2', enabled: true, type: 'LSC', fc: 120, gain: -3.0, q: 0.5 },
    },
    {
      label: 'HSC standard shelf (4800 Hz, -3.5 dB, Q=0.707)',
      filter: { id: 'hs1', enabled: true, type: 'HSC', fc: 4800, gain: -3.5, q: 0.707 },
    },
    {
      label: 'HSC custom gentle shelf (6000 Hz, +4.0 dB, Q=0.5)',
      filter: { id: 'hs2', enabled: true, type: 'HSC', fc: 6000, gain: 4.0, q: 0.5 },
    },
  ];

  for (const tc of testCases) {
    it(`matches biquadMagnitudeDb within < 0.01 dB for ${tc.label}`, () => {
      const svf = computeCytomicSvfCoeffs(tc.filter, sampleRate);
      const ir = processCytomicSvfMono(impulse, svf);
      const expected = biquadMagnitudeDb(tc.filter, new Float64Array(probeFreqs), sampleRate);

      for (let i = 0; i < probeFreqs.length; i++) {
        const actualDb = dftMagnitudeDb(ir, probeFreqs[i]!, sampleRate);
        expect(Math.abs(actualDb - expected[i]!)).toBeLessThan(0.01);
      }
    });
  }

  it('builds WorkletSlotCoeffs with both Cytomic SVF and RBJ diagnostic coefficients', () => {
    const slots = buildWorkletSlotCoeffs(
      [
        { id: '1', enabled: true, type: 'LSC', fc: 85, gain: 3.0, q: 0.707 },
        { id: '2', enabled: false, type: 'PK', fc: 2000, gain: 2.0, q: 0.8 },
        { id: '3', enabled: true, type: 'HSC', fc: 4800, gain: -2.0, q: 0.707 },
      ],
      sampleRate,
    );
    expect(slots).toHaveLength(2);
    expect(slots[0]!.g).toBeGreaterThan(0);
    expect(slots[0]!.k).toBeGreaterThan(0);
    expect(Number.isFinite(slots[0]!.b0)).toBe(true);
  });

  it('remains finite and bounded under aggressive per-sample frequency/gain modulation', () => {
    let ic1 = 0;
    let ic2 = 0;
    let peak = 0;
    for (let n = 0; n < 2048; n++) {
      const fc = 100 + ((n * 19) % 14000);
      const gain = ((n % 16) - 8) * 1.1;
      const q = 0.5 + (n % 10);
      const { g, k, m0, m1, m2 } = computeCytomicSvfCoeffs(
        { type: n % 3 === 0 ? 'LSC' : n % 3 === 1 ? 'HSC' : 'PK', fc, gain, q },
        sampleRate,
      );
      const a1 = 1 / (1 + g * (g + k));
      const a2 = g * a1;
      const a3 = g * a2;
      const v0 = Math.sin((2 * Math.PI * 1000 * n) / sampleRate) * 0.5;
      const v3 = v0 - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      const y = m0 * v0 + m1 * v1 + m2 * v2;
      expect(Number.isFinite(y)).toBe(true);
      peak = Math.max(peak, Math.abs(y));
    }
    expect(peak).toBeLessThan(20);
  });
});

describe('Phase 2: L/R FR Averaging & Channel Imbalance Warning', () => {
  it('aligns constant channel level offset and averages identically without false warning', () => {
    const baseFn = (hz: number) => 70 + 3 * Math.exp(-Math.pow(Math.log2(hz / 100), 2));
    const left = parseFRText(makeSyntheticFrText(baseFn), { rigType: 'BK-5128', sourceName: 'Test L' });
    const right = parseFRText(
      makeSyntheticFrText((hz) => baseFn(hz) + 3.5),
      { rigType: 'BK-5128', sourceName: 'Test R' },
    );

    const res = averageLeftRightFR(left, right, 'Test IEM');
    expect(res.hasImbalanceWarning).toBe(false);
    expect(res.maxImbalanceDb).toBeLessThan(0.05);
    expect(res.curve.sourceName).toBe('Test IEM');
    expect(res.curve.freqs.length).toBe(left.freqs.length);

    for (let i = 0; i < left.freqs.length; i++) {
      expect(Math.abs(res.curve.spl[i]! - left.spl[i]!)).toBeLessThan(0.05);
    }
  });

  it('flags physical channel imbalance when L/R diverges > 2.5 dB below 4 kHz', () => {
    const baseFn = () => 75;
    const rightDipFn = (hz: number) =>
      75 - 3.6 * Math.exp(-Math.pow(Math.log2(hz / 400) / 0.25, 2));

    const left = parseFRText(makeSyntheticFrText(baseFn), { rigType: 'BK-5128' });
    const right = parseFRText(makeSyntheticFrText(rightDipFn), { rigType: 'BK-5128' });

    const res = averageLeftRightFR(left, right, 'Imbalanced IEM');
    expect(res.hasImbalanceWarning).toBe(true);
    expect(res.maxImbalanceDb).toBeGreaterThan(2.5);
    expect(res.imbalanceFreqHz).toBeGreaterThan(250);
    expect(res.imbalanceFreqHz).toBeLessThan(600);
  });

  it('does not trigger imbalance warning for coupler variance exclusively above 4 kHz', () => {
    const baseFn = () => 75;
    const rightHighPeakFn = (hz: number) =>
      75 + 4.5 * Math.exp(-Math.pow(Math.log2(hz / 9500) / 0.15, 2));

    const left = parseFRText(makeSyntheticFrText(baseFn), { rigType: 'BK-5128' });
    const right = parseFRText(makeSyntheticFrText(rightHighPeakFn), { rigType: 'BK-5128' });

    const res = averageLeftRightFR(left, right, 'Coupler Variance IEM');
    expect(res.hasImbalanceWarning).toBe(false);
    expect(res.maxImbalanceDb).toBeLessThan(0.5);
  });
});

describe('Phase 2: Hardware Quantization & Poweramp EQ JSON Export', () => {
  it('quantizes PEQ to hardware steps and reports honest quantization RMSE & safe preamp', () => {
    const freqs = createLogGrid(20, 20000, 48);
    const filters: PEQFilter[] = [
      { id: '1', enabled: true, type: 'LSC', fc: 84.6, gain: 3.27, q: 0.713 },
      { id: '2', enabled: true, type: 'PK', fc: 2014.3, gain: 2.26, q: 0.846 },
      { id: '3', enabled: true, type: 'HSC', fc: 4812.8, gain: -1.73, q: 0.704 },
    ];

    const qRes = quantizePEQForHardware(
      { preampDb: -3.8, filters },
      freqs,
      { freqStepHz: 1, gainStepDb: 0.5, qStep: 0.1, preampStepDb: 0.5 },
      DEFAULT_SAMPLE_RATE,
    );

    expect(qRes.filters[0]!.fc).toBe(85);
    expect(qRes.filters[0]!.gain).toBe(3.5);
    expect(qRes.filters[0]!.q).toBe(0.7);
    expect(qRes.quantizationRmseDb).toBeGreaterThan(0);
    expect(qRes.quantizationMaxErrorDb).toBeGreaterThanOrEqual(qRes.quantizationRmseDb);
    expect(qRes.preampDb).toBeLessThanOrEqual(0);
    // Floor step of 0.5 dB -> exact multiple of 0.5
    expect(Math.abs((qRes.preampDb * 2) - Math.round(qRes.preampDb * 2))).toBeLessThan(1e-9);
  });

  it('formats valid Poweramp Equalizer JSON array with tone slots and correct filter types', () => {
    const filters: PEQFilter[] = [
      { id: '1', enabled: true, type: 'LSC', fc: 85, gain: 3.0, q: 0.71 },
      { id: '2', enabled: true, type: 'PK', fc: 2000, gain: -2.5, q: 1.4 },
      { id: '3', enabled: true, type: 'HSC', fc: 4800, gain: 2.0, q: 0.71 },
      { id: '4', enabled: false, type: 'PK', fc: 8000, gain: -4.0, q: 6.0 },
    ];

    const jsonStr = formatPowerampEQJson('Moondrop Blessing 3', { preampDb: -3.5, filters });
    const parsed = JSON.parse(jsonStr) as Array<{
      name: string;
      preamp: number;
      parametric: boolean;
      bands: Array<{ type: number; frequency: number; q: number; gain: number }>;
    }>;

    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.name).toBe('Moondrop Blessing 3');
    expect(parsed[0]!.preamp).toBe(-3.5);
    expect(parsed[0]!.parametric).toBe(true);
    // 2 neutral tone slots + 3 enabled filters
    expect(parsed[0]!.bands).toHaveLength(5);
    expect(parsed[0]!.bands[0]!.type).toBe(0);
    expect(parsed[0]!.bands[0]!.gain).toBe(0);
    expect(parsed[0]!.bands[1]!.type).toBe(1);
    expect(parsed[0]!.bands[1]!.gain).toBe(0);
    expect(parsed[0]!.bands[2]!.type).toBe(4); // LSC
    expect(parsed[0]!.bands[3]!.type).toBe(3); // PK
    expect(parsed[0]!.bands[4]!.type).toBe(5); // HSC
  });

  it('builds sanitized Poweramp export filenames', () => {
    expect(buildPowerampFilename('Moondrop Blessing 3', 'full')).toBe(
      'moondrop-blessing-3-penuh-poweramp.json',
    );
    expect(buildPowerampFilename('Truthear Hexa', 'tasteOnly')).toBe(
      'truthear-hexa-laras-poweramp.json',
    );
  });
});

describe('Phase 2: Re-Seat Verification persistence & Web/PWA AudioGuard safety', () => {
  it('preserves reSeatVerified through clampLayerBFilter and validateLayerBFilters', () => {
    const raw = {
      id: 'peak-8200',
      enabled: true,
      type: 'PK' as const,
      kind: 'peak' as const,
      fc: 8200,
      gain: -4.0,
      q: 6.5,
      reSeatVerified: true,
    };

    const clamped = clampLayerBFilter(raw);
    expect(clamped.reSeatVerified).toBe(true);

    const validated = validateLayerBFilters([raw], 'test.layerB');
    expect(validated).toHaveLength(1);
    expect(validated[0]!.reSeatVerified).toBe(true);
  });

  it('keeps native Android AudioGuard completely dormant on Web/PWA', async () => {
    expect(await getNativeAudioRoute()).toBeNull();
    expect(await requestNativeAudioFocus()).toBe(true);
    await expect(abandonNativeAudioFocus()).resolves.toBeUndefined();

    const cleanup = subscribeNativeAudioGuard({
      onBecomingNoisy: () => {},
      onAudioFocusLost: () => {},
      onRouteChanged: () => {},
    });
    expect(() => cleanup()).not.toThrow();
  });
});
