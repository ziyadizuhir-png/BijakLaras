import { describe, expect, it } from 'vitest';
import type { LayerAState, LayerBFilter, PEQFilter } from '../../types/index.ts';
import {
  biquadCoeffs,
  cascadeMagnitudeDb,
  computeKWeightedLoudnessDb,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
  layerAToFilters,
} from '../../dsp/index.ts';
import {
  analyzeTrackLoudness,
  buildRoutingSnapshot,
  buildWorkletSlotCoeffs,
  computeABMatchGainDb,
  computeMusicMakeupDb,
  computeTrackLoudnessTrimDb,
  DEFAULT_TRACK_TARGET_RMS_DB,
  masterDbToLinear,
  masterDbToSlider,
  sliderToMasterDb,
} from '../index.ts';

function makeSineBuffer(amplitude: number, lengthSamples: number, freqHz = 440, sr = 48000): Float32Array {
  const buf = new Float32Array(lengthSamples);
  for (let i = 0; i < lengthSamples; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sr);
  }
  return buf;
}

describe('Master Volume logarithmic scaling (engine-only)', () => {
  it('maps 0 -> mute (0), 0.5 -> -20 dB (~0.1), 1.0 -> 0 dB (1.0), and increases monotonically', () => {
    expect(sliderToMasterDb(0)).toBe(-Infinity);
    expect(masterDbToLinear(sliderToMasterDb(0))).toBe(0);
    expect(masterDbToLinear(-40)).toBe(0);

    expect(sliderToMasterDb(0.5)).toBeCloseTo(-20, 10);
    expect(masterDbToLinear(-20)).toBeCloseTo(0.1, 6);

    expect(sliderToMasterDb(1)).toBe(0);
    expect(masterDbToLinear(0)).toBe(1);
    expect(masterDbToLinear(6)).toBe(1); // never amplifies above 0 dB

    expect(masterDbToSlider(-20)).toBeCloseTo(0.5, 10);
    expect(masterDbToSlider(-Infinity)).toBe(0);
    expect(masterDbToSlider(-40)).toBe(0);
    expect(masterDbToSlider(3)).toBe(1);

    for (const x of [0, 0.25, 0.5, 0.8, 1.0]) {
      expect(masterDbToSlider(sliderToMasterDb(x))).toBeCloseTo(x, 10);
    }

    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const norm = i / 20;
      const lin = masterDbToLinear(sliderToMasterDb(norm));
      expect(lin).toBeGreaterThan(prev);
      prev = lin;
    }
  });
});

describe('Track Loudness Trim (RMS + silence gating + peak ceiling)', () => {
  it('attenuates loud tracks toward -19 dBFS RMS', () => {
    // Sine peak = 0.7071 => RMS = 0.5 (-6.02 dBFS)
    // Target -19 dBFS => raw trim ~ -12.98 dB, clamped to minTrimDb = -12 dB
    const loud = makeSineBuffer(Math.SQRT1_2, 48000);
    const analysis = analyzeTrackLoudness([loud, loud], -19);
    expect(analysis.rmsDb).toBeCloseTo(-6.02, 1);
    expect(analysis.trimDb).toBeCloseTo(-12.0, 2);

    // Moderate track: peak = 0.355 (-9 dBFS) => RMS ~ -12 dBFS => trim ~ -7 dB
    const moderate = makeSineBuffer(0.355, 48000);
    const modTrim = computeTrackLoudnessTrimDb([moderate], -19);
    expect(modTrim).toBeCloseTo(-7.0, 0.2);
  });

  it('enforces -1.0 dBFS peak ceiling on high-dynamic-range tracks to prevent pre-EQ clipping', () => {
    // Quiet body (-28 dBFS RMS) with a short transient spike at -2.0 dBFS (amp ~ 0.7943)
    const buf = makeSineBuffer(0.056, 48000); // ~ -28 dBFS RMS
    buf[10000] = 0.7943; // -2.0 dBFS peak
    const analysis = analyzeTrackLoudness([buf], -19);

    expect(analysis.peakDb).toBeCloseTo(-2.0, 1);
    // Without peak ceiling, trim would be +6 dB; with -1.0 dBFS ceiling, peak + trim <= -1.0 dBFS
    expect(analysis.peakDb + analysis.trimDb).toBeLessThanOrEqual(-1.0 + 1e-6);
    expect(analysis.trimDb).toBeCloseTo(1.0, 1);
  });

  it('ignores long silent intro/outro blocks via gating so quiet intros do not over-boost tracks', () => {
    const active = makeSineBuffer(0.282, 48000); // RMS ~ -14 dBFS
    const withSilence = new Float32Array(48000 * 3); // 1s silence + 1s active + 1s silence
    withSilence.set(active, 48000);

    const trimActiveOnly = computeTrackLoudnessTrimDb([active], -19);
    const trimWithSilence = computeTrackLoudnessTrimDb([withSilence], -19);

    expect(Math.abs(trimWithSilence - trimActiveOnly)).toBeLessThan(0.5);
  });
});

