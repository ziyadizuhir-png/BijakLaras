import { describe, expect, it } from 'vitest';
import {
  buildConsolidationSignature,
  clearConsolidationCache,
  computeMySound,
  consolidatePEQ,
  createLogGrid,
  DEFAULT_LAYER_A,
  EXPORT_HARDWARE_PRESETS,
  sanitizeExportConstraints,
} from '../index.ts';
import { analyzeSmartLoopsFromMono } from '../../audio/smartLoopMath.ts';
import type { FRCurve, IEMSessionSnapshot, LayerAState, PEQFilter } from '../../types/index.ts';

function makeFlatCurve(
  freqs: Float64Array,
  minMeasuredHz = 20,
  maxMeasuredHz = 20000,
): FRCurve {
  return {
    freqs: new Float64Array(freqs),
    spl: new Float64Array(freqs.length),
    ppo: 48,
    rigType: 'BK-5128',
    sourceName: 'synthetic',
    normalizedAtHz: 1000,
    extrapolatedLow: minMeasuredHz > 20,
    extrapolatedHigh: maxMeasuredHz < 20000,
    minMeasuredHz,
    maxMeasuredHz,
  };
}

function makeSession(
  iemId: string,
  freqs: Float64Array,
  layerA: LayerAState,
  minMeasuredHz = 20,
  maxMeasuredHz = 20000,
): IEMSessionSnapshot {
  return {
    iemId,
    sessionId: `sess-${iemId}`,
    rigType: 'BK-5128',
    rawFR: makeFlatCurve(freqs, minMeasuredHz, maxMeasuredHz),
    layer0Filters: [],
    layerA,
    layerB: [],
    qualityWeight: 1.0,
    blindVerified: false,
    startingMode: 'ief2025',
    confirmedAt: 1700000000000,
  };
}

function nearestIndex(freqs: Float64Array, targetHz: number): number {
  let bestIdx = 0;
  let bestErr = Infinity;
  for (let i = 0; i < freqs.length; i++) {
    const err = Math.abs((freqs[i] ?? 0) - targetHz);
    if (err < bestErr) {
      bestErr = err;
      bestIdx = i;
    }
  }
  return bestIdx;
}

describe('MVIP Audit Fixes — My Sound Coverage-Aware Confidence', () => {
  it('never reports medium/high confidence outside measured FR bounds (e.g. > 10 kHz)', () => {
    const freqs = createLogGrid();
    const baseTarget = makeFlatCurve(freqs, 20, 20000);
    const layerA: LayerAState = { bass: 2.0, vocal: 0.5, treble: 1.5 };

    // 3 independent IEMs all truncated at 10,000 Hz
    const sessions: IEMSessionSnapshot[] = [
      makeSession('iem-a', freqs, layerA, 20, 10000),
      makeSession('iem-b', freqs, layerA, 20, 10000),
      makeSession('iem-c', freqs, layerA, 20, 10000),
    ];

    const result = computeMySound(sessions, 'BK-5128', baseTarget, 48000);

    const idx60 = nearestIndex(freqs, 60);
    const idx1k = nearestIndex(freqs, 1000);
    const idx8k = nearestIndex(freqs, 8000);
    const idx14k = nearestIndex(freqs, 14000);
    const idx18k = nearestIndex(freqs, 18000);

    expect(result.confidence[idx60]).toBe('high');
    expect(result.confidence[idx1k]).toBe('high');
    expect(result.confidence[idx8k]).toBe('high');

    // Beyond 10 kHz: zero measured coverage -> must be 'low' with 0 dB delta and 0 stdDev
    expect(result.confidence[idx14k]).toBe('low');
    expect(result.confidence[idx18k]).toBe('low');
    expect(result.meanDelta[idx14k]).toBe(0);
    expect(result.stdDev[idx14k]).toBe(0);
  });

  it('evaluates per-bin coverage count when only 1 of 3 IEMs covers 14 kHz', () => {
    const freqs = createLogGrid();
    const baseTarget = makeFlatCurve(freqs, 20, 20000);
    const layerA: LayerAState = { bass: 1.5, vocal: 0, treble: -1.0 };

    const sessions: IEMSessionSnapshot[] = [
      makeSession('iem-1', freqs, layerA, 20, 10000),
      makeSession('iem-2', freqs, layerA, 20, 10000),
      makeSession('iem-3', freqs, layerA, 20, 20000),
    ];

    const result = computeMySound(sessions, 'BK-5128', baseTarget, 48000);

    const idx1k = nearestIndex(freqs, 1000);
    const idx14k = nearestIndex(freqs, 14000);

    expect(result.confidence[idx1k]).toBe('high');
    // Only 1 session covers 14 kHz (covNEff = 1.0 < 1.8) -> must stay 'low'
    expect(result.confidence[idx14k]).toBe('low');
  });
});

