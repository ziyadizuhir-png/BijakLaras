import { describe, expect, it } from 'vitest';
import type { FRCurve, IEMSessionSnapshot, LayerAState, LayerBFilter, PEQFilter } from '../../types/index.ts';
import { buildRoutingSnapshot } from '../../audio/math.ts';
import {
  biquadCoeffs,
  buildIntendedTarget,
  cascadeMagnitudeDb,
  clearConsolidationCache,
  computeBaseResponseAcrossBand,
  computeMySound,
  consolidatePEQ,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  editLayerBFilter,
  fitAutoEQ,
  isLayerBFilterStale,
  layerAToFilters,
  peakAudit,
} from '../index.ts';
import { auditSerialized } from '../exportAudit.ts';
import { referenceDb } from '../reference.ts';

function assertStable(filters: readonly PEQFilter[], sampleRate: number): void {
  for (const f of filters) {
    const c = biquadCoeffs(f, sampleRate);
    for (const v of [c.b0, c.b1, c.b2, c.a0, c.a1, c.a2]) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(Math.abs(c.a2)).toBeLessThan(1);
    expect(1 + c.a1 + c.a2).toBeGreaterThan(0);
    expect(1 - c.a1 + c.a2).toBeGreaterThan(0);
  }
}

function makeCurve(
  freqs: Float64Array,
  spl: Float64Array,
  opts: Partial<Pick<FRCurve, 'rigType' | 'minMeasuredHz' | 'maxMeasuredHz' | 'sourceName'>> = {},
): FRCurve {
  const minMeasuredHz = opts.minMeasuredHz ?? freqs[0]!;
  const maxMeasuredHz = opts.maxMeasuredHz ?? freqs[freqs.length - 1]!;
  return {
    freqs: new Float64Array(freqs),
    spl: new Float64Array(spl),
    ppo: 48,
    rigType: opts.rigType ?? 'BK-5128',
    sourceName: opts.sourceName ?? 'synthetic',
    normalizedAtHz: 1000,
    extrapolatedLow: minMeasuredHz > freqs[0]!,
    extrapolatedHigh: maxMeasuredHz < freqs[freqs.length - 1]!,
    minMeasuredHz,
    maxMeasuredHz,
  };
}

function gaussianRaw(
  freqs: Float64Array,
  terms: ReadonlyArray<readonly [center: number, amp: number, sigmaOct: number]>,
): FRCurve {
  const spl = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i]!;
    let sum = 0;
    for (const [c, a, s] of terms) {
      sum += a * Math.exp(-0.5 * (Math.log2(f / c) / s) ** 2);
    }
    spl[i] = sum;
  }
  return makeCurve(freqs, spl, { sourceName: 'fixture' });
}

