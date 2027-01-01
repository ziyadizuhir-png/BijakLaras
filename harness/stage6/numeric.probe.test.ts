// STAGE 6 PROBE v2 (temporary): numerically honest time-domain cross-check.
import { describe, expect, it } from 'vitest';
import { biquadCoeffs, biquadMagnitudeDb, cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import type { PEQFilter } from '../types/index.ts';

const RATES = [32000, 44100, 48000, 96000];

function poleRadius(f: PEQFilter, rate: number): number {
  const { a1, a2 } = biquadCoeffs(f, rate);
  const disc = a1 * a1 - 4 * a2;
  if (disc >= 0) {
    const r = Math.sqrt(disc);
    return Math.max(Math.abs((-a1 + r) / 2), Math.abs((-a1 - r) / 2));
  }
  return Math.sqrt(Math.abs(a2));
}

/** impulse-response length so the truncated tail is below -180 dB of the peak */
function neededSamples(r: number): number {
  if (r <= 0) return 64;
  if (r >= 1) return Infinity;
  return Math.ceil(Math.log(1e-9) / Math.log(r));
}

function ir(f: PEQFilter, rate: number, n: number): Float64Array {
  const { b0, b1, b2, a1, a2 } = biquadCoeffs(f, rate);
  const y = new Float64Array(n);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    const xn = i === 0 ? 1 : 0;
    const yn = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    y[i] = yn;
    x2 = x1; x1 = xn; y2 = y1; y1 = yn;
  }
  return y;
}

function dftDb(y: Float64Array, hz: number, rate: number): number {
  const w = (2 * Math.PI * hz) / rate;
  let re = 0, im = 0;
  for (let i = 0; i < y.length; i++) { re += y[i]! * Math.cos(w * i); im -= y[i]! * Math.sin(w * i); }
  return 20 * Math.log10(Math.max(Math.hypot(re, im), 1e-15));
}

const cases: Array<[string, PEQFilter]> = [];
for (const type of ['PK', 'LSC', 'HSC'] as const) {
  for (const gain of [-24, -12, -6, 6, 12, 24]) {
    for (const q of [0.1, 0.35, 0.707, 2, 8, 18]) {
      for (const fc of [20, 85, 1000, 4800, 12000, 16000]) {
        cases.push([`${type} g${gain} q${q} f${fc}`, { id: 'x', enabled: true, type, fc, gain, q }]);
      }
    }
  }
}

describe('PROBE v2', () => {
  it('time-domain DFT matches analytic only where truncation is < 1e-9', () => {
    const bad: string[] = [];
    let checked = 0, skipped = 0;
    for (const rate of RATES) {
      const probeHz = Float64Array.of(25, 60, 200, 1000, 3000, 8000, 14000, rate * 0.45);
      for (const [label, f] of cases) {
        const r = poleRadius(f, rate);
        const n = neededSamples(r);
        if (!(n <= 262144)) { skipped++; continue; }
        const y = ir(f, rate, Math.max(n, 512));
        const analytic = biquadMagnitudeDb(f, probeHz, rate);
        for (let i = 0; i < probeHz.length; i++) {
          const d = dftDb(y, probeHz[i]!, rate);
          checked++;
          if (Math.abs(d - analytic[i]!) > 0.02)
            bad.push(`${rate} ${label} f=${probeHz[i]} dft=${d.toFixed(4)} analytic=${analytic[i]!.toFixed(4)} r=${r.toFixed(9)}`);
        }
      }
    }
    console.log(`CHECKED=${checked} SKIPPED=${skipped} MISMATCH=${bad.length}`);
    console.log(bad.slice(0, 20).join('\n'));
    expect(bad.length).toBe(0);
  }, 300_000);

  it('reports how many extreme cases are truncation-limited (informational)', () => {
    let inf = 0, total = 0;
    for (const rate of RATES) for (const [, f] of cases) { total++; if (!(neededSamples(poleRadius(f, rate)) <= 262144)) inf++; }
    console.log(`TRUNCATION-LIMITED=${inf}/${total}`);
    expect(total).toBeGreaterThan(0);
  });

  it('preamp leaves >= 0.5 dB headroom whenever the cascade boosts', () => {
    const bad: string[] = [];
    const grid = createLogGrid(20, 20000, 192);
    for (const rate of RATES) {
      const nyq = rate / 2;
      const dense = new Float64Array(8001);
      for (let i = 0; i < dense.length; i++) dense[i] = 20 * Math.pow(nyq / 20, i / (dense.length - 1));
      for (const [label, f] of cases) {
        if (f.fc >= nyq) continue;
        const preamp = computeFilterChainAutoPreamp([f], grid, rate);
        const resp = cascadeMagnitudeDb([f], dense, rate);
        let peak = -Infinity;
        for (let i = 0; i < dense.length; i++) peak = Math.max(peak, resp[i]!);
        if (peak > 0.0001 && peak + preamp > -0.499)
          bad.push(`${rate} ${label} peak=${peak.toFixed(3)} preamp=${preamp} sum=${(peak + preamp).toFixed(3)}`);
      }
    }
    console.log('HEADROOM VIOLATIONS', bad.length);
    console.log(bad.slice(0, 20).join('\n'));
    expect(bad.length).toBe(0);
  });
});
