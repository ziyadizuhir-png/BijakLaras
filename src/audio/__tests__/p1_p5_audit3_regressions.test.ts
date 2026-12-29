import { describe, expect, it, vi } from 'vitest';
import type { FRCurve, IEMSessionSnapshot } from '../../types/index.ts';
import {
  computeMySound,
  createLayerBFilter,
  createLogGrid,
  isCancellationDipZone,
  isLegacyJm1Session,
  scaleLayerBFilters,
} from '../../dsp/index.ts';
import {
  alignPlaybackStart,
  buildRoutingSnapshot,
  computeBinomialOneSidedPValue,
  computeMusicMakeupDb,
  createBlindABXSession,
  evaluateBlindABX,
  getABXSlotRouting,
  MediaSessionBridge,
  recordBlindABXChoice,
} from '../index.ts';

function makeFlatTarget(): FRCurve {
  const freqs = createLogGrid(20, 20000, 48);
  return {
    freqs,
    spl: new Float64Array(freqs.length),
    ppo: 48,
    rigType: 'BK-5128',
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

describe('Audit #3 Bugfixes & P1–P5 Upgrades Regression Suite', () => {
  it('Audit #3 Bug #1: MediaSessionBridge keeps silent anchor looping forever and ignores ended pause', () => {
    const listeners = new Map<string, () => void>();
    const fakeAnchor = {
      loop: false,
      preload: '',
      src: '',
      currentTime: 0,
      paused: false,
      ended: false,
      play: vi.fn(async () => {}),
      pause: vi.fn(() => {}),
      load: vi.fn(() => {}),
      removeAttribute: vi.fn(() => {}),
      addEventListener: vi.fn((evt: string, fn: () => void) => listeners.set(evt, fn)),
      removeEventListener: vi.fn((evt: string) => listeners.delete(evt)),
    };

    const origAudio = globalThis.Audio;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    (globalThis as unknown as Record<string, unknown>).Audio = function () {
      return fakeAnchor;
    };
    URL.createObjectURL = vi.fn(() => 'blob:mock-silent');
    URL.revokeObjectURL = vi.fn(() => {});

    try {
      const onPause = vi.fn();
      const bridge = new MediaSessionBridge({
        play: vi.fn(),
        pause: onPause,
        seekTo: vi.fn(),
      });

      bridge.setPosition({ duration: 4, position: 0 });
      expect(fakeAnchor.loop).toBe(true);

      // Even if an ended event ever triggered pause, handleAnchorPause MUST ignore it
      fakeAnchor.paused = true;
      fakeAnchor.ended = true;
      listeners.get('pause')?.();
      expect(onPause).not.toHaveBeenCalled();

      // Genuine user/OS pause (not ended) still forwards to pause handler
      fakeAnchor.ended = false;
      listeners.get('pause')?.();
      expect(onPause).toHaveBeenCalledTimes(1);

      bridge.dispose();
    } finally {
      (globalThis as unknown as Record<string, unknown>).Audio = origAudio;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('Audit #3 Bug #2 & P1: My Sound isolates legacy JM-1 sessions and decouples from Blind A/B', () => {
    const base = makeFlatTarget();
    const legacyJm1: IEMSessionSnapshot = {
      iemId: 'iem-legacy',
      sessionId: 's-legacy',
      rigType: 'BK-5128',
      rawFR: base,
      layer0Filters: [],
      layerA: { bass: 4.0, vocal: 0, treble: 0, schema: 'v1_4slider', legacyTilt: -2.0, legacyAir: 0 },
      layerB: [],
      startingMode: 'jm1',
      qualityWeight: 1.0,
      blindVerified: true,
      confirmedAt: 100,
    };
    expect(isLegacyJm1Session(legacyJm1)).toBe(true);

    // 3 unverified IEF 2025 sessions reach high_confidence without requiring Blind A/B
    const iefSessions: IEMSessionSnapshot[] = [1, 2, 3].map((idx) => ({
      iemId: `iem-ief-${idx}`,
      sessionId: `s-ief-${idx}`,
      rigType: 'BK-5128',
      rawFR: base,
      layer0Filters: [],
      layerA: { bass: 2.0, vocal: 0, treble: 0 },
      layerB: [],
      startingMode: 'ief2025',
      qualityWeight: 1.0,
      blindVerified: false,
      confirmedAt: 200 + idx,
    }));

    const res = computeMySound([legacyJm1, ...iefSessions], 'BK-5128', base);
    expect(res.excludedLegacyCount).toBe(1);
    expect(res.iemCount).toBe(3);
    expect(res.profileStatus).toBe('high_confidence');
  });

  it('Audit #3 Bug #3 & P2: alignPlaybackStart snaps to integer sample frames and computeMusicMakeupDb never clips -1.0 dBFS', () => {
    const sr = 44100;
    const aligned = alignPlaybackStart(1.234567, sr, 0.004);
    expect(Math.abs(aligned * sr - Math.round(aligned * sr))).toBeLessThan(1e-9);
    expect(aligned).toBeGreaterThanOrEqual(1.234567 + 0.004 - 1 / sr);

    // Hot mastered track peaking at -0.1 dBFS with -0.9 dB trim -> post-trim peak is -1.0 dBFS -> 0 dB safe makeup
    const hotMakeup = computeMusicMakeupDb(-6.0, true, {
      trackPeakDb: -0.1,
      effectiveTrimDb: -0.9,
      maxPostPreampPeakDb: 0,
    });
    expect(hotMakeup).toBe(0);

    // Quiet track peaking at -6.0 dBFS with +2.0 dB trim -> post-trim peak is -4.0 dBFS -> capped at +3.0 dB (never exceeds -1.0 dBFS)
    const quietMakeup = computeMusicMakeupDb(-6.0, true, {
      trackPeakDb: -6.0,
      effectiveTrimDb: 2.0,
      maxPostPreampPeakDb: 0,
    });
    expect(quietMakeup).toBeCloseTo(3.0, 6);
    expect(-6.0 + 2.0 + quietMakeup).toBeLessThanOrEqual(-1.0 + 1e-9);
  });

  it('P3: Context-aware loudness matching keeps vocals steady in liveLaras and supports Auto/Off/Manual in compareAB', () => {
    const freqs = createLogGrid(20, 20000, 48);
    const layerA = { bass: 5.0, vocal: 0, treble: 3.0 };

    // liveLaras: zero cross-branch K-weighting drop (abMatchDb === 0 everywhere)
    const liveSnap = buildRoutingSnapshot({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      tuningContext: 'liveLaras',
      loudnessMatchMode: 'auto',
    });
    expect(liveSnap.branches.fullEngine.abMatchDb).toBe(0);
    expect(liveSnap.branches.raw.abMatchDb).toBe(0);

    // compareAB Off: abMatchDb === 0
    const offSnap = buildRoutingSnapshot({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      tuningContext: 'compareAB',
      loudnessMatchMode: 'off',
    });
    expect(offSnap.branches.fullEngine.abMatchDb).toBe(0);
    expect(offSnap.branches.raw.abMatchDb).toBe(0);

    // compareAB Manual (+2.5 dB): trims reference down by -2.5 dB, keeping BOTH <= 0 dB (clip-free)
    const manualPos = buildRoutingSnapshot({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      tuningContext: 'compareAB',
      loudnessMatchMode: 'manual',
      manualMatchDb: 2.5,
    });
    expect(manualPos.branches.fullEngine.abMatchDb).toBe(0);
    expect(manualPos.branches.raw.abMatchDb).toBe(-2.5);

    // compareAB Manual (-2.5 dB): trims tuned down by -2.5 dB, keeping BOTH <= 0 dB (clip-free)
    const manualNeg = buildRoutingSnapshot({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      tuningContext: 'compareAB',
      loudnessMatchMode: 'manual',
      manualMatchDb: -2.5,
    });
    expect(manualNeg.branches.fullEngine.abMatchDb).toBe(-2.5);
    expect(manualNeg.branches.raw.abMatchDb).toBe(0);
  });

  it('P1 ABX: creates balanced ABX trials, routes X cleanly, and computes exact binomial p-values', () => {
    expect(computeBinomialOneSidedPValue(5, 5)).toBeCloseTo(1 / 32, 6);
    expect(computeBinomialOneSidedPValue(4, 5)).toBeCloseTo(6 / 32, 6);

    const trials = createBlindABXSession(true, () => 0.35, 5);
    expect(trials).toHaveLength(5);

    const rA = getABXSlotRouting(trials[0]!, 'A');
    const rB = getABXSlotRouting(trials[0]!, 'B');
    const rX = getABXSlotRouting(trials[0]!, 'X');
    expect(rA.auditionMode).toBe('tuned');
    expect(rB.auditionMode).toBe('ief2025Base');
    expect(rX.auditionMode).toBe(trials[0]!.xMatches === 'A' ? 'tuned' : 'ief2025Base');
    expect(rX.layerBBypassed).toBe(true);

    let perfect = trials;
    for (let i = 0; i < perfect.length; i++) {
      perfect = recordBlindABXChoice(perfect, i, perfect[i]!.xMatches);
    }
    const evalPerfect = evaluateBlindABX(perfect);
    expect(evalPerfect.correctCount).toBe(5);
    expect(evalPerfect.pValue).toBeCloseTo(0.03125, 6);
    expect(evalPerfect.statisticallyAudible).toBe(true);
  });

  it('P4/P5: scales Layer B linearly 0–100% with zero extra bands and flags 6.5–10.5 kHz narrow dip boosts', () => {
    const filters = [
      createLayerBFilter('peak', 7800, 0, { id: 'p1', gain: -4.0, q: 6.0 }),
      createLayerBFilter('dip', 9000, 1, { id: 'd1', gain: 3.0, q: 4.0 }),
    ];

    const half = scaleLayerBFilters(filters, 50);
    expect(half).toHaveLength(2);
    expect(half[0]!.gain).toBe(-2.0);
    expect(half[1]!.gain).toBe(1.5);
    expect(half[0]!.q).toBe(6.0);

    const zero = scaleLayerBFilters(filters, 0);
    expect(zero[0]!.gain).toBe(0);
    expect(zero[0]!.enabled).toBe(false);

    expect(isCancellationDipZone(8000, 4.0, 3.5)).toBe(true);
    expect(isCancellationDipZone(8000, 4.0, 2.0)).toBe(false);
    expect(isCancellationDipZone(8000, 2.5, 3.5)).toBe(false);
    expect(isCancellationDipZone(3500, 4.0, 3.5)).toBe(false);
  });
});