describe('Batch 10.1 — Layer 0/A/B separation, edge controls & duplicate prevention', () => {
  const freqs = createLogGrid();
  const flatTarget = makeCurve(freqs, new Float64Array(freqs.length));

  it('keeps identity/flat inputs at zero filters and 0 dB preamp', () => {
    clearConsolidationCache();
    const l0 = fitAutoEQ(flatTarget, flatTarget, { sampleRate: 48000 });
    expect(l0.every((f) => Math.abs(f.gain) < 1e-6)).toBe(true);
    const fit = consolidatePEQ({
      layer0Filters: l0,
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [],
      freqs,
      mode: 'full',
      sampleRate: 48000,
      joint: { raw: flatTarget, target: flatTarget },
    });
    expect(fit.bandCount).toBe(0);
    expect(fit.preampDb).toBe(0);
  });

  it('recovers exact inverse (biquad exact, PK 1 kHz intended target, and PK 100 Hz full-band)', () => {
    const bump: PEQFilter = { id: 'bump', type: 'PK', enabled: true, fc: 1000, gain: 4, q: 2 };
    const exactInv: PEQFilter = { id: 'inv', type: 'PK', enabled: true, fc: 1000, gain: -4, q: 2 };
    const exactSum = referenceDb([bump, exactInv], freqs, 48000);
    expect(Math.max(...exactSum.map(Math.abs))).toBeLessThan(1e-11);

    const raw = makeCurve(freqs, cascadeMagnitudeDb([bump], freqs, 48000));
    const l0 = fitAutoEQ(raw, flatTarget, { sampleRate: 48000 });
    assertStable(l0, 48000);
    const bumpAt = referenceDb([bump], Float64Array.of(200, 1000), 48000);
    const l0At = referenceDb(l0, Float64Array.of(200, 1000), 48000);
    expect(l0At[1]! - l0At[0]!).toBeCloseTo(-(bumpAt[1]! - bumpAt[0]!), 1);
    const l0Passband = Array.from(referenceDb(l0, freqs, 48000)).flatMap((v, i) =>
      freqs[i]! <= 5000 ? [v + raw.spl[i]!] : [],
    );
    expect(Math.max(...l0Passband) - Math.min(...l0Passband)).toBeLessThan(0.15);

    const intent = buildIntendedTarget({ raw, target: flatTarget }, DEFAULT_LAYER_A, [], 48000)!;
    clearConsolidationCache();
    const fit = consolidatePEQ({
      layer0Filters: l0,
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [],
      freqs,
      mode: 'full',
      sampleRate: 48000,
      joint: { raw, target: flatTarget },
    });
    assertStable(fit.filters, 48000);
    expect(fit.allocationStrategy).toBe('joint');
    const jointAt = referenceDb(fit.filters, Float64Array.of(200, 1000), 48000);
    expect(jointAt[1]! - jointAt[0]!).toBeCloseTo(-(bumpAt[1]! - bumpAt[0]!), 1);
    expect(fit.rmseDb).toBeLessThan(0.08);
    expect(fit.maxErrorDb).toBeLessThan(0.15);
    const jointRef = referenceDb(fit.filters, freqs, 48000);
    let maxIntentErr = 0;
    for (let i = 0; i < freqs.length; i++) {
      const err = Math.abs(jointRef[i]! - intent.total[i]!);
      if (err > maxIntentErr) maxIntentErr = err;
    }
    expect(maxIntentErr).toBeLessThan(0.15);

    // Zero-median inverse: PK(100, +4 dB, Q=2) lies outside 200-3000 Hz anchor -> full-band recovery
    const lowBump: PEQFilter = { id: 'low-bump', type: 'PK', enabled: true, fc: 100, gain: 4, q: 2 };
    const lowRaw = makeCurve(freqs, cascadeMagnitudeDb([lowBump], freqs, 48000));
    const lowL0 = fitAutoEQ(lowRaw, flatTarget, { sampleRate: 48000 });
    assertStable(lowL0, 48000);
    const lowL0Res = Array.from(referenceDb(lowL0, freqs, 48000), (v, i) => v + lowRaw.spl[i]!);
    expect(Math.max(...lowL0Res) - Math.min(...lowL0Res)).toBeLessThan(0.15);

    clearConsolidationCache();
    const lowFit = consolidatePEQ({
      layer0Filters: lowL0,
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [],
      freqs,
      mode: 'full',
      sampleRate: 48000,
      joint: { raw: lowRaw, target: flatTarget },
    });
    assertStable(lowFit.filters, 48000);
    expect(lowFit.allocationStrategy).toBe('joint');
    const lowJointRes = Array.from(referenceDb(lowFit.filters, freqs, 48000), (v, i) => v + lowRaw.spl[i]!);
    expect(Math.max(...lowJointRes) - Math.min(...lowJointRes)).toBeLessThan(0.15);
  });

  it('separates Layer 0, A, and B cleanly across modes and routing snapshots with no duplicate racks', () => {
    const l0: PEQFilter[] = [{ id: 'l0', type: 'PK', enabled: true, fc: 250, gain: -3, q: 1.2 }];
    const layerA: LayerAState = { bass: 3, vocal: 1, treble: -2 };
    const lB: LayerBFilter[] = [createLayerBFilter('peak', 6217, 0, { gain: -4, q: 10 })];

    const tasteOnly = consolidatePEQ({
      layer0Filters: l0,
      layerA,
      layerBFilters: lB,
      freqs,
      mode: 'tasteOnly',
      sampleRate: 48000,
    });
    expect(tasteOnly.reservedLayerBCount).toBe(0);
    expect(tasteOnly.filters.some((f) => f.fc === 6217)).toBe(false);

    const sweepOnly = consolidatePEQ({
      layer0Filters: l0,
      layerA,
      layerBFilters: lB,
      freqs,
      mode: 'sweepOnly',
      sampleRate: 48000,
    });
    expect(sweepOnly.tonalBudget).toBe(0);
    expect(sweepOnly.dialedOnTunedCurve).toBe(true);
    expect(sweepOnly.filters).toHaveLength(1);
    expect(sweepOnly.filters[0]!.fc).toBe(6217);

    const snap = buildRoutingSnapshot({
      layer0Filters: l0,
      layerA,
      layerBFilters: lB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      sampleRate: 48000,
    });
    expect(snap.branches.raw.filters).toHaveLength(0);
    expect(snap.branches.ief2025Base.filters).toEqual(l0);
    const layerACount = layerAToFilters(layerA).length;
    expect(snap.branches.layerBBypass.filters).toHaveLength(l0.length + layerACount);
    expect(snap.branches.fullEngine.filters).toHaveLength(l0.length + layerACount + lB.length);
  });

  it('verifies adjacent peak incremental response, bandwidth-aware stale detection, and re-seat invalidation', () => {
    const p1 = createLayerBFilter('peak', 6000, 0, { gain: -4, q: 10 });
    const p2 = createLayerBFilter('peak', 6500, 1, { gain: -4, q: 10 });
    const audit = peakAudit(p2, [p1, p2], 48000)!;
    expect(audit.center).toBeCloseTo(-4, 5);
    expect(audit.total).toBeLessThan(-4);

    const baseLayerA: LayerAState = { bass: 0, vocal: 0, treble: 0 };
    const highFilter = createLayerBFilter('peak', 8000, 0, {
      gain: -3,
      q: 8,
      tunedAtLayerA: baseLayerA,
      tunedBaseBandDb: computeBaseResponseAcrossBand([], baseLayerA, 8000, 8, 48000),
    });
    const lowFilter = createLayerBFilter('peak', 120, 1, {
      gain: -2,
      q: 6,
      tunedAtLayerA: baseLayerA,
      tunedBaseBandDb: computeBaseResponseAcrossBand([], baseLayerA, 120, 6, 48000),
    });
    const trebleChanged: LayerAState = { bass: 0, vocal: 0, treble: 3 };
    expect(isLayerBFilterStale(highFilter, trebleChanged, baseLayerA, 1.0, { layer0Filters: [], sampleRate: 48000 })).toBe(true);
    expect(isLayerBFilterStale(lowFilter, trebleChanged, baseLayerA, 1.0, { layer0Filters: [], sampleRate: 48000 })).toBe(false);

    const verified = { ...highFilter, reSeatVerified: true };
    expect(editLayerBFilter(verified, { gain: -4 }).reSeatVerified).toBe(false);
    expect(editLayerBFilter(verified, { enabled: false }).reSeatVerified).toBe(true);
  });

  it('guards sparse/truncated coverage and wrong rig without extrapolating or using Joint Fit', () => {
    const truncated = makeCurve(freqs, new Float64Array(freqs.length).fill(3), {
      minMeasuredHz: 80,
      maxMeasuredHz: 8000,
    });
    const intent = buildIntendedTarget({ raw: truncated, target: flatTarget }, DEFAULT_LAYER_A, [], 48000)!;
    expect(intent).not.toBeNull();
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i]! < 80 || freqs[i]! > 8000) {
        expect(intent.correction[i]).toBe(0);
      }
    }

    const ultraSparse = makeCurve(freqs, new Float64Array(freqs.length), {
      minMeasuredHz: 10000,
      maxMeasuredHz: 12000,
    });
    expect(buildIntendedTarget({ raw: ultraSparse, target: flatTarget }, DEFAULT_LAYER_A, [], 48000)).toBeNull();

    // Wrong rig -> null intent and fallback strategy
    const wrongRig = makeCurve(freqs, new Float64Array(freqs.length).fill(2), { rigType: 'IEC-711' });
    expect(buildIntendedTarget({ raw: wrongRig, target: flatTarget }, DEFAULT_LAYER_A, [], 48000)).toBeNull();
    const fallback = consolidatePEQ({
      layer0Filters: [],
      layerA: { bass: 1, vocal: 0, treble: 0 },
      layerBFilters: [],
      freqs,
      mode: 'full',
      sampleRate: 48000,
      joint: { raw: wrongRig, target: flatTarget },
    });
    expect(fallback.allocationStrategy).not.toBe('joint');

    // My Sound reports low confidence outside truncated FR coverage
    const sessions: IEMSessionSnapshot[] = ['s1', 's2', 's3'].map((id) => ({
      iemId: id,
      sessionId: `sess-${id}`,
      rigType: 'BK-5128',
      rawFR: truncated,
      layer0Filters: [],
      layerA: { bass: 1.5, vocal: 0, treble: 1 },
      layerB: [],
      qualityWeight: 1,
      blindVerified: false,
      startingMode: 'ief2025',
      confirmedAt: 1700000000000,
    }));
    const ms = computeMySound(sessions, 'BK-5128', flatTarget, 48000);
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i]! < 80 || freqs[i]! > 8000) {
        expect(ms.confidence[i]).toBe('low');
      }
    }
  });
});

