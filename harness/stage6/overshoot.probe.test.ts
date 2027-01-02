// STAGE 6 PROBE (temporary): isolate the genuine post-preamp overshoot.
import { describe, expect, it } from 'vitest';
import { biquadMagnitudeDb, cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import type { PEQFilter } from '../types/index.ts';

const RATES = [32000, 44100, 48000, 96000];

function denseGrid(rate: number, n = 200001): Float64Array {
  const nyq = rate / 2;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 20 * Math.pow(nyq / 20, i / (n - 1));
  return g;
}

describe('PROBE: overshoot isolation', () => {
  it('finds worst (peak+preamp) only for boosting cascades', () => {
    const grid = createLogGrid(20, 20000, 48);
    let worst = -Infinity; let worstDesc = '';
    let count = 0; let boostCases = 0;
    for (const rate of RATES) {
      const dense = denseGrid(rate);
      for (const type of ['PK', 'LSC', 'HSC'] as const) {
        for (const gain of [2, 4, 6, 8, 10]) {
          for (const q of [0.35, 0.5, 0.707, 1, 2, 4, 6, 8, 10]) {
            for (const fc of [40, 1000, 4800, 8000, 12000, 15000, 18000, 20000]) {
              if (fc >= rate / 2) continue;
              const f: PEQFilter = { id: 'p', enabled: true, type, fc, gain, q };
              const preamp = computeFilterChainAutoPreamp([f], grid, rate, 0.5, 0.1);
              const resp = cascadeMagnitudeDb([f], dense, rate);
              let peak = -Infinity;
              for (let i = 0; i < dense.length; i++) peak = Math.max(peak, resp[i]!);
              if (peak <= 1e-4) continue; // no boost -> no margin needed
              boostCases++;
              const sum = peak + preamp;
              count++;
              if (sum > worst) { worst = sum; worstDesc = `${rate} ${type} g${gain} q${q} fc${fc} peak=${peak.toFixed(3)} preamp=${preamp}`; }
            }
          }
        }
      }
    }
    console.log(`BOOST CASES=${boostCases} WORST=${worst.toFixed(4)} | ${worstDesc}`);
    expect(count).toBeGreaterThan(0);
  }, 600_000);

  it('shows the grid sampling defect for the worst case', () => {
    const rate = 32000;
    const f: PEQFilter = { id: 'p', enabled: true, type: 'HSC', fc: 18000, gain: 10, q: 10 };
    const grid = createLogGrid(20, 20000, 48);
    const inBand = Array.from(grid).filter((h) => h <= rate / 2);
    const resp = biquadMagnitudeDb(f, Float64Array.from(inBand), rate);
    let gridMax = -Infinity; let gridAt = 0;
    for (let i = 0; i < resp.length; i++) if (resp[i]! > gridMax) { gridMax = resp[i]!; gridAt = inBand[i]!; }
    const dense = denseGrid(rate);
    const dr = biquadMagnitudeDb(f, dense, rate);
    let denseMax = -Infinity; let denseAt = 0;
    for (let i = 0; i < dr.length; i++) if (dr[i]! > denseMax) { denseMax = dr[i]!; denseAt = dense[i]!; }
    const preamp = computeFilterChainAutoPreamp([f], grid, rate, 0.5, 0.1);
    console.log(`48PPO grid max=${gridMax.toFixed(3)} @${gridAt.toFixed(0)}Hz; true max=${denseMax.toFixed(3)} @${denseAt.toFixed(1)}Hz; preamp=${preamp}; post=${(denseMax + preamp).toFixed(3)}`);
    expect(gridMax).toBeLessThan(denseMax);
  }, 600_000);
});
