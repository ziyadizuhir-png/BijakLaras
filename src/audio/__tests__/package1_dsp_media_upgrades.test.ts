import { describe, expect, it, vi } from 'vitest';
import {
  cascadeMagnitudeDb,
  computeFilterChainAutoPreamp,
  computeKWeightedLoudnessDb,
  consolidatePEQ,
  createLogGrid,
  DEFAULT_LAYER_A,
  floorToStep,
} from '../../dsp/index.ts';
import {
  buildRoutingSnapshot,
  buildSilentWavBuffer,
  computeABMatchGainDb,
  computeAudioSpectrumWeights,
  MediaSessionBridge,
} from '../index.ts';
import type { PEQFilter } from '../../types/index.ts';

function synthSine(freqHz: number, sampleRate: number, durationSec: number, amp = 0.5): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin(w * i);
  }
  return out;
}

describe('Pakej 1 Upgrades — Preamp fc sampling, Spectrum Loudness Matching, MediaSessionBridge', () => {
  it('floorToStep never gives back headroom while keeping exact step values intact', () => {
    expect(floorToStep(-6.0, 0.1)).toBe(-6.0);
    expect(floorToStep(-6.01, 0.1)).toBe(-6.1);
    expect(floorToStep(-6.04, 0.1)).toBe(-6.1);
    expect(floorToStep(-6.1, 1.0)).toBe(-7.0);
    expect(floorToStep(-6.0, 1.0)).toBe(-6.0);
    expect(floorToStep(0, 0.1)).toBe(0);
    expect(Object.is(floorToStep(-0, 0.1), -0)).toBe(false);
  });

  it('computeFilterChainAutoPreamp samples exact filter fc even when a narrow peak straddles grid points', () => {
    // Coarse grid so a high-Q peak easily falls strictly between two grid points
    const coarseGrid = createLogGrid(20, 20000, 6);
    // Pick midpoint between two adjacent points near ~6 kHz
    let midHz = 6000;
    for (let i = 0; i < coarseGrid.length - 1; i++) {
      const a = coarseGrid[i]!;
      const b = coarseGrid[i + 1]!;
      if (a <= 6000 && b >= 6000) {
        midHz = Math.sqrt(a * b);
        break;
      }
    }

    const narrowPeak: PEQFilter[] = [
      { id: 'pk-narrow', type: 'PK', fc: midHz, gain: 6.0, q: 12.0, enabled: true },
    ];
    const gridOnlyResp = cascadeMagnitudeDb(narrowPeak, coarseGrid, 48000);
    const gridMax = Math.max(...gridOnlyResp);
    // Confirm grid-only evaluation substantially under-reads this narrow peak
    expect(gridMax).toBeLessThan(5.0);

    // Exact fc-sampled preamp must catch the full +6.0 dB peak + 0.5 dB margin = -6.5 dB
    const preamp = computeFilterChainAutoPreamp(narrowPeak, coarseGrid, 48000, 0.5, 0.1, gridOnlyResp);
    expect(preamp).toBeLessThanOrEqual(-6.5);
    expect(preamp).toBeGreaterThanOrEqual(-6.6);

    // Cut-only chain stays at 0 dB
    const cutOnly: PEQFilter[] = [
      { id: 'pk-cut', type: 'PK', fc: midHz, gain: -5.0, q: 4.0, enabled: true },
    ];
    expect(computeFilterChainAutoPreamp(cutOnly, coarseGrid, 48000, 0.5, 0.1)).toBe(0);
  });

  it('keeps export consolidator preamp and live routing preview10Band preamp identical', () => {
    const freqs = createLogGrid(20, 20000, 48);
    const layerA = { ...DEFAULT_LAYER_A, bass: 4.0, vocal: 2.0, treble: 3.0 };
    const cons = consolidatePEQ({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      mode: 'full',
      sampleRate: 48000,
    });
    const snap = buildRoutingSnapshot({
      layer0Filters: [],
      layerA,
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: true,
      sampleRate: 48000,
      precomputedConsolidation: cons,
    });
    expect(snap.branches.preview10Band.preampDb).toBe(cons.preampDb);
  });

  it('spectrum-aware K-weighted loudness distinguishes vocal-only vs bass-heavy tracks under a Bass shelf', () => {
    const sr = 48000;
    const freqs = createLogGrid(20, 20000, 48);
    const bassBoostFilters: PEQFilter[] = [
      { id: 'bass', type: 'LSC', fc: 85, gain: 5.0, q: 0.707, enabled: true },
    ];
    const eqResp = cascadeMagnitudeDb(bassBoostFilters, freqs, sr);
    const flatResp = new Float64Array(freqs.length);

    const vocalTrack = [synthSine(1800, sr, 2.0, 0.4)];
    const bassTrack = [synthSine(65, sr, 2.0, 0.4)];

    const vocalWeights = computeAudioSpectrumWeights(vocalTrack, sr, freqs);
    const bassWeights = computeAudioSpectrumWeights(bassTrack, sr, freqs);
    expect(vocalWeights).not.toBeNull();
    expect(bassWeights).not.toBeNull();

    const shiftOnVocal = computeKWeightedLoudnessDb(freqs, eqResp, vocalWeights);
    const shiftOnBass = computeKWeightedLoudnessDb(freqs, eqResp, bassWeights);

    // On a vocal-only 1.8 kHz track, an 85 Hz bass shelf changes perceived loudness very little
    expect(shiftOnVocal).toBeLessThan(0.25);
    // On a 65 Hz bass-heavy track, the +5 dB bass shelf adds ~3–4.5 dB perceived loudness
    expect(shiftOnBass).toBeGreaterThan(2.5);

    // A/B match gain matches both tracks cleanly while keeping abMatchDb <= 0 in routing snapshot
    const matchVocal = computeABMatchGainDb(freqs, flatResp, eqResp, vocalWeights);
    const matchBass = computeABMatchGainDb(freqs, flatResp, eqResp, bassWeights);
    expect(Math.abs(matchBass)).toBeGreaterThan(Math.abs(matchVocal) + 2.0);

    const snap = buildRoutingSnapshot({
      layer0Filters: [],
      layerA: { ...DEFAULT_LAYER_A, bass: 5.0 },
      layerBFilters: [],
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      sampleRate: sr,
      spectrumWeights: bassWeights,
    });
    expect(snap.branches.raw.abMatchDb).toBeLessThanOrEqual(0);
    expect(snap.branches.fullEngine.abMatchDb).toBeLessThanOrEqual(0);
    expect(
      Math.abs(snap.branches.raw.midbandLoudnessDb - snap.branches.fullEngine.midbandLoudnessDb),
    ).toBeLessThan(0.05);
  });

  it('computeAudioSpectrumWeights slices sub-windows accurately and falls back cleanly on silence', () => {
    const sr = 48000;
    const freqs = createLogGrid(20, 20000, 48);

    // Silence -> null (fallback to pink K-weighting)
    const silence = [new Float32Array(sr)];
    expect(computeAudioSpectrumWeights(silence, sr, freqs)).toBeNull();

    // First 1.5s = 70 Hz bass, second 1.5s = 6000 Hz treble
    const first = synthSine(70, sr, 1.5, 0.4);
    const second = synthSine(6000, sr, 1.5, 0.4);
    const combined = new Float32Array(first.length + second.length);
    combined.set(first, 0);
    combined.set(second, first.length);

    const win1Weights = computeAudioSpectrumWeights([combined], sr, freqs, 0, 1.5);
    const win2Weights = computeAudioSpectrumWeights([combined], sr, freqs, 1.5, 3.0);
    expect(win1Weights).not.toBeNull();
    expect(win2Weights).not.toBeNull();

    const trebleBoost = cascadeMagnitudeDb(
      [{ id: 'tr', type: 'HSC', fc: 4800, gain: 5.0, q: 0.707, enabled: true }],
      freqs,
      sr,
    );
    const shiftWin1 = computeKWeightedLoudnessDb(freqs, trebleBoost, win1Weights);
    const shiftWin2 = computeKWeightedLoudnessDb(freqs, trebleBoost, win2Weights);
    expect(shiftWin2).toBeGreaterThan(shiftWin1 + 2.5);
  });

  it('buildSilentWavBuffer creates a valid 8-bit silent WAV header and MediaSessionBridge is safe in Node', () => {
    const buf = buildSilentWavBuffer(2, 8000);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);

    expect(bytes.byteLength).toBe(44 + 16000);
    expect(String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!)).toBe('RIFF');
    expect(String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)).toBe('WAVE');
    expect(String.fromCharCode(bytes[36]!, bytes[37]!, bytes[38]!, bytes[39]!)).toBe('data');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint16(34, true)).toBe(8);
    expect(bytes[44]).toBe(128);
    expect(bytes[bytes.byteLength - 1]).toBe(128);

    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onSeekTo = vi.fn();
    const bridge = new MediaSessionBridge({ play: onPlay, pause: onPause, seekTo: onSeekTo });

    expect(() => {
      bridge.setMetadata('Test Song.flac', '7hz Zero 2 · Bijak Laras');
      bridge.playing();
      bridge.setPosition({ duration: 180, position: 12 });
      bridge.paused();
      bridge.dispose();
    }).not.toThrow();
  });
});
