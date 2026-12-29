import { describe, expect, it } from 'vitest';
import type { ConfidenceLevel, FRCurve, MySoundResult } from '../../../types/index.ts';
import { createLogGrid } from '../../../dsp/index.ts';
import { computeTargetChecksum } from '../../../db/targetHash.ts';
import {
  computeYBounds,
  dbToY,
  findNearestFreqIndex,
  freqToX,
  xToFreq,
} from '../../../components/logFrMath.ts';
import { detectBaselineMismatch, summarizeMySound } from '../summaryMath.ts';

describe('logFrMath pure Canvas coordinate helpers', () => {
  it('round-trips xToFreq(freqToX(f)) accurately across 20 Hz-20 kHz', () => {
    const width = 400;
    for (const hz of [20, 50, 100, 315, 1000, 3200, 8000, 16000, 20000]) {
      const x = freqToX(hz, width);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(width);
      expect(xToFreq(x, width)).toBeCloseTo(hz, 6);
    }
  });

  it('computes clean Y bounds for delta and full modes and maps dbToY accurately', () => {
    expect(computeYBounds([new Float64Array([-2, 0, 3])], 'delta')).toEqual([-8, 8]);
    const expandedDelta = computeYBounds([new Float64Array([-10, 11])], 'delta');
    expect(expandedDelta[0]).toBeLessThanOrEqual(-12);
    expect(expandedDelta[1]).toBeGreaterThanOrEqual(12);

    const fullBounds = computeYBounds([new Float64Array([-4, 0, 11.2])], 'full');
    expect(Math.abs(fullBounds[0] % 5)).toBe(0);
    expect(Math.abs(fullBounds[1] % 5)).toBe(0);
    expect(fullBounds[0]).toBeLessThan(-4);
    expect(fullBounds[1]).toBeGreaterThan(11.2);

    expect(dbToY(8, 200, -8, 8)).toBeCloseTo(0, 8);
    expect(dbToY(0, 200, -8, 8)).toBeCloseTo(100, 8);
    expect(dbToY(-8, 200, -8, 8)).toBeCloseTo(200, 8);
  });

  it('finds the nearest log-frequency bin via binary search', () => {
    const freqs = createLogGrid();
    const idx1k = findNearestFreqIndex(freqs, 1000);
    expect(Math.abs(freqs[idx1k]! - 1000)).toBeLessThan(15);
    expect(findNearestFreqIndex(freqs, 10)).toBe(0);
    expect(findNearestFreqIndex(freqs, 25000)).toBe(freqs.length - 1);
  });
});

describe('My Sound Bahasa Melayu summary & baseline mismatch detection', () => {
  function makeSyntheticMySound(deltaFn: (hz: number) => number, iemCount = 3): MySoundResult {
    const freqs = createLogGrid();
    const baseTarget = new Float64Array(freqs.length);
    const meanDelta = new Float64Array(freqs.length);
    const stdDev = new Float64Array(freqs.length).fill(1.0);
    const mySound = new Float64Array(freqs.length);
    const confidence: ConfidenceLevel[] = new Array<ConfidenceLevel>(freqs.length).fill(
      iemCount >= 3 ? 'high' : 'low',
    );

    for (let i = 0; i < freqs.length; i++) {
      const d = deltaFn(freqs[i]!);
      meanDelta[i] = d;
      mySound[i] = d;
    }

    return {
      rigType: 'BK-5128',
      iemCount,
      effectiveSampleSize: iemCount,
      totalWeight: iemCount,
      verifiedIemCount: iemCount,
      profileStatus: iemCount >= 3 ? 'high_confidence' : iemCount >= 2 ? 'verified' : 'provisional',
      freqs,
      baseTarget,
      meanDelta,
      stdDev,
      mySound,
      confidence,
    };
  }

  it('generates natural Bahasa Melayu descriptors for bass-boosted, warm, bright, and neutral profiles', () => {
    const bassBoosted = summarizeMySound(
      makeSyntheticMySound((hz) => (hz <= 160 ? 3.2 : 0), 3),
    );
    expect(bassBoosted.regions.find((r) => r.key === 'bass')?.descriptor).toBe('lebih padat');
    expect(bassBoosted.headline).toContain('lebih padat');
    expect(bassBoosted.caveat).toBeNull();

    const warmBright = summarizeMySound(
      makeSyntheticMySound((hz) => (hz >= 250 && hz <= 1200 ? 1.5 : hz >= 6000 ? -3.0 : 0), 2),
    );
    expect(warmBright.regions.find((r) => r.key === 'mid')?.descriptor).toBe('sedikit hangat');
    expect(warmBright.regions.find((r) => r.key === 'air')?.descriptor).toBe('lebih lembut');
    expect(warmBright.caveat).not.toBeNull();

    const neutral = summarizeMySound(makeSyntheticMySound(() => 0.1, 3));
    expect(neutral.regions.every((r) => r.descriptor === 'neutral')).toBe(true);
    expect(neutral.headline).toMatch(/rujukan IEF 2025/i);
  });

  it('counts sessions whose targetChecksum differs from the active rig target', () => {
    const res = detectBaselineMismatch(
      [
        { targetChecksum: '1111aaaa' },
        { targetChecksum: '2222bbbb' },
        { targetChecksum: '1111aaaa' },
        { targetChecksum: null },
      ],
      '1111aaaa',
    );
    expect(res).toEqual({ mismatchCount: 1, totalCount: 4 });
  });
});

describe('computeTargetChecksum', () => {
  it('is deterministic and sensitive to SPL or targetKind changes', () => {
    const freqs = createLogGrid();
    const curveA: FRCurve = {
      freqs,
      spl: new Float64Array(freqs.length).fill(0),
      ppo: 48,
      rigType: 'BK-5128',
      normalizedAtHz: 1000,
      extrapolatedLow: false,
      extrapolatedHigh: false,
    };
    const curveB: FRCurve = {
      ...curveA,
      spl: Float64Array.from(curveA.spl, (v, i) => (i === 50 ? v + 0.5 : v)),
    };

    const h1 = computeTargetChecksum(curveA, 'final_base_target');
    const h1Repeat = computeTargetChecksum(curveA, 'final_base_target');
    const hRaw = computeTargetChecksum(curveA, 'raw_df');
    const hChanged = computeTargetChecksum(curveB, 'final_base_target');

    expect(h1).toHaveLength(8);
    expect(h1).toBe(h1Repeat);
    expect(h1).not.toBe(hRaw);
    expect(h1).not.toBe(hChanged);
  });
});
