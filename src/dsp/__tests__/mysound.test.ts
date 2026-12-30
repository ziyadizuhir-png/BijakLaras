import { describe, expect, it } from 'vitest';
import type { FRCurve, IEMSessionSnapshot, LayerAState, LayerBFilter, RigType } from '../../types/index.ts';
import {
  buildBaseTarget,
  computeDampenedTarget,
  computeMySound,
  personalTargets,
  smoothPreference,
  computeMySoundLOOCV,
  computeRobustWeightedMean,
  computeUnbiasedWeightedStdDev,
  computeWeightedMedian,
  createLayerBFilter,
  editLayerBFilter,
  createLogGrid,
  DEFAULT_DF_MODIFIER,
  DEFAULT_LAYER_A,
  interpolateLogLinear,
} from '../index.ts';

function makeBaseTarget(rigType: RigType = 'BK-5128'): FRCurve {
  const freqs = createLogGrid();
  const flatDF: FRCurve = {
    freqs,
    spl: new Float64Array(freqs.length),
    ppo: 48,
    rigType,
    sourceName: `Synthetic Flat DF (${rigType})`,
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
  return buildBaseTarget(flatDF, DEFAULT_DF_MODIFIER);
}

function makeSession(params: {
  iemId: string;
  sessionId: string;
  rigType: RigType;
  baseTarget: FRCurve;
  layerA: LayerAState;
  layerB?: LayerBFilter[];
  listeningTrimDb?: number;
  qualityWeight?: number;
  confirmedAt: number;
}): IEMSessionSnapshot {
  // Raw FR matches baseTarget directly so Layer 0 = [] and PersonalDelta = Layer A response (normalized at 1 kHz)
  return {
    iemId: params.iemId,
    sessionId: params.sessionId,
    rigType: params.rigType,
    rawFR: params.baseTarget,
    layer0Filters: [],
    layerA: params.layerA,
    layerB: params.layerB ?? [],
    listeningTrimDb: params.listeningTrimDb,
    qualityWeight: params.qualityWeight ?? 1.0,
    blindVerified: true,
    confirmedAt: params.confirmedAt,
  };
}

describe('My Sound aggregation & Confidence Band engine', () => {
  it('deduplicates at the IEM level: 50 confirmations of IEM-A equal 1 latest confirmation', () => {
    const base = makeBaseTarget('BK-5128');

    const iemASessions50: IEMSessionSnapshot[] = Array.from({ length: 50 }, (_, idx) =>
      makeSession({
        iemId: 'iem-a',
        sessionId: `a-${idx}`,
        rigType: 'BK-5128',
        baseTarget: base,
        // Earlier sessions had wild bass, latest (idx === 49) has +4.0 dB bass
        layerA: { ...DEFAULT_LAYER_A, bass: idx === 49 ? 4.0 : -3.5 },
        confirmedAt: 1000 + idx,
      }),
    );

    const iemB = makeSession({
      iemId: 'iem-b',
      sessionId: 'b-1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 1.0 },
      confirmedAt: 2000,
    });

    const iemC = makeSession({
      iemId: 'iem-c',
      sessionId: 'c-1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 1.0 },
      confirmedAt: 3000,
    });

    const res50 = computeMySound([...iemASessions50, iemB, iemC], 'BK-5128', base);
    const resSingle = computeMySound([iemASessions50[49]!, iemB, iemC], 'BK-5128', base);

    expect(res50.iemCount).toBe(3);
    expect(resSingle.iemCount).toBe(3);

    for (let i = 0; i < res50.mySound.length; i++) {
      expect(res50.mySound[i]).toBeCloseTo(resSingle.mySound[i]!, 10);
      expect(res50.meanDelta[i]).toBeCloseTo(resSingle.meanDelta[i]!, 10);
      expect(res50.stdDev[i]).toBeCloseTo(resSingle.stdDev[i]!, 10);
    }
  });

  it('strictly isolates rigType so IEC-711 data never contaminates BK-5128', () => {
    const base5128 = makeBaseTarget('BK-5128');
    const base711 = makeBaseTarget('IEC-711');

    const s5128 = makeSession({
      iemId: 'iem-5128',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base5128,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.0 },
      confirmedAt: 100,
    });

    const s711 = makeSession({
      iemId: 'iem-711',
      sessionId: 's2',
      rigType: 'IEC-711',
      baseTarget: base711,
      layerA: { ...DEFAULT_LAYER_A, bass: -4.0, treble: 4.0 },
      confirmedAt: 200,
    });

    const resClean = computeMySound([s5128], 'BK-5128', base5128);
    const resMixed = computeMySound([s5128, s711], 'BK-5128', base5128);

    expect(resMixed.iemCount).toBe(1);
    expect(Array.from(resMixed.mySound)).toEqual(Array.from(resClean.mySound));
  });

  it('completely excludes Layer B (Peak & Dip) and listeningTrimDb from My Sound', () => {
    const base = makeBaseTarget('BK-5128');

    const baseSession = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 2.0, vocal: -1.0, treble: 1.5 },
      layerB: [],
      listeningTrimDb: -2.0,
      confirmedAt: 100,
    });

    const alteredSession = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 2.0, vocal: -1.0, treble: 1.5 },
      layerB: [
        createLayerBFilter('peak', 7500, 0, { gain: -6.0, q: 6.0 }),
        createLayerBFilter('dip', 9500, 1, { gain: 3.0, q: 3.0 }),
      ],
      listeningTrimDb: -24.0,
      confirmedAt: 100,
    });

    const r1 = computeMySound([baseSession], 'BK-5128', base);
    const r2 = computeMySound([alteredSession], 'BK-5128', base);

    expect(Array.from(r1.mySound)).toEqual(Array.from(r2.mySound));
    expect(Array.from(r1.meanDelta)).toEqual(Array.from(r2.meanDelta));
  });

  it('assigns high / medium / low confidence bands accurately and dampens new IEM targets', () => {
    const base = makeBaseTarget('BK-5128');

    // Case 1: N = 1 -> all frequencies are 'low' and computeDampenedTarget returns pure baseTarget (factor 0.0)
    const single = computeMySound(
      [
        makeSession({
          iemId: 'iem-1',
          sessionId: 's1',
          rigType: 'BK-5128',
          baseTarget: base,
          layerA: { ...DEFAULT_LAYER_A, bass: 4.0 },
          confirmedAt: 1,
        }),
      ],
      'BK-5128',
      base,
    );
    expect(single.confidence.every((c) => c === 'low')).toBe(true);
    const dampenedSingle = computeDampenedTarget(single);
    for (let i = 0; i < base.spl.length; i++) {
      expect(dampenedSingle.spl[i]).toBeCloseTo(base.spl[i]!, 8);
    }

    // Case 2: N = 3 IEMs with tight agreement in bass (sigma <= 2.0 => high),
    // moderate spread in vocal (2.0 < sigma <= 3.5 => medium),
    // and large spread in treble (sigma > 3.5 => low)
    const s1 = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 3.0, vocal: 3.5, treble: -5.0 },
      confirmedAt: 1,
    });
    const s2 = makeSession({
      iemId: 'iem-2',
      sessionId: 's2',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 3.2, vocal: -3.5, treble: 5.5 },
      confirmedAt: 2,
    });
    const s3 = makeSession({
      iemId: 'iem-3',
      sessionId: 's3',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 2.8, vocal: 3.5, treble: -5.0 },
      confirmedAt: 3,
    });

    const multi = computeMySound([s1, s2, s3], 'BK-5128', base);
    expect(multi.iemCount).toBe(3);

    // Find indices nearest 40 Hz (bass), 2000 Hz (vocal), 15000 Hz (treble)
    const idxForHz = (hz: number) => {
      let best = 0;
      for (let i = 1; i < multi.freqs.length; i++) {
        if (Math.abs(multi.freqs[i]! - hz) < Math.abs(multi.freqs[best]! - hz)) best = i;
      }
      return best;
    };

    const idxBass = idxForHz(40);
    const idxVocal = idxForHz(1800);
    const idxAir = idxForHz(15000);

    expect(multi.confidence[idxBass]).toBe('high');
    expect(multi.confidence[idxVocal]).toBe('medium');
    expect(multi.confidence[idxAir]).toBe('low');

    // Verify dampened target scales delta by 1.0 (high), 0.6 (medium), 0.25 (low when N >= 2)
    const dampened = computeDampenedTarget(multi);
    const at1k = interpolateLogLinear(dampened.freqs, dampened.spl, new Float64Array([1000])).spl[0]!;
    expect(at1k).toBeCloseTo(0, 8);

    const bassDeltaFull = multi.meanDelta[idxBass]!;
    const bassDeltaDamp = dampened.spl[idxBass]! - base.spl[idxBass]!;
    // High confidence preserves ~100% of delta (up to tiny 1 kHz renormalization)
    expect(Math.abs(bassDeltaDamp - bassDeltaFull)).toBeLessThan(0.15);

    const airDeltaFull = multi.meanDelta[idxAir]!;
    const airDeltaDamp = dampened.spl[idxAir]! - base.spl[idxAir]!;
    // Low confidence with N >= 2 dampens delta to ~25%
    expect(Math.abs(airDeltaDamp - 0.25 * airDeltaFull)).toBeLessThan(0.15);
  });

  it('excludes zero-weight sessions [1.0, 0.0, 0.0] from iemCount, N_eff, and high confidence', () => {
    const base = makeBaseTarget('BK-5128');

    const s1 = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 3.0 },
      qualityWeight: 1.0,
      confirmedAt: 1,
    });
    const s2 = makeSession({
      iemId: 'iem-2',
      sessionId: 's2',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 3.0 },
      qualityWeight: 0.0,
      confirmedAt: 2,
    });
    const s3 = makeSession({
      iemId: 'iem-3',
      sessionId: 's3',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 3.0 },
      qualityWeight: 0.0,
      confirmedAt: 3,
    });

    const res = computeMySound([s1, s2, s3], 'BK-5128', base);

    expect(res.iemCount).toBe(1);
    expect(res.effectiveSampleSize).toBeCloseTo(1.0, 6);
    expect(res.profileStatus).toBe('provisional');
    expect(res.confidence.some((c) => c === 'high')).toBe(false);
  });

  it('prevents circular preference learning from unverified or verbatim startingMode=my_sound sessions', () => {
    const base = makeBaseTarget('BK-5128');

    // 1 genuine blind-verified JM-1 anchor session
    const anchor = makeSession({
      iemId: 'iem-anchor',
      sessionId: 's-anchor',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.5 },
      qualityWeight: 1.0,
      confirmedAt: 100,
    });

    // 2 circular sessions seeded from `my_sound` WITHOUT independent verification / deviation
    const circular1: IEMSessionSnapshot = {
      ...makeSession({
        iemId: 'iem-circ-1',
        sessionId: 's-circ-1',
        rigType: 'BK-5128',
        baseTarget: base,
        layerA: { ...DEFAULT_LAYER_A },
        qualityWeight: 0.5,
        confirmedAt: 200,
      }),
      startingMode: 'my_sound',
      blindVerified: false,
    };

    const circular2: IEMSessionSnapshot = {
      ...makeSession({
        iemId: 'iem-circ-2',
        sessionId: 's-circ-2',
        rigType: 'BK-5128',
        baseTarget: base,
        layerA: { ...DEFAULT_LAYER_A, bass: 0.1 }, // accepted virtually verbatim (< 0.5 dB)
        qualityWeight: 1.0,
        confirmedAt: 300,
      }),
      startingMode: 'my_sound',
      blindVerified: true,
    };

    const res = computeMySound([anchor, circular1, circular2], 'BK-5128', base);

    // Circular sessions must NOT inflate verifiedIemCount or unlock High Confidence
    expect(res.verifiedIemCount).toBe(1);
    expect(res.profileStatus).not.toBe('high_confidence');
    expect(res.confidence.some((c) => c === 'high')).toBe(false);
    expect(res.effectiveSampleSize).toBeLessThan(2.5);
  });

  it('uses Huber IRLS robust averaging (seeded by weighted median) so a single outlier IEM cannot pull My Sound off-target', () => {
    // 1. Direct helper checks
    expect(computeWeightedMedian([2.0, 2.2, 1.8, -6.0], [1, 1, 1, 1])).toBeCloseTo(1.9, 6);
    expect(computeWeightedMedian([1.0, 5.0], [3, 1])).toBe(1.0);

    // Tight agreement (residuals <= 1.5 dB) matches exact weighted mean
    expect(computeRobustWeightedMean([3.0, 3.2, 2.8], [1, 1, 1])).toBeCloseTo(3.0, 6);

    // Extreme outlier (-6.0) vs consensus (~2.0): naive mean is 0.0, robust mean stays near consensus (> 1.4 dB)
    const robustOutlier = computeRobustWeightedMean([2.0, 2.2, 1.8, -6.0], [1, 1, 1, 1]);
    expect(robustOutlier).toBeGreaterThan(1.4);
    expect(robustOutlier).toBeLessThan(2.1);

    // 2. Full computeMySound() check with 3 consistent bass-loving IEMs (~+2.5 dB) + 1 divergent outlier (-4.0 dB)
    const base = makeBaseTarget('BK-5128');
    const iem1 = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.5 },
      confirmedAt: 10,
    });
    const iem2 = makeSession({
      iemId: 'iem-2',
      sessionId: 's2',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.7 },
      confirmedAt: 20,
    });
    const iem3 = makeSession({
      iemId: 'iem-3',
      sessionId: 's3',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.3 },
      confirmedAt: 30,
    });
    const outlier = makeSession({
      iemId: 'iem-outlier',
      sessionId: 's4',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: -4.0 },
      confirmedAt: 40,
    });

    const res = computeMySound([iem1, iem2, iem3, outlier], 'BK-5128', base);
    expect(res.iemCount).toBe(4);

    // Inspect low bass (~40 Hz): naive mean would be (2.5+2.7+2.3-4.0)/4 = +0.875 dB;
    // robust averaging stays close to consensus (> +1.7 dB), while stdDev honestly reflects the outlier spread.
    let idx40 = 0;
    for (let i = 1; i < res.freqs.length; i++) {
      if (Math.abs(res.freqs[i]! - 40) < Math.abs(res.freqs[idx40]! - 40)) idx40 = i;
    }
    expect(res.meanDelta[idx40]!).toBeGreaterThan(1.7);
    expect(res.meanDelta[idx40]!).toBeLessThan(2.6);
    expect(res.stdDev[idx40]!).toBeGreaterThan(2.0);
  });

  it('uses Bessel reliability-weight unbiased standard deviation so small-N spread is never underestimated', () => {
    // 1. Direct helper: N=1 => 0; N=2 equal weights (+2, -2) => sqrt(2/1) * 2 = sqrt(8) ≈ 2.8284 dB (not biased 2.0 dB)
    expect(computeUnbiasedWeightedStdDev([2.0], [1.0])).toBe(0);
    expect(computeUnbiasedWeightedStdDev([2.0, -2.0], [1.0, 1.0])).toBeCloseTo(Math.SQRT2 * 2.0, 6);

    // 2. Full computeMySound with 2 equal-weight IEMs separated by 4.0 dB in sub-bass
    const base = makeBaseTarget('BK-5128');
    const sA = makeSession({
      iemId: 'iem-a',
      sessionId: 'sa',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: 2.0 },
      confirmedAt: 1,
    });
    const sB = makeSession({
      iemId: 'iem-b',
      sessionId: 'sb',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { ...DEFAULT_LAYER_A, bass: -2.0 },
      confirmedAt: 2,
    });

    const res = computeMySound([sA, sB], 'BK-5128', base);
    // At 20 Hz, deltas are ≈ +2.0 and -2.0 dB -> unbiased stdDev should be ~2.8 dB (> 2.5 dB, not biased 2.0 dB)
    expect(res.stdDev[0]!).toBeGreaterThan(2.5);
    expect(res.stdDev[0]!).toBeCloseTo(Math.SQRT2 * 2.0, 0);
  });

  it('Phase 0: normalizes legacy positive qualityWeight (0.25/0.5) to 1.0 so old sessions are never penalized after Blind A/B decoupling', () => {
    const base = makeBaseTarget('BK-5128');
    const sessions = [1, 2, 3, 4, 5].map((idx) =>
      makeSession({
        iemId: `iem-leg-${idx}`,
        sessionId: `s-leg-${idx}`,
        rigType: 'BK-5128',
        baseTarget: base,
        layerA: { ...DEFAULT_LAYER_A, bass: 2.0 },
        // First two sessions carry legacy pre-P1 skipped Blind A/B weights
        qualityWeight: idx <= 2 ? 0.25 : 1.0,
        confirmedAt: 1000 + idx,
      }),
    );

    const res = computeMySound(sessions, 'BK-5128', base);
    expect(res.iemCount).toBe(5);
    expect(res.effectiveSampleSize).toBeCloseTo(5.0, 6);
    expect(res.verifiedIemCount).toBe(5);
    expect(res.profileStatus).toBe('high_confidence');
  });

  it('Phase 0: computeMySoundLOOCV reports accurate cross-IEM prediction RMSE and flags single-IEM fit outliers', () => {
    const base = makeBaseTarget('BK-5128');
    const consistent = [1, 2, 3, 4].map((idx) =>
      makeSession({
        iemId: `iem-cv-${idx}`,
        sessionId: `s-cv-${idx}`,
        rigType: 'BK-5128',
        baseTarget: base,
        layerA: { bass: 2.5 + (idx % 2) * 0.2, vocal: -0.5, treble: 0.5 },
        confirmedAt: 100 + idx,
      }),
    );
    const badSealOutlier = makeSession({
      iemId: 'iem-bad-seal',
      sessionId: 's-bad-seal',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: -5.5, vocal: 3.0, treble: -4.0 },
      confirmedAt: 200,
    });

    const loocv = computeMySoundLOOCV([...consistent, badSealOutlier], 'BK-5128', base);
    expect(loocv.foldCount).toBe(5);
    expect(loocv.outlierIemId).toBe('iem-bad-seal');
    expect(loocv.maxRmseDb).toBeGreaterThan(2.5);
    const nonOutlierFolds = loocv.folds.filter((f) => f.iemId !== 'iem-bad-seal');
    for (const fold of nonOutlierFolds) {
      expect(fold.predictionRmseDb).toBeLessThan(1.3);
      expect(fold.predictionRmseDb).toBeLessThan(loocv.maxRmseDb * 0.5);
    }
  });
});