describe('MVIP Audit Fixes — Smart Loop Vocal Pure-Sine Guard', () => {
  it('suppresses pure-sine false positives (both bin-centered and off-bin) to vocal.score < 0.15', () => {
    const sr = 48000;
    const durSec = 14;
    const n = sr * durSec;

    for (const freqHz of [1000, 1037]) {
      const mono = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        mono[i] = 0.5 * Math.sin((2 * Math.PI * freqHz * i) / sr);
      }
      const res = analyzeSmartLoopsFromMono(mono, sr);
      expect(res.segments.vocal.score).toBeLessThan(0.15);
    }
  });

  it('prefers modulated multi-harmonic vocal segments decisively over a steady 1 kHz sine', () => {
    const sr = 48000;
    const durSec = 28;
    const n = sr * durSec;
    const mono = new Float32Array(n);

    // [0..14 s]: steady pure 1 kHz sine tone
    for (let i = 0; i < 14 * sr; i++) {
      mono[i] = 0.45 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }

    // [14..28 s]: expressive multi-harmonic vocal-like formant stack with syllabic modulation
    const harmonics = [520, 780, 1040, 1300, 1560, 1820, 2340, 2860];
    for (let i = 14 * sr; i < n; i++) {
      const t = i / sr;
      // Syllabic phrasing (~1.1 Hz envelope) so 0.5 s hop frames capture real vocal dynamics
      const env = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * 0.7 * t), 2);
      let s = 0;
      for (let h = 0; h < harmonics.length; h++) {
        s += Math.sin(2 * Math.PI * harmonics[h]! * t) / harmonics.length;
      }
      mono[i] = 0.75 * env * s;
    }

    const res = analyzeSmartLoopsFromMono(mono, sr);
    expect(res.segments.vocal.startSec).toBeGreaterThanOrEqual(13.0);
    expect(res.segments.vocal.score).toBeGreaterThan(0.55);
  });
});

describe('MVIP Audit Fixes — CrinEar Protocol Micro (8-Band) Preset & Whole-dB Preamp', () => {
  it('enforces 8-band ceiling, [-10, +10] dB gain, Q in [0.1, 10], and downward-floored integer preamp', () => {
    clearConsolidationCache();
    const freqs = createLogGrid();
    const layer0: PEQFilter[] = [
      { id: 'l0-1', type: 'PK', fc: 60, gain: 4.5, q: 0.9, enabled: true },
      { id: 'l0-2', type: 'PK', fc: 220, gain: -3.2, q: 1.2, enabled: true },
      { id: 'l0-3', type: 'PK', fc: 850, gain: 2.8, q: 1.4, enabled: true },
      { id: 'l0-4', type: 'PK', fc: 2400, gain: -4.1, q: 1.8, enabled: true },
      { id: 'l0-5', type: 'PK', fc: 5200, gain: 3.4, q: 2.5, enabled: true },
      { id: 'l0-6', type: 'PK', fc: 8200, gain: -5.5, q: 3.2, enabled: true },
      { id: 'l0-7', type: 'HSC', fc: 11500, gain: 2.2, q: 0.707, enabled: true },
    ];
    const layerA: LayerAState = { bass: 3.5, vocal: 1.5, treble: 2.0 };

    const protoResult = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.protocolMicro8,
    });

    const stdResult = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.standard10,
    });

    expect(protoResult.maxBands).toBe(8);
    expect(protoResult.filters.length).toBeLessThanOrEqual(8);
    for (const f of protoResult.filters) {
      expect(f.gain).toBeGreaterThanOrEqual(-10.0);
      expect(f.gain).toBeLessThanOrEqual(10.0);
      expect(f.q).toBeGreaterThanOrEqual(0.1);
      expect(f.q).toBeLessThanOrEqual(10.0);
    }

    // Whole-dB integer preamp floored strictly downward (never higher than safe 0.1 dB preamp)
    expect(protoResult.preampDb).toBeLessThan(0);
    expect(Math.abs(protoResult.preampDb - Math.round(protoResult.preampDb))).toBeLessThan(1e-9);

    // Same filters with 0.1 dB step vs 1.0 dB step must floor downward (wholeDb <= tenthDb)
    const customTenth = consolidatePEQ({
      layer0Filters: layer0,
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      constraints: {
        ...EXPORT_HARDWARE_PRESETS.protocolMicro8,
        presetId: 'custom',
        preampStepDb: 0.1,
      },
    });
    expect(protoResult.preampDb).toBeLessThanOrEqual(customTenth.preampDb + 1e-9);
    expect(customTenth.preampDb - protoResult.preampDb).toBeLessThan(1.0 + 1e-9);

    // Distinct cache signatures between presets and preamp steps
    const sigProto = buildConsolidationSignature({
      layer0Filters: layer0,
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.protocolMicro8,
    });
    const sigStd = buildConsolidationSignature({
      layer0Filters: layer0,
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      constraints: EXPORT_HARDWARE_PRESETS.standard10,
    });
    expect(sigProto).not.toBe(sigStd);
    expect(stdResult.maxBands).toBe(10);
  });

  it('preserves protocolMicro8 presetId and defaults preampStepDb to 1.0 in sanitizeExportConstraints', () => {
    const sanitized = sanitizeExportConstraints({
      presetId: 'protocolMicro8',
      maxBands: 8,
      allowShelves: true,
      minGain: -10,
      maxGain: 10,
      minQ: 0.1,
      maxQ: 10,
    });
    expect(sanitized.presetId).toBe('protocolMicro8');
    expect(sanitized.preampStepDb).toBe(1.0);

    const flat = sanitizeExportConstraints(EXPORT_HARDWARE_PRESETS.standard10);
    expect(flat.presetId).toBe('standard10');
    expect(flat.preampStepDb).toBe(0.1);
    expect(DEFAULT_LAYER_A.bass).toBe(0);
  });
});
