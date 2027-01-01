// STAGE 6 PROBE (temporary): is the preamp margin shortfall reachable via real presets?
import { describe, expect, it } from 'vitest';
import { cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import { EXPORT_HARDWARE_PRESETS } from '../dsp/consolidator.ts';
import { quantizePEQForHardware } from '../dsp/formatter.ts';
import type { PEQFilter } from '../types/index.ts';

const RATES = [32000, 44100, 48000, 96000];

function denseGrid(rate: number, n = 20001): Float64Array {
  const nyq = rate / 2;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 20 * Math.pow(nyq / 20, i / (n - 1));
  return g;
}

describe('PROBE: reachable headroom', () => {
  it('scans the real preset envelope for post-preamp overshoot', () => {
    const grid = createLogGrid(20, 20000, 48);
    const worst: Array<{ over: number; desc: string }> = [];
    for (const [name, preset] of Object.entries(EXPORT_HARDWARE_PRESETS)) {
      const types: Array<PEQFilter['type']> = preset.allowShelves ? ['PK', 'LSC', 'HSC'] : ['PK'];
      for (const rate of RATES) {
        const dense = denseGrid(rate);
        for (const type of types) {
          for (let gain = preset.minGain; gain <= preset.maxGain; gain += 2) {
            for (const q of [preset.minQ, 0.5, 0.707, 1, 2, 4, 6, 8, preset.maxQ]) {
              for (const fc of [20, 40, 85, 200, 1000, 3000, 4800, 8000, 12000, 15000, 18000, 20000]) {
                if (fc >= rate / 2) continue;
                const f: PEQFilter = { id: 'p', enabled: true, type, fc, gain, q };
                const preamp = computeFilterChainAutoPreamp([f], grid, rate, 0.5, preset.preampStepDb ?? 0.1);
                const resp = cascadeMagnitudeDb([f], dense, rate);
                let peak = -Infinity;
                for (let i = 0; i < dense.length; i++) peak = Math.max(peak, resp[i]!);
                const over = peak + preamp; // > -0.5 means the margin was eaten
                if (over > -0.499) worst.push({ over, desc: `${name} ${rate} ${type} g${gain} q${q} fc${fc} peak=${peak.toFixed(3)} preamp=${preamp}` });
              }
            }
          }
        }
      }
    }
    worst.sort((a, b) => b.over - a.over);
    console.log('REACHABLE MARGIN BREAKS:', worst.length);
    console.log(worst.slice(0, 15).map((w) => `${w.over.toFixed(3)} | ${w.desc}`).join('\n'));
    const maxOver = worst[0]?.over ?? -Infinity;
    console.log('WORST POST-PREAMP LEVEL (should be <= -0.5):', maxOver.toFixed(4));
    expect(worst.length).toBe(0);
  }, 300_000);

  it('checks quantized export path end-to-end', () => {
    const grid = createLogGrid(20, 20000, 48);
    const bad: string[] = [];
    for (const rate of RATES) {
      const dense = denseGrid(rate);
      for (const type of ['PK', 'LSC', 'HSC'] as const) {
        for (const gain of [-12, -6, 6, 8, 10]) {
          for (const q of [0.35, 0.707, 2, 6, 8, 10]) {
            for (const fc of [40, 1000, 4800, 12000, 16000]) {
              const filters: PEQFilter[] = [{ id: 'p', enabled: true, type, fc, gain, q }];
              const q2 = quantizePEQForHardware({ filters, preampDb: 0 }, grid, {}, rate);
              const resp = cascadeMagnitudeDb(q2.filters, dense, rate);
              let peak = -Infinity;
              for (let i = 0; i < dense.length; i++) peak = Math.max(peak, resp[i]!);
              if (peak + q2.preampDb > -0.499) bad.push(`${rate} ${type} g${gain} q${q} fc${fc} peak=${peak.toFixed(3)} preamp=${q2.preampDb}`);
            }
          }
        }
      }
    }
    console.log('QUANTIZED PATH BREAKS:', bad.length);
    console.log(bad.slice(0, 15).join('\n'));
    expect(bad.length).toBe(0);
  }, 300_000);
});
