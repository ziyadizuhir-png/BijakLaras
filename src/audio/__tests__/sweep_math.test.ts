import { describe, expect, it } from 'vitest';
import {
  applyEdgeFade,
  clampSweepOffsetDb,
  computeNeighborFreq,
  computePeakDb,
  computeRmsDb,
  DEFAULT_SWEEP_BASE_DBFS,
  generatePinkNarrowbandNoise,
  generatePureSine,
  generateWarbleTone,
} from '../index.ts';

describe('Post-EQ Peak & Dip sweep synthesis math & safety guards', () => {
  const sampleRate = 48000;

  it('calibrates Warble, Pure Sine, and Pink 1/3-Octave Noise to -28 dBFS RMS (+-0.5 dB) with peak <= -1.0 dBFS', () => {
    const warble = generateWarbleTone(7800, sampleRate, 1.0);
    const sine = generatePureSine(7800, sampleRate, 1.0);
    const noise = generatePinkNarrowbandNoise(7800, sampleRate, 1.0, 42);

    for (const buf of [warble, sine, noise]) {
      expect(buf.length).toBe(sampleRate);
      for (let i = 0; i < buf.length; i++) {
        expect(Number.isFinite(buf[i]!)).toBe(true);
      }

      const rmsDb = computeRmsDb(buf);
      const peakDb = computePeakDb(buf);
      expect(Math.abs(rmsDb - DEFAULT_SWEEP_BASE_DBFS)).toBeLessThanOrEqual(0.5);
      expect(peakDb).toBeLessThanOrEqual(-1.0 + 1e-6);

      // 50 ms raised-cosine fade starts and ends cleanly at ~0
      expect(Math.abs(buf[0]!)).toBeLessThan(1e-6);
      expect(Math.abs(buf[buf.length - 1]!)).toBeLessThan(1e-6);
    }

    // Pink narrowband noise should be deterministic for the same seed
    const noiseRepeat = generatePinkNarrowbandNoise(7800, sampleRate, 1.0, 42);
    expect(Array.from(noiseRepeat)).toEqual(Array.from(noise));
  });

  it('applies clean 50 ms raised-cosine edge fades reaching exact 0 at both ends', () => {
    const ones = new Float32Array(sampleRate).fill(1.0);
    const faded = applyEdgeFade(ones, sampleRate, 50);

    expect(faded[0]).toBe(0);
    expect(faded[faded.length - 1]).toBe(0);
    // Midpoint stays untouched at 1.0
    expect(faded[Math.floor(faded.length / 2)]).toBe(1.0);
    // Halfway through the 50 ms fade (~1200 samples) raised cosine is ~0.5
    expect(faded[1200]).toBeCloseTo(0.5, 2);
  });

  it('computes Banding Jiran neighbor frequencies accurately and clamps safely to [20, 16000] Hz', () => {
    expect(computeNeighborFreq(8000, 'lowerHalfOct')).toBeCloseTo(8000 / Math.SQRT2, 6);
    expect(computeNeighborFreq(8000, 'upperHalfOct')).toBeCloseTo(8000 * Math.SQRT2, 6);
    expect(computeNeighborFreq(8000, 'ref1k')).toBe(1000);

    // Edge bounds stay strictly within [20, 16000] Hz and remain distinct at extremes
    const highUpper = computeNeighborFreq(16000, 'upperHalfOct');
    expect(highUpper).toBeGreaterThanOrEqual(20);
    expect(highUpper).toBeLessThanOrEqual(16000);
    expect(highUpper).toBeLessThan(15000); // smart flip to lower half-octave at 16 kHz ceiling

    const lowLower = computeNeighborFreq(20, 'lowerHalfOct');
    expect(lowLower).toBeGreaterThanOrEqual(20);
    expect(lowLower).toBeLessThanOrEqual(16000);
    expect(lowLower).toBeGreaterThan(25); // smart flip to upper half-octave at 20 Hz floor

    const nearUpper = computeNeighborFreq(13000, 'upperHalfOct');
    expect(nearUpper).toBe(16000); // clamped cleanly
  });

  it('clamps Paras Sweep offset strictly to [0, 12] dB', () => {
    expect(clampSweepOffsetDb(-10)).toBe(0);
    expect(clampSweepOffsetDb(0)).toBe(0);
    expect(clampSweepOffsetDb(6)).toBe(6);
    expect(clampSweepOffsetDb(12)).toBe(12);
    expect(clampSweepOffsetDb(24)).toBe(12);
    expect(clampSweepOffsetDb(Number.NaN)).toBe(0);
  });
});
