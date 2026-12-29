import { describe, expect, it } from 'vitest';
import type { FRCurve, IEMSessionSnapshot } from '../../types/index.ts';
import {
  buildStartingLayer0,
  cascadeMagnitudeDb,
  computeDampenedTarget,
  computeEffectiveFR,
  computeMySound,
  consolidatePEQ,
  createDefaultTargetRegistry,
  createLogGrid,
  DEFAULT_DF_MODIFIER,
  DEFAULT_LAYER_A,
  getTargetReferenceForRig,
  normalizeAtFrequency,
  resolveBaseTarget,
} from '../index.ts';

function makeSyntheticIemFR(
  baseTarget: FRCurve,
  rigType: 'BK-5128' | 'IEC-711',
  modifierFn: (f: number) => number,
): FRCurve {
  const spl = new Float64Array(baseTarget.freqs.length);
  for (let i = 0; i < baseTarget.freqs.length; i++) {
    const f = baseTarget.freqs[i]!;
    spl[i] = baseTarget.spl[i]! + modifierFn(f);
  }
  const normalized = normalizeAtFrequency(baseTarget.freqs, spl, 1000);
  return {
    freqs: new Float64Array(baseTarget.freqs),
    spl: normalized,
    ppo: 48,
    rigType,
    sourceName: `synthetic-${rigType}`,
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

function buildConsistentSessions(
  baseTarget: FRCurve,
  rigType: 'BK-5128' | 'IEC-711',
  count: number,
  bassPreferenceDb: number,
): IEMSessionSnapshot[] {
  const sessions: IEMSessionSnapshot[] = [];
  for (let idx = 0; idx < count; idx++) {
    sessions.push({
      iemId: `iem-${rigType}-${idx + 1}`,
      sessionId: `sess-${rigType}-${idx + 1}`,
      rigType,
      rawFR: {
        ...baseTarget,
        freqs: new Float64Array(baseTarget.freqs),
        spl: new Float64Array(baseTarget.spl),
      },
      layer0Filters: [],
      layerA: { ...DEFAULT_LAYER_A, bass: bassPreferenceDb },
      layerB: [],
      qualityWeight: 1.0,
      blindVerified: true,
      confirmedAt: 1700000000000 + idx * 1000,
    });
  }
  return sessions;
}

describe('Phase 5: New IEM AutoEQ toward dampened My Sound', () => {
  const registry = createDefaultTargetRegistry();
  const bk5128TargetRef = getTargetReferenceForRig(registry, 'BK-5128');
  const iec711TargetRef = getTargetReferenceForRig(registry, 'IEC-711');
  const base5128 = resolveBaseTarget(bk5128TargetRef, DEFAULT_DF_MODIFIER);
  const base711 = resolveBaseTarget(iec711TargetRef, DEFAULT_DF_MODIFIER);

  it('fits a new BK-5128 IEM toward dampened My Sound while strictly enforcing > 5.5 kHz HpTF caps', () => {
    const sessions = buildConsistentSessions(base5128, 'BK-5128', 3, 4.0);
    const mySound = computeMySound(sessions, 'BK-5128', base5128);

    // Synthetic new IEM with bass roll-off (-4 dB below 150 Hz) and a sharp +9 dB coupler peak at 8 kHz
    const newIemFR = makeSyntheticIemFR(base5128, 'BK-5128', (f) => {
      const lowRoll = f < 200 ? -4.0 * Math.max(0, Math.log2(200 / f) / Math.log2(200 / 40)) : 0;
      const sharp8kPeak = 9.0 * Math.exp(-0.5 * Math.pow((Math.log2(f) - Math.log2(8000)) / 0.12, 2));
      return lowRoll + sharp8kPeak;
    });

    const result = buildStartingLayer0({
      rawFR: newIemFR,
      baseTarget: base5128,
      mySoundResult: mySound,
      startingMode: 'mySound',
    });

    expect(result.effectiveStartMode).toBe('mySound');
    expect(result.usedMySoundIemCount).toBe(3);
    expect(result.layer0Filters.length).toBeGreaterThan(0);

    // Verify HpTF restraint strictly enforced above 5.5 kHz
    for (const f of result.layer0Filters) {
      if (f.fc > 5500) {
        expect(f.q).toBeLessThanOrEqual(1.201);
        expect(Math.abs(f.gain)).toBeLessThanOrEqual(2.501);
      }
    }

    // Verify bass error toward dampened My Sound was strongly reduced compared to rawFR
    const dampened = computeDampenedTarget(mySound);
    const eqResp = cascadeMagnitudeDb(result.layer0Filters, base5128.freqs);
    const idx60 = base5128.freqs.findIndex((f) => f >= 60);
    const rawErr60 = Math.abs(dampened.spl[idx60]! - newIemFR.spl[idx60]!);
    const fittedErr60 = Math.abs(dampened.spl[idx60]! - (newIemFR.spl[idx60]! + eqResp[idx60]!));
    expect(fittedErr60).toBeLessThan(rawErr60 * 0.4);
  });

  it('dampens low-confidence My Sound (N=1) significantly more than high-confidence (N=3)', () => {
    const sessionsN1 = buildConsistentSessions(base5128, 'BK-5128', 1, 4.5);
    const sessionsN3 = buildConsistentSessions(base5128, 'BK-5128', 3, 4.5);

    const mySoundN1 = computeMySound(sessionsN1, 'BK-5128', base5128);
    const mySoundN3 = computeMySound(sessionsN3, 'BK-5128', base5128);

    const flatIem = makeSyntheticIemFR(base5128, 'BK-5128', () => 0);

    const resN1 = buildStartingLayer0({
      rawFR: flatIem,
      baseTarget: base5128,
      mySoundResult: mySoundN1,
      startingMode: 'mySound',
    });
    const resN3 = buildStartingLayer0({
      rawFR: flatIem,
      baseTarget: base5128,
      mySoundResult: mySoundN3,
      startingMode: 'mySound',
    });

    const respN1 = cascadeMagnitudeDb(resN1.layer0Filters, base5128.freqs);
    const respN3 = cascadeMagnitudeDb(resN3.layer0Filters, base5128.freqs);
    const idx50 = base5128.freqs.findIndex((f) => f >= 50);

    // N=1 dampens low-confidence delta to 0 dB pull; N=3 (high confidence) pulls close to +4.5 dB
    expect(Math.abs(respN1[idx50]!)).toBeLessThan(0.5);
    expect(respN3[idx50]!).toBeGreaterThan(3.0);
  });

  it('refuses cross-rig My Sound application (IEC-711 My Sound on BK-5128 IEM falls back safely to JM-1)', () => {
    const sessions711 = buildConsistentSessions(base711, 'IEC-711', 3, 5.0);
    const mySound711 = computeMySound(sessions711, 'IEC-711', base711);

    const newBk5128Iem = makeSyntheticIemFR(base5128, 'BK-5128', () => 0);

    const res = buildStartingLayer0({
      rawFR: newBk5128Iem,
      baseTarget: base5128,
      mySoundResult: mySound711,
      startingMode: 'mySound',
    });

    expect(res.effectiveStartMode).toBe('ief2025');
    expect(res.usedMySoundIemCount).toBe(0);
    // Since newBk5128Iem already matches base5128, fallback to JM-1 should produce near-flat EQ
    const eqResp = cascadeMagnitudeDb(res.layer0Filters, base5128.freqs);
    const idx50 = base5128.freqs.findIndex((f) => f >= 50);
    expect(Math.abs(eqResp[idx50]!)).toBeLessThan(0.5);
  });

  it('preserves anti-drift PersonalDelta when a new IEM starts from My Sound with Layer A = 0', () => {
    const sessions = buildConsistentSessions(base5128, 'BK-5128', 3, 3.5);
    const mySound = computeMySound(sessions, 'BK-5128', base5128);
    const dampened = computeDampenedTarget(mySound);

    const newIemFR = makeSyntheticIemFR(base5128, 'BK-5128', (f) =>
      f < 180 ? -2.0 * Math.max(0, Math.log2(180 / f) / Math.log2(180 / 35)) : 0,
    );

    const start = buildStartingLayer0({
      rawFR: newIemFR,
      baseTarget: base5128,
      mySoundResult: mySound,
      startingMode: 'mySound',
    });

    // User confirms with Layer A = 0 (kept the My Sound AutoEQ starter as-is)
    const effective = computeEffectiveFR(newIemFR, start.layer0Filters, DEFAULT_LAYER_A);
    const idx50 = base5128.freqs.findIndex((f) => f >= 50);

    const expectedDelta50 = dampened.spl[idx50]! - base5128.spl[idx50]!;
    const actualDelta50 = effective[idx50]! - base5128.spl[idx50]!;

    // PersonalDelta vs JM-1 must stay faithful to the +3.5 dB bass preference (NOT collapse to 0!)
    expect(expectedDelta50).toBeGreaterThan(2.5);
    expect(actualDelta50).toBeGreaterThan(2.2);
    expect(Math.abs(actualDelta50 - expectedDelta50)).toBeLessThan(1.0);
  });

  it('consolidates starter My Sound Layer 0 cleanly to <= 10 bands with Preamp independent of listeningTrimDb', () => {
    const sessions = buildConsistentSessions(base5128, 'BK-5128', 3, 4.0);
    const mySound = computeMySound(sessions, 'BK-5128', base5128);
    const newIemFR = makeSyntheticIemFR(base5128, 'BK-5128', (f) =>
      f < 150 ? -3.0 : 0,
    );
    const start = buildStartingLayer0({
      rawFR: newIemFR,
      baseTarget: base5128,
      mySoundResult: mySound,
      startingMode: 'mySound',
    });

    const freqs = createLogGrid();
    const peq = consolidatePEQ({
      layer0Filters: start.layer0Filters,
      layerA: DEFAULT_LAYER_A,
      layerBFilters: [],
      freqs,
      mode: 'tasteOnly',
    });

    expect(peq.bandCount).toBeLessThanOrEqual(10);
    expect(peq.preampDb).toBeLessThanOrEqual(0);
    expect(Number.isFinite(peq.preampDb)).toBe(true);
  });
});