describe('Batch 10.1 — Full 96-case hardware-fit matrix (double replay + Joint Layer-0 independence)', () => {
  const freqs = createLogGrid();
  const target = makeCurve(freqs, new Float64Array(freqs.length));
  const fixtures = {
    A: {
      raw: gaussianRaw(freqs, [
        [80, 4, 0.75],
        [320, -3, 0.45],
        [2000, 4, 0.30],
        [6217, 9, 0.068],
        [8200, -14, 0.045],
      ]),
      peakFc: 6217,
    },
    B: {
      raw: gaussianRaw(freqs, [
        [50, -5, 0.65],
        [500, 3, 0.45],
        [1850, 5, 0.19],
        [2120, -7, 0.09],
        [3400, -12, 0.05],
        [4700, 5, 0.12],
        [9500, 8, 0.08],
      ]),
      peakFc: 2000,
    },
  } as const;

  const layerA: LayerAState = { bass: 3, vocal: 2, treble: -2 };
  const poisonLayer0: PEQFilter[] = [
    { id: 'poison-l0', type: 'PK', enabled: true, fc: 500, gain: 6, q: 1.5 },
  ];

  it('replays all 96 cases deterministically within 1e-6 dB with stability, headroom, export parity & Joint Layer-0 independence', () => {
    const rates = [44100, 48000, 88200, 96000] as const;
    const slotsList = [5, 8, 10] as const;
    const shelfModes = [false, true] as const;
    const requestJoint = [true, false] as const;

    const strategyCounts = { joint: 0, hybrid: 0, adaptive: 0 };
    let jointChecked = 0;
    let totalCases = 0;
    let maxPostPreampDb = -Infinity;
    let maxTxtErrDb = 0;
    let maxPowerampErrDb = 0;

    for (const key of ['A', 'B'] as const) {
      const fixture = fixtures[key];
      const layerB = [
        createLayerBFilter('peak', fixture.peakFc, 0, { gain: -4, q: 10 }),
        createLayerBFilter('dip', 3300, 1, { gain: 1, q: 2 }),
      ];

      for (const sampleRate of rates) {
        const layer0 = fitAutoEQ(fixture.raw, target, { sampleRate });
        const evalGrid = Float64Array.from(
          new Set([
            ...createLogGrid(20, Math.min(20000, sampleRate * 0.4999), 192),
            fixture.peakFc,
            3300,
          ]),
        ).sort();
        const peakGrid = Float64Array.from(
          new Set([
            ...createLogGrid(20, Math.min(20000, sampleRate * 0.4999), 768),
            fixture.peakFc,
            3300,
          ]),
        ).sort();

        for (const maxBands of slotsList) {
          for (const allowShelves of shelfModes) {
            for (const useJoint of requestJoint) {
              totalCases++;
              const constraints = {
                presetId: 'custom' as const,
                maxBands,
                allowShelves,
                minGain: -12,
                maxGain: 10,
                minQ: 0.35,
                maxQ: 10,
                preampStepDb: 0.1,
              };
              const input = {
                layer0Filters: layer0,
                layerA,
                layerBFilters: layerB,
                freqs,
                mode: 'full' as const,
                sampleRate,
                constraints,
                ...(useJoint ? { joint: { raw: fixture.raw, target } } : {}),
              };

              clearConsolidationCache();
              const pass1 = consolidatePEQ(input);
              clearConsolidationCache();
              const pass2 = consolidatePEQ(input);

              // Determinism within 1e-6 dB across double replay
              expect(pass1.allocationStrategy).toBeDefined();
              expect(['joint', 'hybrid', 'adaptive']).toContain(pass1.allocationStrategy);
              expect(pass2.allocationStrategy).toBe(pass1.allocationStrategy);
              expect(pass2.bandCount).toBe(pass1.bandCount);
              expect(pass2.filters).toEqual(pass1.filters);
              expect(Math.abs(pass2.preampDb - pass1.preampDb)).toBeLessThanOrEqual(1e-6);
              expect(Math.abs(pass2.rmseDb - pass1.rmseDb)).toBeLessThanOrEqual(1e-6);
              expect(Math.abs((pass2.weightedRmseDb ?? 0) - (pass1.weightedRmseDb ?? 0))).toBeLessThanOrEqual(1e-6);
              expect(Math.abs(pass2.maxErrorDb - pass1.maxErrorDb)).toBeLessThanOrEqual(1e-6);

              strategyCounts[pass1.allocationStrategy!]++;

              // Finite metrics & hardware constraint bounds
              expect(Number.isFinite(pass1.rmseDb)).toBe(true);
              expect(Number.isFinite(pass1.weightedRmseDb ?? 0)).toBe(true);
              expect(Number.isFinite(pass1.maxErrorDb)).toBe(true);
              expect(Number.isFinite(pass1.preampDb)).toBe(true);
              expect(pass1.bandCount).toBeLessThanOrEqual(maxBands);
              for (const f of pass1.filters) {
                expect(f.fc).toBeGreaterThanOrEqual(20);
                expect(f.fc).toBeLessThanOrEqual(20000);
                expect(f.gain).toBeGreaterThanOrEqual(-12);
                expect(f.gain).toBeLessThanOrEqual(10);
                expect(f.q).toBeGreaterThanOrEqual(0.35);
                expect(f.q).toBeLessThanOrEqual(10);
                if (!allowShelves) expect(f.type).toBe('PK');
              }

              // Schur-Cohn pole stability
              assertStable(pass1.filters, sampleRate);

              // Joint Fit independence from Layer 0 when Joint Fit succeeds
              if (pass1.allocationStrategy === 'joint') {
                jointChecked++;
                clearConsolidationCache();
                const emptyL0 = consolidatePEQ({ ...input, layer0Filters: [] });
                clearConsolidationCache();
                const poisonedL0 = consolidatePEQ({ ...input, layer0Filters: poisonLayer0 });
                expect(emptyL0.allocationStrategy).toBe('joint');
                expect(emptyL0.filters).toEqual(pass1.filters);
                expect(emptyL0.preampDb).toBe(pass1.preampDb);
                expect(poisonedL0.allocationStrategy).toBe('joint');
                expect(poisonedL0.filters).toEqual(pass1.filters);
                expect(poisonedL0.preampDb).toBe(pass1.preampDb);
              }

              // Independent post-preamp peak across 768 PPO + centres
              const refPeakResp = referenceDb(pass1.filters, peakGrid, sampleRate);
              let casePeak = -Infinity;
              for (let i = 0; i < refPeakResp.length; i++) {
                const v = refPeakResp[i]! + pass1.preampDb;
                if (v > casePeak) casePeak = v;
              }
              expect(casePeak).toBeLessThanOrEqual(-0.49);
              if (casePeak > maxPostPreampDb) maxPostPreampDb = casePeak;

              // Export round-trip parity on independent 192 PPO + centres
              const refEvalResp = referenceDb(pass1.filters, evalGrid, sampleRate);
              const exported = auditSerialized(pass1, evalGrid, refEvalResp, pass1.preampDb, sampleRate);
              expect(exported.txt.error.max).toBeLessThan(1e-4);
              expect(exported.poweramp.error.max).toBeLessThan(1e-4);
              if (exported.txt.error.max > maxTxtErrDb) maxTxtErrDb = exported.txt.error.max;
              if (exported.poweramp.error.max > maxPowerampErrDb) maxPowerampErrDb = exported.poweramp.error.max;
            }
          }
        }
      }
    }

    expect(totalCases).toBe(96);
    expect(strategyCounts.joint).toBe(40);
    expect(strategyCounts.adaptive).toBe(24);
    expect(strategyCounts.hybrid).toBe(32);
    expect(jointChecked).toBe(40);
    expect(maxPostPreampDb).toBeLessThanOrEqual(-0.49);
    expect(maxTxtErrDb).toBeLessThan(1e-4);
    expect(maxPowerampErrDb).toBeLessThan(1e-4);
  }, 60_000);
});