describe('A/B midband loudness matching & buildRoutingSnapshot', () => {
  const freqs = createLogGrid();

  const layer0: PEQFilter[] = [
    { id: 'l0-1', enabled: true, type: 'LSC', fc: 110, gain: -2.0, q: 0.71 },
    { id: 'l0-2', enabled: true, type: 'PK', fc: 1500, gain: 2.2, q: 1.5 },
    { id: 'l0-3', enabled: true, type: 'PK', fc: 3200, gain: -1.6, q: 2.0 },
  ];
  const layerA: LayerAState = {
    bass: 3.5,
    vocal: 2.0,
    treble: 2.5,
  };
  const layerB: LayerBFilter[] = [
    createLayerBFilter('peak', 7400, 0, { id: 'b-peak', gain: -4.5, q: 6.0 }),
    createLayerBFilter('dip', 9600, 1, { id: 'b-dip', gain: 2.5, q: 3.0 }),
  ];

  it('matches ITU-R BS.1770-4 K-weighted loudness within < 0.01 dB across bass, vocal, and treble changes', () => {
    const flat = new Float64Array(freqs.length);
    const tunedResp = cascadeMagnitudeDb(layerAToFilters(layerA), freqs, 48000);

    const matchDb = computeABMatchGainDb(freqs, flat, tunedResp);
    const matched = new Float64Array(freqs.length);
    for (let i = 0; i < freqs.length; i++) {
      matched[i] = tunedResp[i]! + matchDb;
    }

    const refLoudness = computeKWeightedLoudnessDb(freqs, flat);
    const altLoudness = computeKWeightedLoudnessDb(freqs, matched);
    expect(Math.abs(altLoudness - refLoudness)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(altLoudness - refLoudness)).toBeLessThan(0.01);

    // Pure +5 dB Bass shelf must receive negative loudness-match trim so Bass boost isn't unfairly louder in Blind A/B
    const bassOnlyResp = cascadeMagnitudeDb(
      layerAToFilters({ ...DEFAULT_LAYER_A, bass: 5.0 }),
      freqs,
      48000,
    );
    const bassMatchDb = computeABMatchGainDb(freqs, flat, bassOnlyResp);
    expect(bassMatchDb).toBeLessThan(-0.3);
  });

  it('separates Layer B bypass, IEF 2025 Base, Raw, and <=10-band Preview cleanly at real sampleRate (44.1 kHz)', () => {
    const snap = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      consolidationMode: 'full',
      sampleRate: 44100,
    });

    expect(snap.sampleRate).toBe(44100);
    expect(snap.activeBranch).toBe('fullEngine');

    // Raw branch: 0 filters, 0 dB preamp
    expect(snap.branches.raw.filters).toHaveLength(0);
    expect(snap.branches.raw.preampDb).toBe(0);

    // IEF 2025 Base branch: ONLY Layer 0
    expect(snap.branches.ief2025Base.filters).toHaveLength(layer0.length);
    expect(snap.branches.ief2025Base.filters.map((f) => f.id)).toEqual(layer0.map((f) => f.id));

    // Layer B Bypass branch: Layer 0 + Layer A (3 biquads), NO Layer B
    expect(snap.branches.layerBBypass.filters).toHaveLength(layer0.length + 3);
    expect(snap.branches.layerBBypass.filters.some((f) => f.id === 'b-peak' || f.id === 'b-dip')).toBe(
      false,
    );

    // Full engine branch: Layer 0 + Layer A + Layer B
    expect(snap.branches.fullEngine.filters).toHaveLength(layer0.length + 3 + layerB.length);

    // Preview 10-band branch: <= 10 filters with its own branch preamp
    expect(snap.branches.preview10Band.filters.length).toBeLessThanOrEqual(10);
    expect(snap.branches.preview10Band.preampDb).toBe(snap.consolidation.preampDb);

    // All 5 branches loudness-matched within +-0.5 dB AND abMatchDb <= 0 (no clipping!)
    const all = Object.values(snap.branches);
    const refMid = all[0]!.midbandLoudnessDb;
    for (const branch of all) {
      expect(branch.abMatchDb).toBeLessThanOrEqual(0);
      expect(Math.abs(branch.midbandLoudnessDb - refMid)).toBeLessThanOrEqual(0.5);
    }

    // Verify active branch selection for layerBBypass, preview10Band, and ief2025Base
    const bypassSnap = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: true,
      preview10Band: false,
      sampleRate: 44100,
    });
    expect(bypassSnap.activeBranch).toBe('layerBBypass');

    const previewSnap = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: true,
      sampleRate: 44100,
    });
    expect(previewSnap.activeBranch).toBe('preview10Band');

    // Layer B bypass must override preview10Band so "Sebelum vs Selepas" genuinely bypasses Layer B
    const bypassOverridesPreview = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: true,
      preview10Band: true,
      sampleRate: 44100,
    });
    expect(bypassOverridesPreview.activeBranch).toBe('layerBBypass');

    const iefSnap = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'ief2025Base',
      layerBBypassed: false,
      preview10Band: true,
      sampleRate: 44100,
    });
    expect(iefSnap.activeBranch).toBe('ief2025Base');
  });

  it('produces identical RBJ worklet coefficients to src/dsp/biquad.ts (including Hibrid C shelves & bell at 44.1 kHz)', () => {
    const macroFilters = layerAToFilters({ bass: 2.0, vocal: -1.5, treble: 2.0 });
    expect(macroFilters).toHaveLength(3);
    const slots = buildWorkletSlotCoeffs(macroFilters, 44100);
    expect(slots).toHaveLength(3);

    for (let i = 0; i < macroFilters.length; i++) {
      const exact = biquadCoeffs(macroFilters[i]!, 44100);
      expect(slots[i]!.b0).toBe(exact.b0);
      expect(slots[i]!.b1).toBe(exact.b1);
      expect(slots[i]!.b2).toBe(exact.b2);
      expect(slots[i]!.a1).toBe(exact.a1);
      expect(slots[i]!.a2).toBe(exact.a2);
    }
  });

  it('targets -14 dBFS RMS by default and computes bounded music-only EQ makeup gain without biasing A/B', () => {
    expect(DEFAULT_TRACK_TARGET_RMS_DB).toBe(-14);

    // Bounded makeup gain: recovers negative refFloorMidbandDb up to +6 dB (normalized) or +3 dB (unnormalized)
    expect(computeMusicMakeupDb(0, true)).toBe(0);
    expect(computeMusicMakeupDb(2.5, true)).toBe(0);
    expect(computeMusicMakeupDb(-4.2, true)).toBeCloseTo(4.2, 6);
    expect(computeMusicMakeupDb(-11.0, true)).toBe(6.0);
    expect(computeMusicMakeupDb(-11.0, false)).toBe(3.0);

    // Blind A/B invariance: refFloorMidbandDb is identical between ief2025Base and tuned (layerBBypass)
    const snapA = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'ief2025Base',
      layerBBypassed: true,
      preview10Band: false,
      sampleRate: 48000,
    });
    const snapB = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: true,
      preview10Band: false,
      sampleRate: 48000,
    });

    expect(snapA.refFloorMidbandDb).toBe(snapB.refFloorMidbandDb);
    expect(snapA.refFloorMidbandDb).toBeLessThan(0);
    expect(computeMusicMakeupDb(snapA.refFloorMidbandDb, true)).toBe(
      computeMusicMakeupDb(snapB.refFloorMidbandDb, true),
    );
    expect(computeMusicMakeupDb(snapA.refFloorMidbandDb, true)).toBeGreaterThan(0);
  });
});
