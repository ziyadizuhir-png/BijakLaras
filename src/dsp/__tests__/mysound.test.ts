import { describe, expect, it } from 'vitest';
import type { FRCurve, IEMSessionSnapshot, LayerAState, LayerBFilter, RigType } from '../../types/index.ts';
import {
  buildBaseTarget,
  computeDampenedTarget,
  computeMySound,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_JM1_MODIFIER,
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
  return buildBaseTarget(flatDF, DEFAULT_JM1_MODIFIER);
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
      layerA: { ...DEFAULT_LAYER_A, bass: -4.0, air: 4.0 },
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
      layerA: { bass: 2.0, tilt: 0.5, vocal: -1.0, air: 1.5 },
      layerB: [],
      listeningTrimDb: -2.0,
      confirmedAt: 100,
    });

    const alteredSession = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 2.0, tilt: 0.5, vocal: -1.0, air: 1.5 },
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
    // and large spread in air (sigma > 3.5 => low)
    const s1 = makeSession({
      iemId: 'iem-1',
      sessionId: 's1',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 3.0, tilt: 0, vocal: 3.5, air: 4.5 },
      confirmedAt: 1,
    });
    const s2 = makeSession({
      iemId: 'iem-2',
      sessionId: 's2',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 3.2, tilt: 0, vocal: -2.0, air: -4.5 },
      confirmedAt: 2,
    });
    const s3 = makeSession({
      iemId: 'iem-3',
      sessionId: 's3',
      rigType: 'BK-5128',
      baseTarget: base,
      layerA: { bass: 2.8, tilt: 0, vocal: 3.5, air: 4.5 },
      confirmedAt: 3,
    });

    const multi = computeMySound([s1, s2, s3], 'BK-5128', base);
    expect(multi.iemCount).toBe(3);

    // Find indices nearest 40 Hz (bass), 2500 Hz (vocal), 15000 Hz (air)
    const idxForHz = (hz: number) => {
      let best = 0;
      for (let i = 1; i < multi.freqs.length; i++) {
        if (Math.abs(multi.freqs[i]! - hz) < Math.abs(multi.freqs[best]! - hz)) best = i;
      }
      return best;
    };

    const idxBass = idxForHz(40);
    const idxVocal = idxForHz(2500);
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
});