describe('transferable preference', () => {
  const base = makeBaseTarget();
  const session = makeSession({
    iemId: 'a',
    sessionId: 'a',
    rigType: 'BK-5128',
    baseTarget: base,
    layerA: DEFAULT_LAYER_A,
    confirmedAt: 1,
  });
  it('does not learn residual device peaks when all controls are neutral', () => {
    const rawFR = { ...base, spl: base.spl.map((v, i) => v + (base.freqs[i]! > 12000 ? 8 : 0)) };
    const t = personalTargets([{ ...session, rawFR }], 'BK-5128', base, 48000);
    expect(Math.max(...t.realized.meanDelta)).toBeGreaterThan(7);
    expect(Math.max(...t.smooth.meanDelta.map(Math.abs))).toBeLessThan(1e-8);
  });
  function peakSession(id: string, fc: number, verified = false, gain = -4) {
    const filter = createLayerBFilter('peak', fc, 0, { gain, q: 10 });
    return { ...session, iemId: id, sessionId: id, layerB: [{ ...filter, reSeatVerified: verified }] };
  }

  it('requires a fresh re-seat after changing the frequency, gain or Q', () => {
    const peak = peakSession('a',6300,true).layerB[0]!;
    for (const patch of [{ fc: 7100 }, { gain: -2 }, { q: 5 }]) {
      expect(editLayerBFilter(peak, patch).reSeatVerified).toBe(false);
    }
    expect(editLayerBFilter(peak, { enabled: false }).reSeatVerified).toBe(true);
  });

  function transfer(sessions: IEMSessionSnapshot[]) {
    const { smooth, patterns } = personalTargets(sessions, 'BK-5128', base, 48000);
    const target = computeDampenedTarget(smooth);
    const cut = Math.min(...target.spl.map((v,i) => v - base.spl[i]!));
    return { cut, smooth, pattern: patterns[0]! };
  }

  it('keeps unverified treble in My Sound but out of AutoEQ even with high tonal confidence', () => {
    const pair = [peakSession('a', 6300), peakSession('b', 6400)];
    const extra = ['c','d','e'].map(iemId => ({ ...session, iemId }));
    for (const group of [pair, [...pair, ...extra]]) {
      const { smooth, pattern, cut } = transfer(group);
      expect(Math.min(...smooth.meanDelta)).toBeLessThan(-1);
      expect(cut).toBeCloseTo(0, 8);
      expect(pattern).toMatchObject({ count: 2, verifiedCount: 0, eligible: group.length, autoEqWeight: 0 });
    }
    expect(transfer([peakSession('a', 5950, true), peakSession('b', 6000)]).cut).toBeCloseTo(0, 8);
  });

  it('uses independent re-seated votes and only counts IEMs covering the peak range', () => {
    const a = peakSession('a', 6300, true), b = peakSession('b', 6400, true);
    const pair = transfer([a,b]);
    expect(pair.cut).toBeLessThan(-0.5);
    expect(pair.pattern.verifiedCount).toBe(2);
    const more = transfer([a,b,peakSession('c', 6350, true)]);
    expect(more.cut).toBeLessThan(pair.cut);
    const fewer = transfer([a,b,...['c','d','e'].map(iemId => ({ ...session, iemId }))]);
    expect(fewer.cut).toBeCloseTo(pair.cut * 2/5, 6);
    const partial = { ...session, iemId: 'z', rawFR: { ...base, maxMeasuredHz: 5000 } };
    expect(transfer([a,b,partial]).cut).toBeCloseTo(pair.cut, 6);
    expect(transfer([a,b,peakSession('c', 6350, false, -8)]).cut).toBeCloseTo(pair.cut * 2/3, 6);
    expect(transfer([{ ...a, layerB: [...a.layerB,...a.layerB] }, peakSession('b',6400)]).cut).toBeCloseTo(0,8);
    expect(transfer([a,{ ...b, startingMode: 'mySound' }]).cut).toBeCloseTo(0,8);
  });

  it('allows conservative provisional cuts below 6 kHz separately from tonal confidence', () => {
    const pair = transfer([peakSession('a',3100),peakSession('b',3200)]);
    expect(pair.cut).toBeLessThan(0);
    expect(pair.cut).toBeCloseTo(Math.min(...pair.smooth.meanDelta) * 0.25, 6);
  });

  it('keeps Layer 0 spread in Realized and tonal spread in Raw and Smooth', () => {
    const rawFR = { ...base, spl: base.spl.map((v,i) => v + (base.freqs[i]! > 5000 ? 8 : 0)) };
    const t = personalTargets([session,{ ...session, iemId: 'b', rawFR }], 'BK-5128', base, 48000);
    expect(Math.max(...t.realized.stdDev)).toBeGreaterThan(5);
    expect(Math.max(...t.raw.stdDev)).toBeCloseTo(0);
    expect(Math.max(...t.smooth.stdDev)).toBeCloseTo(0);
  });

  it('averages matching peak cuts once across IEMs before smoothing', () => {
    const a = { ...session, layerB: [createLayerBFilter('peak', 6300, 0, { gain: -3, q: 10 })] };
    const b = {
      ...session,
      iemId: 'b',
      layerB: [createLayerBFilter('peak', 6400, 0, { gain: -4, q: 10 })],
    };
    expect(personalTargets([a, a], 'BK-5128', base, 48000).patterns).toHaveLength(0);
    const t = personalTargets([a, b], 'BK-5128', base, 48000);
    expect(t.patterns).toMatchObject([{ low: 6300, high: 6400, kind: 'peak', count: 2, applied: true }]);
    expect(Math.min(...t.raw.meanDelta)).toBeLessThan(-3);
    expect(Math.min(...t.raw.meanDelta)).toBeGreaterThan(-3.51);
    expect(Math.min(...t.smooth.meanDelta)).toBeLessThan(-1);
    expect(Math.min(...t.realized.meanDelta)).toBeCloseTo(0);
    const refit = personalTargets([a,b], 'BK-5128', base, 48000, a.layerB);
    expect(Math.min(...refit.smooth.meanDelta)).toBeCloseTo(0);
    const twice = {...a, layerB:[...a.layerB,...a.layerB]};
    expect(personalTargets([twice,b], 'BK-5128', base, 48000).raw.meanDelta).toEqual(t.raw.meanDelta);
    expect(
      personalTargets([a, b], 'IEC-711', makeBaseTarget('IEC-711'), 48000).patterns,
    ).toHaveLength(0);
  });
  it('excludes separated, disabled and unsupported peaks and leaves dips local', () => {
    const make = (id:string, fc:number, kind:'peak'|'dip'='peak', enabled=true) => ({
      ...session, iemId:id, layerB:[{...createLayerBFilter(kind,fc,0,{gain:kind==='peak'?-4:2,q:8}), enabled}],
    });
    const a=make('a',6200);
    for(const b of [make('b',7400),make('b',6400,'peak',false),
      {...make('b',6400),rawFR:{...base,maxMeasuredHz:5000}}, {...make('b',6400),qualityWeight:0}]) {
      expect(personalTargets([a,b],'BK-5128',base,48000).patterns).toHaveLength(0);
    }
    const dip=personalTargets([make('a',6200,'dip'),make('b',6300,'dip')],'BK-5128',base,48000);
    expect(dip.patterns[0]?.applied).toBe(false);
    expect(Math.max(...dip.smooth.meanDelta.map(Math.abs))).toBeLessThan(1e-8);
  });
  it('attenuates a narrow spike and preserves the reference and coverage limit', () => {
    const x = base.freqs.map((_, i) => (i === 400 ? 8 : 0));
    const result = smoothPreference(
      base.freqs,
      x,
      Array.from(x, (_, i) => i < 410),
    );
    expect(result[400]).toBeLessThan(1);
    expect(result[400]).toBeGreaterThan(0);
    expect(result[410]).toBe(0);
    expect(interpolateLogLinear(base.freqs, result, Float64Array.of(1000)).spl[0]).toBeCloseTo(
      0,
      8,
    );
  });
});
