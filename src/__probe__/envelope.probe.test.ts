// STAGE 6 PROBE (temporary): is the absolute post-preamp overshoot inside the shipped envelope?
import { describe, expect, it } from 'vitest';
import { cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import { EXPORT_HARDWARE_PRESETS } from '../dsp/consolidator.ts';
import type { PEQFilter } from '../types/index.ts';

function dense(rate: number, n = 400001): Float64Array {
  const nyq = rate / 2;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 20 * Math.pow(nyq / 20, i / (n - 1));
  return g;
}

describe('PROBE: envelope-bounded overshoot', () => {
  it('single-filter scan inside real preset bounds', () => {
    const grid = createLogGrid(20, 20000, 48);
    const bad: string[] = [];
    for (const [name, preset] of Object.entries(EXPORT_HARDWARE_PRESETS)) {
      const types: Array<PEQFilter['type']> = preset.allowShelves ? ['PK', 'LSC', 'HSC'] : ['PK'];
      for (const rate of [32000, 44100, 48000, 96000]) {
        const d = dense(rate);
        for (const type of types) {
          for (let gain = preset.minGain; gain <= preset.maxGain + 1e-9; gain += 1) {
            for (let q = preset.minQ; q <= preset.maxQ + 1e-9; q += 0.5) {
              for (const fc of [40, 85, 200, 1000, 3000, 4800, 8000, 12000, 14000, 16000, 18000, 20000]) {
                if (fc >= rate / 2) continue;
                const f: PEQFilter = { id: 'p', enabled: true, type, fc, gain, q };
                const resp = cascadeMagnitudeDb([f], d, rate);
                let peak = -Infinity;
                for (let i = 0; i < d.length; i++) peak = Math.max(peak, resp[i]!);
                if (peak <= 0.05) continue;
                const preamp = computeFilterChainAutoPreamp([f], grid, rate, 0.5, preset.preampStepDb ?? 0.1);
                const post = peak + preamp;
                if (post > 0) bad.push(`${name} ${rate} ${type} g${gain} q${q} fc${fc} peak=${peak.toFixed(2)} preamp=${preamp.toFixed(1)} post=${post.toFixed(2)}`);
              }
            }
          }
        }
      }
    }
    console.log('IN-ENVELOPE ABSOLUTE OVERSHOOTS:', bad.length);
    console.log(bad.slice(0, 20).join('\n'));
    expect(true).toBe(true);
  }, 600_000);

  it('locates where the true peak of an in-envelope shelf sits vs the 20 kHz analysis cap', () => {
    const grid = createLogGrid(20, 20000, 48);
    for (const [rate, fc, gain, q] of [[48000, 16000, 10, 10], [48000, 12000, 10, 10], [96000, 16000, 10, 10]] as const) {
      const f: PEQFilter = { id: 'p', enabled: true, type: 'HSC', fc, gain, q };
      const d = dense(rate, 800001);
      const resp = cascadeMagnitudeDb([f], d, rate);
      let peak = -Infinity, at = 0;
      for (let i = 0; i < d.length; i++) if (resp[i]! > peak) { peak = resp[i]!; at = d[i]!; }
      const preamp = computeFilterChainAutoPreamp([f], grid, rate);
      console.log(`rate=${rate} HSC g${gain} q${q} fc${fc}: truePeak=${peak.toFixed(2)}dB @${at.toFixed(0)}Hz (analysis cap 20000Hz) preamp=${preamp} post=${(peak + preamp).toFixed(2)}`);
    }
    expect(true).toBe(true);
  }, 600_000);
});
