import { describe, expect, it } from 'vitest';
import {
  analyzeSmartLoops,
  analyzeSmartLoopsFromMono,
  fftRadix2,
  snapLoopToLowEnergy,
} from '../index.ts';

function addTone(
  buf: Float32Array,
  sampleRate: number,
  startSec: number,
  endSec: number,
  freqHz: number,
  amp: number,
): void {
  const startIdx = Math.max(0, Math.round(startSec * sampleRate));
  const endIdx = Math.min(buf.length, Math.round(endSec * sampleRate));
  const phaseStep = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = startIdx; i < endIdx; i++) {
    buf[i] = (buf[i] ?? 0) + amp * Math.sin(phaseStep * i);
  }
}

describe('Local FFT Smart Loop analyzer', () => {
  const sampleRate = 48000;

  it('computes accurate radix-2 Cooley-Tukey FFT peak bin on a pure sine wave', () => {
    const n = 2048;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    const targetBin = 64; // exact bin frequency = 64 * 48000 / 2048 = 1500 Hz
    for (let i = 0; i < n; i++) {
      re[i] = Math.sin((2 * Math.PI * targetBin * i) / n);
    }

    fftRadix2(re, im);

    let peakBin = 0;
    let peakMag = 0;
    for (let k = 1; k < n / 2; k++) {
      const mag = Math.hypot(re[k]!, im[k]!);
      if (mag > peakMag) {
        peakMag = mag;
        peakBin = k;
      }
    }
    expect(peakBin).toBe(targetBin);
  });

  it('selects the expected ~12 s windows for bass, treble, and vocal bands on synthetic 24 s PCM', () => {
    // 24 s track:
    //   0-6 s   : silence
    //   6-18 s  : strong 80 Hz bass tone
    //   18-24 s : strong 8 kHz treble tone
    const trackA = new Float32Array(sampleRate * 24);
    addTone(trackA, sampleRate, 6, 18, 80, 0.4);
    addTone(trackA, sampleRate, 18, 24, 8000, 0.4);

    const resA = analyzeSmartLoops([trackA, trackA], sampleRate);

    // Bass window should align tightly around [6, 18]
    expect(resA.segments.bass.startSec).toBeGreaterThanOrEqual(5.4);
    expect(resA.segments.bass.startSec).toBeLessThanOrEqual(6.6);
    expect(resA.segments.bass.endSec - resA.segments.bass.startSec).toBeCloseTo(12, 0.5);
    expect(resA.segments.bass.peakBandRatio).toBeGreaterThan(0.8);

    // Treble window should cover the 18-24 s high-frequency section (i.e. [12, 24])
    expect(resA.segments.treble.endSec).toBeGreaterThanOrEqual(23.0);
    expect(resA.segments.treble.startSec).toBeGreaterThanOrEqual(11.0);
    expect(resA.segments.treble.peakBandRatio).toBeGreaterThan(0.8);

    // Second track: 24 s with a strong 1.5 kHz midrange vocal burst in [10, 22]
    const trackB = new Float32Array(sampleRate * 24);
    addTone(trackB, sampleRate, 0, 10, 70, 0.25);
    addTone(trackB, sampleRate, 10, 22, 1500, 0.45);
    addTone(trackB, sampleRate, 22, 24, 9000, 0.2);

    const resB = analyzeSmartLoopsFromMono(trackB, sampleRate);
    expect(resB.segments.vocal.startSec).toBeGreaterThanOrEqual(9.4);
    expect(resB.segments.vocal.startSec).toBeLessThanOrEqual(10.6);
    expect(resB.segments.vocal.peakBandRatio).toBeGreaterThan(0.8);
  });

  it('returns the full track [0, duration] when track is shorter than 12 seconds', () => {
    const shortSec = 7.5;
    const shortBuf = new Float32Array(Math.round(sampleRate * shortSec));
    addTone(shortBuf, sampleRate, 1, 6, 1000, 0.3);

    const res = analyzeSmartLoopsFromMono(shortBuf, sampleRate);
    for (const mode of ['full', 'bass', 'vocal', 'treble'] as const) {
      expect(res.windows[mode].startSec).toBe(0);
      expect(res.windows[mode].endSec).toBeCloseTo(shortSec, 3);
    }
  });

  it('snapLoopToLowEnergy chooses a boundary within +-50 ms with strictly lower amplitude than a peak sample', () => {
    const buf = new Float32Array(sampleRate * 2);
    // 100 Hz sine wave -> period = 10 ms (480 samples), so +-50 ms contains 10 zero crossings
    addTone(buf, sampleRate, 0, 2, 100, 0.8);

    // Pick exact peak sample of 100 Hz sine (t = 1.0025 s => sin(2*pi*100*1.0025) = +1.0 -> amp = 0.8)
    const peakTargetSec = 1.0025;
    const peakIdx = Math.round(peakTargetSec * sampleRate);
    const peakAmp = Math.abs(buf[peakIdx]!);
    expect(peakAmp).toBeGreaterThan(0.75);

    const snappedSec = snapLoopToLowEnergy(buf, sampleRate, peakTargetSec, 0.05);
    expect(Math.abs(snappedSec - peakTargetSec)).toBeLessThanOrEqual(0.05 + 1e-6);

    const snappedIdx = Math.round(snappedSec * sampleRate);
    const snappedAmp = Math.abs(buf[snappedIdx]!);
    expect(snappedAmp).toBeLessThan(peakAmp * 0.1);
  });
});
